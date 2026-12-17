import { createHash, randomUUID } from "node:crypto";
import type {
  BbPluginApi,
  experimental_PluginServerBridgeHost as Host,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { UserError } from "./context";
import { quote, replyText } from "./format";

export const botName = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}_ -]{1,48}$/u);
export const accountKey = z.string().regex(/^[\w.+/=-]{16,512}$/);
const session = z.string().regex(/^[\w-]{1,128}$/);
const backend = "https://api2.cursor.sh";
const config = z
  .array(
    z.strictObject({
      name: botName,
      session,
      key: accountKey,
      projectId: z.string().regex(/^proj_[\w-]+$/),
      tools: z.boolean().default(false),
      replaces: z.string().optional(),
    }),
  )
  .max(20);

export function parseChats(value = "") {
  if (!value.trim()) return [];
  const chats = config.parse(JSON.parse(value));
  if (
    new Set(chats.map((c) => c.session)).size !== chats.length ||
    new Set(chats.map((c) => c.name.toLowerCase())).size !== chats.length
  )
    throw new UserError("Use unique Grok Bot sessions and names.");
  return chats.map(({ key, name, ...chat }) => ({
    name,
    key,
    chat,
    model: "bot-" + digest("chat/" + chat.session).slice(0, 24),
  }));
}

