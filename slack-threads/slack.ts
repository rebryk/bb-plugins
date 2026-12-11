import { createSlackAdapter, type SlackAdapter } from "@chat-adapter/slack";
import { createMemoryState } from "@chat-adapter/state-memory";
import { Chat, type Logger, type Message, type Thread } from "chat";
import { blockPointers, sanitizeBlocks } from "./blocks";
import type { SavedFile } from "./files";

/** Slack's `markdown_text` holds 12,000 characters; leave room. */
const CHUNK_CHARS = 11_000;
const HISTORY_MESSAGES = 50;
const HISTORY_MESSAGE_CHARS = 2_000;

export interface SlackIdentity {
  teamId: string;
  teamName: string;
  teamUrl: string;
  botUserId: string;
  botName: string;
}

export interface SlackConnection {
  bot: Chat<{ slack: SlackAdapter }>;
  slack: SlackAdapter;
  identity: SlackIdentity;
}

export type InboundHandler = (
  connection: SlackConnection,
  thread: Thread,
  messages: Message[],
  kind: "mention" | "subscribed" | "direct" | "own",
) => Promise<void>;

const AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "not_allowed_token_type",
]);

/** True for a Slack API error that only a new token can fix. */
export function isAuthError(error: unknown): boolean {
  const code = (error as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof code === "string" && AUTH_ERRORS.has(code);
}

/**
 * Opens the Socket Mode connection and routes messages to `onInbound`.
 * `subscriptions` lists the Chat thread IDs to follow without a mention.
 * In channels where `ownPosts` is true, top-level messages posted with the
 * bot's token, such as alerts from another system, arrive as `own`.
 */
export async function connectSlack(options: {
  botToken: string;
  appToken: string;
  logger: Logger;
  subscriptions: (teamId: string) => string[];
  ownPosts: (channelId: string) => boolean;
  onInbound: InboundHandler;
}): Promise<SlackConnection> {
  const slack = createSlackAdapter({
    mode: "socket",
    botToken: options.botToken,
    appToken: options.appToken,
    logger: options.logger.child("slack"),
  });
  // Chat drops every message from the bot itself. Let its top-level posts
  // through in `ownPosts` channels; `ownRoot` below routes only those.
  const adapter = slack as unknown as {
    isMessageFromSelf(event: OwnPostEvent): boolean;
  };
  const fromSelf = adapter.isMessageFromSelf.bind(slack);
  adapter.isMessageFromSelf = (event) =>
    fromSelf(event) && !isOwnPost(event, options.ownPosts);
  // Fails fast on a bad bot token before the socket opens.
  const auth = await slack.webClient.auth.test();
  const identity: SlackIdentity = {
    teamId: auth.team_id ?? "",
    teamName: auth.team ?? "",
    teamUrl: auth.url ?? "",
    botUserId: auth.user_id ?? "",
    botName: auth.user ?? "bb",
  };

  // Memory state, rebuilt from the plugin's own bindings on every connect.
  const state = createMemoryState();
  await state.connect();
  for (const threadId of options.subscriptions(identity.teamId)) {
    await state.subscribe(threadId);
  }
  const bot = new Chat({
    userName: identity.botName,
    adapters: { slack },
    state,
    concurrency: "queue",
    logger: options.logger,
  });
  const connection: SlackConnection = { bot, slack, identity };
  const batch = (message: Message, context?: { skipped: Message[] }) => [
    ...(context?.skipped ?? []),
    message,
  ];
  /** The bot's own top-level post in an `ownPosts` channel. */
  const ownRoot = (message: Message) => {
    const raw = (message.raw ?? {}) as OwnPostEvent & { bot_id?: string };
    const fromBot =
      message.author.userId === identity.botUserId ||
      (auth.bot_id !== undefined && raw.bot_id === auth.bot_id);
    return fromBot && isOwnPost(raw, options.ownPosts);
  };
  const own = (thread: Thread, message: Message) =>
    options.onInbound(connection, thread, [message], "own");
  bot.onNewMention((thread, message, context) =>
    ownRoot(message)
      ? own(thread, message)
      : options.onInbound(
          connection,
          thread,
          batch(message, context),
          "mention",
        ),
  );
  bot.onSubscribedMessage((thread, message, context) =>
    options.onInbound(
      connection,
      thread,
      batch(message, context),
      "subscribed",
    ),
  );
  bot.onDirectMessage((thread, message, _channel, context) =>
    options.onInbound(connection, thread, batch(message, context), "direct"),
  );
  bot.onNewMessage((thread, message) =>
    ownRoot(message) ? own(thread, message) : Promise.resolve(),
  );
  try {
    await bot.initialize();
  } catch (error) {
    await bot.shutdown().catch(() => {});
    throw error;
  }
  return connection;
}

interface OwnPostEvent {
  channel?: string;
  ts?: string;
  thread_ts?: string;
}

/** A top-level message in a channel whose own posts start a turn. */
export function isOwnPost(
  event: OwnPostEvent,
  ownPosts: (channelId: string) => boolean,
): boolean {
  const topLevel = !event.thread_ts || event.thread_ts === event.ts;
  return topLevel && event.channel !== undefined && ownPosts(event.channel);
}

export const chatThreadId = (channelId: string, threadTs: string) =>
  `slack:${channelId}:${threadTs}`;

/** Splits long Markdown at paragraph breaks into Slack-sized posts. */
export function chunkMarkdown(text: string): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n{2,}/u)) {
    let rest = paragraph;
    while (rest.length > CHUNK_CHARS) {
      if (current) chunks.push(current);
      current = "";
      chunks.push(rest.slice(0, CHUNK_CHARS));
      rest = rest.slice(CHUNK_CHARS);
    }
    const next = current ? `${current}\n\n${rest}` : rest;
    if (next.length > CHUNK_CHARS) {
      chunks.push(current);
      current = rest;
    } else {
      current = next;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

/** True when the text has nothing Slack would show. */
const isBlank = (text: string) =>
  !text.replace(/[\s\u200b-\u200d\u2060\ufeff]/gu, "");

type PostArgs = Parameters<SlackAdapter["webClient"]["chat"]["postMessage"]>[0];
export type Block = NonNullable<
  Extract<PostArgs, { blocks?: unknown }>["blocks"]
>[number];

export const CHART_FAILED = "_(chart could not be rendered)_";

const BLOCKS_FENCE = /```slack-blocks[^\n]*\n([\s\S]*?)```/gu;

/** Parses a JSON array of Block Kit blocks, or one block; throws if invalid. */
export function parseBlocks(json: string): Block[] {
  const parsed: unknown = JSON.parse(json);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  for (const block of list) {
    if (typeof (block as { type?: unknown } | null)?.type !== "string") {
      throw new Error("every block needs a string `type`");
    }
  }
  return list as Block[];
}

/**
 * Takes the ```slack-blocks fences (a JSON array of Block Kit blocks, or one
 * block) out of Markdown. A fence that is not valid JSON blocks is dropped,
 * noted in the text, and reported in `errors`.
 */
export function extractBlocks(markdown: string): {
  text: string;
  blocks: Block[];
  errors: string[];
} {
  const blocks: Block[] = [];
  const errors: string[] = [];
  const text = markdown
    .replace(BLOCKS_FENCE, (_fence, json: string) => {
      try {
        blocks.push(...parseBlocks(json));
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
      return "";
    })
    .trim();
  return {
    text: errors.length > 0 ? `${text}\n\n${CHART_FAILED}`.trim() : text,
    blocks,
    errors,
  };
}

const FILES_FENCE = /```slack-files[^\n]*\n([\s\S]*?)```/gu;

/**
 * Takes the ```slack-files fences (one absolute file path per line) out of
 * Markdown and returns the paths in order, each once.
 */
export function extractFiles(markdown: string): {
  text: string;
  paths: string[];
} {
  const paths = new Set<string>();
  const text = markdown
    .replace(FILES_FENCE, (_fence, body: string) => {
      for (const line of body.split("\n")) {
        if (line.trim()) paths.add(line.trim());
      }
      return "";
    })
    .trim();
  return { text, paths: [...paths] };
}

/** A file to upload: its name in Slack and its bytes. */
export interface UploadFile {
  name: string;
  data: Uint8Array;
}

/** Files Slack shares in one message at most. */
const FILES_PER_MESSAGE = 10;

/**
 * Uploads files into a Slack thread, or at the top level when `threadTs` is
 * empty: files.getUploadURLExternal gives each file a URL to send its bytes
 * to, and files.completeUploadExternal shares them, up to 10 per message.
 * Needs the `files:write` scope.
 */
export async function uploadFiles(
  connection: SlackConnection,
  channelId: string,
  threadTs: string,
  files: UploadFile[],
): Promise<void> {
  const client = connection.slack.webClient;
  for (let start = 0; start < files.length; start += FILES_PER_MESSAGE) {
    const uploaded: { id: string; title: string }[] = [];
    for (const file of files.slice(start, start + FILES_PER_MESSAGE)) {
      const { upload_url: url, file_id: id } =
        await client.files.getUploadURLExternal({
          filename: file.name,
          length: file.data.byteLength,
        });
      if (!url || !id) {
        throw new Error(`Slack gave no upload URL for ${file.name}`);
      }
      const response = await fetch(url, {
        method: "POST",
        body: new Uint8Array(file.data),
      });
      if (!response.ok) {
        throw new Error(`Slack refused ${file.name}: HTTP ${response.status}`);
      }
      uploaded.push({ id, title: file.name });
    }
    const [first, ...rest] = uploaded;
    if (!first) continue;
    await client.files.completeUploadExternal({
      files: [first, ...rest],
      channel_id: channelId,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    });
  }
}

/** Slack's own account of a rejected call, safe to log. */
export function describeSlackError(error: unknown): string | null {
  const data = (error as { data?: Record<string, unknown> } | null)?.data;
  if (typeof data?.error !== "string") return null;
  const metadata = data.response_metadata as { messages?: unknown } | undefined;
  return JSON.stringify({
    error: data.error,
    ...(data.errors ? { errors: data.errors } : {}),
    ...(metadata?.messages ? { messages: metadata.messages } : {}),
  });
}

const ONE_CHART_FAILED = "_(one chart could not be rendered)_";

/**
 * Posts Markdown into a Slack thread through the Web API, one message per
 * chunk. `blocks` (charts, tables) are fixed up and go with the last chunk,
 * two charts per message at most, extra charts in follow-up messages; the
 * muted `footer` goes on the very last message. When Slack rejects blocks,
 * the ones its error points at are dropped and the message is sent once
 * more; if that fails too, it goes without blocks. Each drop is noted in the
 * message and reported to `onBlocksError`. An empty `threadTs` posts at the
 * top level and threads the rest under the first message. Returns the first
 * message's ts, or null when nothing was posted.
 */
export async function postMarkdown(
  connection: SlackConnection,
  channelId: string,
  threadTs: string,
  text: string,
  options: {
    footer?: string | null;
    blocks?: Block[];
    onFixes?: (fixes: string[]) => void;
    onBlocksError?: (detail: string) => void;
    /** Called once the first message is posted, before any later chunk. */
    onRoot?: (ts: string) => void;
  } = {},
): Promise<string | null> {
  const { groups, fixes } = sanitizeBlocks(options.blocks ?? []);
  if (fixes.length > 0) options.onFixes?.(fixes);
  const chunks = chunkMarkdown(text).filter((chunk) => !isBlank(chunk));
  const messages = (chunks.length > 0 ? chunks : [""]).map((chunk) => ({
    chunk,
    blocks: [] as Block[],
  }));
  const tail = messages[messages.length - 1];
  if (tail) tail.blocks = groups[0] ?? [];
  for (const group of groups.slice(1))
    messages.push({ chunk: "", blocks: group });
  if (
    messages.every((message) => !message.chunk && message.blocks.length === 0)
  ) {
    return null;
  }
  const footer: Block[] = options.footer
    ? [
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: options.footer }],
        },
      ]
    : [];

  const send = (
    parent: string | null,
    chunk: string,
    blocks: Block[],
    last: boolean,
  ) =>
    connection.slack.webClient.chat.postMessage({
      channel: channelId,
      ...(parent ? { thread_ts: parent } : {}),
      text: chunk || fallbackText(blocks),
      blocks: [
        ...(chunk ? [{ type: "markdown" as const, text: chunk }] : []),
        ...blocks,
        ...(last ? footer : []),
      ],
      unfurl_links: false,
      unfurl_media: false,
    });
  const noted = (chunk: string, note: string) => `${chunk}\n\n${note}`.trim();

  /** Sends one message; drops the blocks Slack rejects instead of failing. */
  const deliver = async (
    parent: string | null,
    chunk: string,
    blocks: Block[],
    last: boolean,
  ) => {
    try {
      return await send(parent, chunk, blocks, last);
    } catch (error) {
      const detail = describeSlackError(error);
      if (blocks.length === 0 || !detail) throw error;
      options.onBlocksError?.(detail);
      const offset = chunk ? 1 : 0;
      const bad = new Set(
        blockPointers(detail)
          .map((index) => index - offset)
          .filter((index) => index >= 0 && index < blocks.length),
      );
      if (bad.size > 0 && bad.size < blocks.length) {
        const note =
          bad.size === 1
            ? ONE_CHART_FAILED
            : `_(${bad.size} charts could not be rendered)_`;
        const kept = blocks.filter((_, index) => !bad.has(index));
        try {
          return await send(parent, noted(chunk, note), kept, last);
        } catch (retryError) {
          const retryDetail = describeSlackError(retryError);
          if (!retryDetail) throw retryError;
          options.onBlocksError?.(retryDetail);
        }
      }
      const note = blocks.length === 1 ? ONE_CHART_FAILED : CHART_FAILED;
      return await send(parent, noted(chunk, note), [], last);
    }
  };

  let first: string | null = null;
  for (const [index, message] of messages.entries()) {
    const result = await deliver(
      threadTs || first,
      message.chunk,
      message.blocks,
      index === messages.length - 1,
    );
    if (!first && result.ts) options.onRoot?.(result.ts);
    first ??= result.ts ?? null;
  }
  return first;
}

