import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Message } from "chat";
import type { SlackConnection } from "./slack";

/** The Slack adapter refuses bigger downloads, so they stay in Slack. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Files saved for one prompt at most; the rest stay in Slack. */
export const MAX_FILES = 20;
/** Files one reply uploads at most; the rest are noted as skipped. */
export const MAX_UPLOADS = 10;
/** How long Slack gets for one reply's files before the text goes alone. */
export const UPLOAD_TIMEOUT_MS = 60_000;
const TIMED_OUT = new Error("timed out");
/** A `slack-files` fence on lines of its own. */
const FILES_FENCE = /^```slack-files[ \t]*\n([\s\S]*?)^```[ \t]*$/gmu;
const NAME_CHARS = 100;
const ERROR_CHARS = 300;

/** A file from a Slack message: saved on disk, or why it was not. */
export type SavedFile =
  { name: string; path: string } | { name: string; error: string };

/** Safe characters only and no leading dots, so a Slack value stays in `dir`. */
const pathPart = (value: string) =>
  value.replace(/[^\w.-]/gu, "_").replace(/^\.+/u, "_");

/** A file name safe on disk, numbered so two files cannot collide. */
export const fileName = (name: string | undefined, index: number) =>
  `${index + 1}-${pathPart(name || "file").slice(-NAME_CHARS)}`;

/** The directory that holds one Slack thread's files. */
export const threadFilesDir = (root: string, slackKey: string) =>
  join(root, pathPart(slackKey));

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/**
 * Downloads the files of `messages` with the bot token into
 * `dir/<message ts>/`, at most MAX_FILES in the order given: put the messages
 * that matter most first. A file already on disk is not downloaded again.
 * Returns each message's files by message id; failures are kept as notes.
 */
export async function saveFiles(
  dir: string,
  messages: Message[],
): Promise<Map<string, SavedFile[]>> {
  let budget = MAX_FILES;
  const saved = new Map<string, SavedFile[]>();
  await Promise.all(
    messages.map(async (message) => {
      const files = message.attachments.map(async (attachment, index) => {
        const name = attachment.name || "file";
        if ((attachment.size ?? 0) > MAX_FILE_BYTES) {
          return {
            name,
            error: `too large (${megabytes(attachment.size ?? 0)}; the limit is ${megabytes(MAX_FILE_BYTES)})`,
          };
        }
        if (!attachment.fetchData) {
          return { name, error: "Slack gave no download link" };
        }
        if (budget <= 0) {
          return { name, error: `over the limit of ${MAX_FILES} files` };
        }
        budget -= 1;
        const path = join(dir, pathPart(message.id), fileName(name, index));
        try {
          if (!(await exists(path))) {
            const data = await attachment.fetchData();
            await mkdir(join(dir, pathPart(message.id)), { recursive: true });
            // A download cut short never shows up as a whole file.
            await writeFile(
              `${path}.part`,
              data instanceof ArrayBuffer ? new Uint8Array(data) : data,
            );
            await rename(`${path}.part`, path);
          }
          return { name, path };
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { name, error: text.slice(0, ERROR_CHARS) };
        }
      });
      if (files.length > 0) saved.set(message.id, await Promise.all(files));
    }),
  );
  return saved;
}

/** Deletes one Slack thread's files; a missing directory is fine. */
export const removeFiles = (dir: string) =>
  rm(dir, { recursive: true, force: true });

/** Takes the `slack-files` fences out of a reply: the rest and their paths. */
export function extractFiles(markdown: string): {
  text: string;
  paths: string[];
} {
  const paths = new Set<string>();
  const text = markdown.replace(FILES_FENCE, (_fence, list: string) => {
    for (const line of list.split("\n"))
      if (line.trim()) paths.add(line.trim());
    return "";
  });
  return { text, paths: [...paths] };
}

const isInside = (root: string, path: string) => {
  const rest = relative(root, path);
  return (
    rest !== "" &&
    rest !== ".." &&
    !rest.startsWith(`..${sep}`) &&
    !isAbsolute(rest)
  );
};

/** A file's contents, or why it cannot be attached. */
async function readUpload(
  path: string,
  roots: string[],
): Promise<{ data: Buffer } | { error: string }> {
  if (!isAbsolute(path)) return { error: "not an absolute path" };
  try {
    const file = await realpath(path);
    const allowed = await Promise.all(
      roots.map((root) =>
        realpath(root).then(
          (dir) => isInside(dir, file),
          () => false,
        ),
      ),
    );
    if (!allowed.includes(true)) return { error: "outside thread storage" };
    const info = await stat(file);
    if (!info.isFile()) return { error: "not a file" };
    if (info.size > MAX_FILE_BYTES) {
      return {
        error: `too large (${megabytes(info.size)}; the limit is ${megabytes(MAX_FILE_BYTES)})`,
      };
    }
    return { data: await readFile(file) };
  } catch {
    return { error: "not found or not readable" };
  }
}

/**
 * Uploads files under `roots` into a Slack thread as one message, at most
 * MAX_UPLOADS of MAX_FILE_BYTES each, giving Slack UPLOAD_TIMEOUT_MS. Returns
 * a note for each file that was not uploaded, without its directory.
 */
export async function uploadFiles(
  connection: SlackConnection,
  channelId: string,
  threadTs: string,
  paths: string[],
  roots: string[],
): Promise<string[]> {
  const notes: string[] = [];
  const uploads: { file: Buffer; filename: string }[] = [];
  for (const path of paths) {
    const filename = basename(path);
    const read =
      uploads.length >= MAX_UPLOADS
        ? { error: `over the limit of ${MAX_UPLOADS} files` }
        : await readUpload(path, roots);
    if ("error" in read) notes.push(`${filename}: ${read.error}`);
    else uploads.push({ file: read.data, filename });
  }
  if (uploads.length === 0) return notes;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      connection.slack.webClient.filesUploadV2({
        channel_id: channelId,
        thread_ts: threadTs,
        file_uploads: uploads,
      }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(TIMED_OUT), UPLOAD_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    const code = (error as { data?: { error?: unknown } } | null)?.data?.error;
    const reason =
      error === TIMED_OUT
        ? "timed out"
        : typeof code === "string"
          ? code
          : "upload failed";
    notes.push(...uploads.map(({ filename }) => `${filename}: ${reason}`));
  } finally {
    clearTimeout(timer);
  }
  return notes;
}