type Chat = ReturnType<typeof parseChats>[number];
type Kv = BbPluginApi["storage"]["kv"];
const sequence = z.string().regex(/^\d{1,24}$/);
const roster = z.object({
  agents: z
    .array(z.object({ id: z.string(), agentId: z.string(), name: z.string() }))
    .default([]),
});
const transcript = z.object({
  entries: z
    .array(
      z.object({
        seq: sequence,
        updatedSeq: sequence,
        entryKind: z.string(),
        body: z.string().optional(),
      }),
    )
    .default([]),
});
const statuses = z.object({
  statuses: z
    .array(z.object({ isRunning: z.boolean().optional() }))
    .default([]),
});
interface Entry {
  seq: string;
  updatedSeq: string;
  kind: string;
  role?: string;
  text?: string;
}
interface Progress {
  thread: string;
  cursor: string;
  last: string;
  echo?: { hash: string; until: number };
  recent?: [string, string][];
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function echoHash(text: string) {
  return digest(text.trim().replace(/\r\n?/g, "\n").normalize());
}

const rejected = "Update the Grok Bot chat key in plugin settings.";
async function post(
  path: string,
  bearer: string,
  signal: AbortSignal,
  body: object,
) {
  const response = await fetch(backend + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + bearer,
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new UserError(
      response.status === 401 || response.status === 403
        ? rejected
        : "Could not reach the linked Grok Bot chat.",
    );
  }
  return response.json();
}

// GrokBotService takes a short-lived access token, exchanged for the key.
const tokens = new Map<string, { token: string; until: number }>();
async function request(
  key: string,
  signal: AbortSignal,
  method: string,
  body: object,
) {
  let cached = tokens.get(key);
  if (!cached || cached.until < Date.now()) {
    const { accessToken } = z
      .object({ accessToken: z.string() })
      .parse(await post("/auth/exchange_user_api_key", key, signal, {}));
    cached = { token: accessToken, until: Date.now() + 50 * 60000 };
    tokens.set(key, cached);
  }
  return post(
    "/aiserver.v1.GrokBotService/" + method,
    cached.token,
    signal,
    body,
  ).catch((error) => {
    if (error.message === rejected && tokens.get(key) === cached)
      tokens.delete(key);
    throw error;
  });
}

// A chat's session is the bot's server id. Reads and sends take its agent id.
const agents = new Map<string, string>();
async function agentId(bot: Chat, signal: AbortSignal) {
  const id = bot.key + " " + bot.chat.session;
  const known = agents.get(id);
  if (known) return known;
  const list = roster.parse(
    await request(bot.key, signal, "ListGrokBotAgents", {}),
  );
  const agent = list.agents.find((a) => a.id === bot.chat.session);
  if (!agent)
    throw new UserError("Check that the bot still exists in Grok Bot.");
  agents.set(id, agent.agentId);
  return agent.agentId;
}

// Bots are made in Grok Bot. Resolve the exact name and never create one.
export async function openSession(
  key: string,
  name: string,
  mode: "create" | "connect",
  signal: AbortSignal,
) {
  if (mode === "create")
    throw new UserError(
      "Create the bot in Grok Bot, then choose Connect existing bot.",
    );
  const list = roster.parse(
    await request(key, signal, "ListGrokBotAgents", {}),
  );
  const found = list.agents.filter((a) => a.name === name);
  if (found.length !== 1)
    throw new UserError("Check the exact bot name in Grok Bot.");
  return session.parse(found[0].id);
}

function decode({
  seq,
  updatedSeq,
  entryKind: kind,
  body,
}: z.infer<typeof transcript>["entries"][number]): Entry {
  let data: {
    role?: unknown;
    content?: unknown;
    message?: { type?: unknown; content?: unknown };
  } = {};
  try {
    data = JSON.parse(Buffer.from(body ?? "", "base64").toString()) ?? {};
  } catch {}
  const text =
    kind === "message"
      ? data.content
      : data.message?.type === "text"
        ? data.message.content
        : undefined;
  return {
    seq,
    updatedSeq,
    kind,
    role: typeof data.role === "string" ? data.role : undefined,
    text: typeof text === "string" ? text : undefined,
  };
}

// Pages run back from the newest entry to the cursor. An edit keeps its
// seq and gets a new updatedSeq, so the first page also catches recent
// edits. Read status first so a reply written before idle is included.
async function read(bot: Chat, signal: AbortSignal, cursor: string) {
  const agent = await agentId(bot, signal);
  const status = statuses.parse(
    await request(bot.key, signal, "ListGrokBotAgentStatuses", {
      agentIds: [agent],
    }),
  );
  const rows: Entry[] = [];
  let beforeSeq: string | undefined;
  for (let limit = 20; ; limit = 100) {
    signal.throwIfAborted();
    const { entries } = transcript.parse(
      await request(bot.key, signal, "ListGrokBotTranscriptEntries", {
        agentId: agent,
        sessionId: "",
        limit,
        beforeSeq,
      }),
    );
    const oldest = entries.at(-1)?.seq;
    if (oldest && beforeSeq && BigInt(oldest) >= BigInt(beforeSeq))
      throw new Error("Invalid Grok page");
    rows.push(...entries.map(decode));
    if (entries.length < limit || BigInt(oldest!) <= BigInt(cursor)) break;
    beforeSeq = oldest;
  }
  const order = (key: "seq" | "updatedSeq") => (a: Entry, b: Entry) =>
    BigInt(a[key]) < BigInt(b[key]) ? -1 : 1;
  const changes = rows.filter((e) => BigInt(e.updatedSeq) > BigInt(cursor));
  return {
    cursor: changes.sort(order("updatedSeq")).at(-1)?.updatedSeq ?? cursor,
    // Without a status record the bot's state is unknown. Never send then.
    idle:
      status.statuses.length > 0 && !status.statuses.some((s) => s.isRunning),
    entries: changes.sort(order("seq")),
  };
}

function user(entry: Entry) {
  return entry.kind === "message" && entry.role === "user";
}

function render(
  entry: Entry,
  edited: boolean,
  sensitive: (text: string) => boolean,
) {
  const label = user(entry) ? "**You · Grok Bot**\n\n" : "";
  const content = !entry.text?.trim()
    ? entry.kind === "voice-call"
      ? "Voice call · Open in Grok Bot"
      : "Attachment or card · Open in Grok Bot"
    : sensitive(entry.text)
      ? "Message hidden because it may contain credentials."
      : user(entry)
        ? quote(entry.text)
        : replyText(entry.text);
  const text = (edited ? "**Updated in Grok Bot**\n\n" : "") + label + content;
  const key = { providerItemId: "grok-" + entry.updatedSeq };
  return [
    { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
    { kind: "item.textDelta", key, channel: "agentMessage", text },
    { kind: "item.textClose", key, channel: "agentMessage", text },
  ] as const;
}

export function mirror(
  bot: Chat,
  kv: Kv,
  host: Host,
  available: (threadId: string, background: boolean) => Promise<boolean>,
  sensitive: (text: string) => boolean,
) {
  const key = "chat-" + bot.model;
  const lifetime = new AbortController();
  let idleRead: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let delay = 12000;

  async function refresh(
    state: Progress,
    signal: AbortSignal,
    background: boolean,
  ) {
    let posted = false;
    let replied = false;
    const data = await read(bot, signal, state.cursor);
    if (!(await available(state.thread, background)))
      throw new UserError("Open the linked Grok Bot thread before sending.");
    signal.throwIfAborted();
    const before = state.cursor;
    const deltas: Parameters<Host["emit"]>[1][number][] = [];
    const expired = state.echo && state.echo.until <= Date.now();
    if (expired) delete state.echo;
    const recent = new Map(state.recent);
    for (const entry of data.entries) {
      const edited = BigInt(entry.seq) <= BigInt(state.last);
      if (!edited) state.last = entry.seq;
      if (
        !user(entry) &&
        entry.kind !== "send-message" &&
        entry.kind !== "voice-call"
      )
        continue;
      // Grok can advance updatedSeq without changing a message.
      // Remember the outgoing echo too, or it returns as a user edit.
      const hash = digest(JSON.stringify([entry.kind, entry.role, entry.text]));
      if (edited && recent.get(entry.seq) === hash) continue;
      recent.set(entry.seq, hash);
      if (recent.size > 32) recent.delete(recent.keys().next().value!);
      if (!edited && user(entry)) {
        posted = true;
        // Entries have no client message ID. Never discard a different text.
        if (
          state.echo &&
          entry.text &&
          echoHash(entry.text) === state.echo.hash
        ) {
          delete state.echo;
          continue;
        }
      }
      if (!edited && entry.kind === "send-message" && (posted || !state.echo))
        replied = true;
      deltas.push(...render(entry, edited, sensitive));
    }
    if (deltas.length) {
      if (background) deltas.unshift({ kind: "turn.open" });
      if (background)
        deltas.push({ kind: "turn.boundary", status: "completed" });
      host.emit(state.thread, deltas);
    }
    state.cursor = data.cursor;
    state.recent = [...recent];
    if (expired || before !== data.cursor || (!background && before === "-1"))
      await kv.set(key, state);
    return { idle: data.idle, replied, posted };
  }

  async function poll() {
    const controller = new AbortController();
    idleRead = controller;
    try {
      const state = await kv.get<Progress>(key);
      if (state && (await available(state.thread, true)))
        await refresh(state, controller.signal, true);
      delay = 12000;
    } catch {
      if (!controller.signal.aborted) delay = Math.min(delay * 2, 120000);
    } finally {
      idleRead = undefined;
      if (!lifetime.signal.aborted) timer = setTimeout(poll, delay);
    }
  }
  timer = setTimeout(poll, 1000);

  return {
    pause() {
      idleRead?.abort();
    },
    dispose() {
      lifetime.abort();
      idleRead?.abort();
      clearTimeout(timer);
    },
    async send(
      thread: string,
      text: string | undefined,
      stop: AbortSignal,
      finish: () => void,
      fail: (message: string) => void,
    ) {
      const signal = AbortSignal.any([stop, lifetime.signal]);
      if (!(await available(thread, false)))
        throw new UserError("Open this bot in the configured project.");
      const saved = await kv.get<Progress>(key);
      const state: Progress =
        saved?.thread === thread ? saved : { thread, cursor: "-1", last: "-1" };
      const { idle } = await refresh(state, signal, false);
      signal.throwIfAborted();
      if (text === undefined) return finish();
      if (!idle)
        throw new UserError(
          "Grok Bot is still working. Wait for its reply before sending.",
        );
      state.echo = { hash: echoHash(text), until: Date.now() + 10 * 60000 };
      await kv.set(key, state);
      signal.throwIfAborted();
      const messageId = randomUUID();
      try {
        const receipt = z.object({ delivery: z.string() }).parse(
          await request(bot.key, signal, "SendGrokBotUserMessage", {
            agentId: await agentId(bot, signal),
            text,
            sessionId: "",
            messageId,
            attachmentPaths: [],
            attachmentNames: [],
            sentAtMs: String(Date.now()),
            isFork: false,
            source: 1,
            initiator: 1,
            sendSource: 1,
          }),
        );
        if (
          ![
            "GROK_BOT_USER_MESSAGE_DELIVERY_ACCEPTED_BOX",
            "GROK_BOT_USER_MESSAGE_DELIVERY_ACCEPTED_TEMPORAL",
            "GROK_BOT_USER_MESSAGE_DELIVERY_DUPLICATE",
          ].includes(receipt.delivery)
        )
          throw new Error();
      } catch {
        throw new UserError(
          "Grok Bot may have received the message. Check its chat before retrying.",
        );
      }
      signal.throwIfAborted();
      // Release the selected tools as soon as the POST succeeds. Keep reading
      // until idle. A bot may finish a run without posting a text reply.
      let busy = false;
      let posted = false;
      let idleReads = 0;
      let failures = 0;
      let next = setTimeout(follow, 900);
      signal.addEventListener("abort", () => clearTimeout(next), {
        once: true,
      });
      async function follow() {
        try {
          const batch = await refresh(state, signal, false);
          posted ||= batch.posted;
          if (!batch.idle) busy = true;
          else if (posted || busy) {
            if (busy || batch.replied || ++idleReads >= 5) return finish();
          } else if (++idleReads >= 20) {
            return fail(
              "No delivery confirmation. Check Grok Bot before retrying.",
            );
          }
          failures = 0;
        } catch {
          if (signal.aborted) return;
          if (++failures === 3)
            return fail(
              "Grok Bot may still be working. Check its chat before retrying.",
            );
        }
        if (!signal.aborted) next = setTimeout(follow, 900 * 2 ** failures);
      }
    },
  };
}