/** Notification text for a message that is only blocks. */
const fallbackText = (blocks: Block[]) =>
  blocks
    .map((block) => {
      const { title, caption } = block as {
        title?: unknown;
        caption?: unknown;
      };
      return typeof title === "string" ? title : caption;
    })
    .filter((label): label is string => typeof label === "string")
    .join(", ") || "Chart";

export const authorName = (message: Message) =>
  message.author.isMe
    ? "you (bb)"
    : message.author.userName ||
      message.author.fullName ||
      message.author.userId;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Saved attachments as prompt lines, also used for interaction answers. */
export const describeFiles = (files: SavedFile[]) =>
  files.map((file) =>
    "path" in file
      ? `  [file] ${file.path}`
      : `  [file not downloaded] ${file.name}: ${file.error}`,
  ).join("\n");

/** One message as the agent reads it, with its files from `saveFiles`. */
export function describeMessage(
  message: Message,
  files: SavedFile[] = [],
): string {
  return [
    `${authorName(message)}: ${clip(message.text.trim(), HISTORY_MESSAGE_CHARS)}`,
    ...(files.length ? [describeFiles(files)] : []),
  ].join("\n");
}

/** The latest messages of a Slack thread, oldest first. */
export async function threadHistory(thread: Thread): Promise<Message[]> {
  if (!thread.id.split(":")[2]) return [];
  const result = await thread.adapter.fetchMessages(thread.id, {
    limit: HISTORY_MESSAGES,
  });
  return result.messages;
}

export async function channelName(thread: Thread): Promise<string | null> {
  try {
    const info = await thread.channel.fetchMetadata();
    return info.name ?? null;
  } catch {
    return null;
  }
}

export async function permalink(
  connection: SlackConnection,
  channelId: string,
  messageTs: string,
): Promise<string | null> {
  try {
    const result = await connection.slack.webClient.chat.getPermalink({
      channel: channelId,
      message_ts: messageTs,
    });
    return result.permalink ?? null;
  } catch {
    return null;
  }
}

/** Resolves `C123`, `#name`, or `name` to a channel ID. */
export async function resolveChannel(
  connection: SlackConnection,
  channel: string,
): Promise<string | null> {
  const name = channel.trim().replace(/^#/u, "");
  if (/^[CDG][A-Z0-9]{6,}$/u.test(name)) return name;
  let cursor: string | undefined;
  do {
    const page = await connection.slack.webClient.conversations.list({
      types: "public_channel,private_channel",
      exclude_archived: true,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    const match = page.channels?.find((candidate) => candidate.name === name);
    if (match?.id) return match.id;
    cursor = page.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return null;
}

/** Swaps a reaction without failing when Slack already has (or lacks) it. */
export async function react(
  connection: SlackConnection,
  channelId: string,
  messageTs: string,
  add: string | null,
  remove: string | null = null,
): Promise<void> {
  const threadId = chatThreadId(channelId, messageTs);
  if (remove) {
    await connection.slack
      .removeReaction(threadId, messageTs, remove)
      .catch(() => {});
  }
  if (add) {
    await connection.slack
      .addReaction(threadId, messageTs, add)
      .catch(() => {});
  }
}

/** Subtypes people post; joins, bot posts and Slack's own messages are not. */
const HUMAN_SUBTYPES = new Set([
  "file_share",
  "thread_broadcast",
  "me_message",
]);

/** True for a message a person wrote that has something to forward. */
export function isHumanMessage(message: Message): boolean {
  const raw = message.raw as { subtype?: string; bot_id?: string } | null;
  if (message.author.isMe || message.author.isBot === true) return false;
  if (message.author.isSystem || raw?.bot_id) return false;
  if (raw?.subtype && !HUMAN_SUBTYPES.has(raw.subtype)) return false;
  return !isBlank(message.text) || message.attachments.length > 0;
}

/**
 * The ts of the Slack thread a message belongs to. A top-level direct
 * message starts its own thread, like a top-level channel message.
 */
export function rootTs(thread: Thread, message: Message): string {
  const threadTs = thread.id.split(":")[2] ?? "";
  const raw = message.raw as { thread_ts?: string } | null;
  return threadTs || raw?.thread_ts || message.id;
}
