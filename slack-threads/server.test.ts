import { readFile, access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import type { Message, Thread } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "./server";
import { connectSlack, isOwnPost, postMarkdown, uploadFiles, type InboundHandler, type SlackConnection } from "./slack";
import { openStore } from "./store";
import type { Interaction } from "./interactions";

vi.mock("./slack", async (original) => ({
  ...await original<typeof import("./slack")>(),
  connectSlack: vi.fn(),
  react: vi.fn(),
  channelName: vi.fn(async () => "test-channel"),
  permalink: vi.fn(async () => null),
  postMarkdown: vi.fn(async (...args: unknown[]) => {
    (args[4] as { onRoot?: (ts: string) => void } | undefined)?.onRoot?.("1731.5");
    return "1731.5";
  }),
  uploadFiles: vi.fn(async () => {}),
}));

const message = (id: string, name: string, isMention = true): Message => ({
  id, text: "here", isMention,
  author: { userName: "ann", userId: "U1", isMe: false },
  attachments: [{ type: "image", name, fetchData: async () => Buffer.from(name) }],
}) as Message;

let host: ReturnType<typeof createFakePluginHost>;
let inbound: InboundHandler;
let connection: SlackConnection;
let history: Message[];
let thread: Thread;
let filesDir: string;
const spawn = vi.fn(async (_input: unknown) => makeThreadResponse({ id: "thr_test" }));
const send = vi.fn(async (_input: unknown) => ({}));
const resolve = vi.fn(async (_input: unknown) => ({}));
let pending: Interaction[];

beforeEach(async () => {
  vi.clearAllMocks();
  pending = [];
  history = [];
  host = createFakePluginHost({
    pluginId: "slack-threads", agentSkillIds: ["slack-threads"],
    settings: { botToken: "test", appToken: "test", projectId: "proj_test" },
    sdk: { threads: { spawn, send, interactions: {
      list: async () => pending,
      resolve,
    } } },
  });
  filesDir = join(dirname(host.bb.storage.database().name), "slack-files/T1_C1_1731.1");
  thread = {
    id: "slack:C1:1731.1", isDM: false,
    subscribe: vi.fn(), unsubscribe: vi.fn(),
    adapter: { fetchMessages: async () => ({ messages: history }) },
  } as unknown as Thread;
  connection = {
    identity: { teamId: "T1", teamName: "test", botUserId: "B1", botName: "test" },
    bot: { shutdown: async () => {}, getState: () => ({ unsubscribe: vi.fn(), subscribe: vi.fn() }) },
  } as unknown as SlackConnection;
  vi.mocked(connectSlack).mockImplementation(async (options) => {
    inbound = options.onInbound;
    return connection;
  });
  await plugin(host.bb);
  host.harness.behavior.runService("socket");
  await vi.waitFor(() => expect(connectSlack).toHaveBeenCalled());
});

afterEach(async () => { await host.harness.lifecycle.dispose(); });

it("forwards history, mentions and DM attachments, then cleans up on deletion", async () => {
  history = [message("1731.0", "old.png", false)];
  await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
  const prompt = spawn.mock.calls[0]?.[0];
  expect(prompt).toMatchObject({ prompt: expect.stringContaining("1-first.png") });
  expect(prompt).toMatchObject({ prompt: expect.stringContaining("1-old.png") });
  expect(await readFile(join(filesDir, "1731.0/1-old.png"), "utf8")).toBe("old.png");

  history = [message("1731.2", "context.png", false)];
  await inbound(connection, thread, [message("1731.3", "next.png")], "mention");
  expect(send.mock.calls[0]?.[0]).toMatchObject({ input: [{
    text: expect.stringContaining("1-context.png"), type: "text", mentions: [],
  }] });
  expect(send.mock.calls[0]?.[0]).toMatchObject({ input: [{
    text: expect.stringContaining("1-next.png"), type: "text", mentions: [],
  }] });

  Object.assign(thread, { isDM: true });
  await inbound(connection, thread, [message("1731.4", "dm.png", false)], "direct");
  expect(send.mock.calls[1]?.[0]).toMatchObject({ input: [{
    text: expect.stringContaining("1-dm.png"), type: "text", mentions: [],
  }] });
  expect(await readFile(join(filesDir, "1731.4/1-dm.png"), "utf8")).toBe("dm.png");
  await host.harness.behavior.emitThreadEvent("thread.deleted", {
    thread: makeThreadResponse({ id: "thr_test" }),
  });
  await expect(access(filesDir)).rejects.toThrow();
});

it.each([true, false])("keeps attachment paths in free-text answers (mention: %s)", async (mention) => {
  await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
  pending = [{
    id: "interaction_test", status: "pending", createdAt: 1,
    payload: { kind: "user_question", questions: [
      { id: "screen", prompt: "Show the screen", allowFreeText: true },
    ] },
  }] as Interaction[];
  await inbound(connection, thread, [message("1731.2", "answer.png", mention)], "subscribed");
  expect(resolve.mock.calls[0]?.[0]).toMatchObject({
    threadId: "thr_test", interactionId: "interaction_test",
    resolution: { kind: "user_answer", answers: { screen: {
      selected: [], freeText: expect.stringContaining("1-answer.png"),
    } } },
  });
  expect(await readFile(join(filesDir, "1731.2/1-answer.png"), "utf8")).toBe("answer.png");
  expect(send).not.toHaveBeenCalled();
});

it("forwards approval attachments to the worker after resolving approval", async () => {
  await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
  openStore(host.bb).addTask({
    workerThreadId: "thr_worker", slackKey: "T1:C1:1731.1", title: "test",
  });
  host.harness.inspection.sdk.stub("threads.interactions.list", async ({ threadId }) =>
    threadId === "thr_worker" ? pending : []);
  pending = [{
    id: "interaction_test", status: "pending", createdAt: 1,
    payload: { kind: "approval", availableDecisions: ["allow_once", "deny"] },
  }] as Interaction[];
  const answer = message("1731.2", "approved.png", false);
  Object.assign(answer, { text: "approve" });
  await inbound(connection, thread, [answer], "subscribed");
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    threadId: "thr_worker", mode: "auto", input: [{
      type: "text", text: expect.stringContaining("1-approved.png"), mentions: [],
    }],
  });
  expect(resolve.mock.calls[0]?.[0]).toMatchObject({
    threadId: "thr_worker", resolution: { decision: "allow_once" },
  });
  expect(send.mock.invocationCallOrder[0]).toBeGreaterThan(resolve.mock.invocationCallOrder[0]!);
});

it("lets only top-level posts through in ownPosts channels", () => {
  const ownPosts = (channelId: string) => channelId === "C1";
  expect(isOwnPost({ channel: "C1", ts: "1.1" }, ownPosts)).toBe(true);
  expect(isOwnPost({ channel: "C1", ts: "1.2", thread_ts: "1.1" }, ownPosts)).toBe(false);
  expect(isOwnPost({ channel: "C2", ts: "1.1" }, ownPosts)).toBe(false);
});

it("hands another system's post to a new bb thread and posts nothing on NO_REPLY", async () => {
  const posted = await host.harness.behavior.runCli(["post", "--channel", "C0GENERAL", "--text", "Daily report"]);
  expect(posted.exitCode).toBe(0);
  const echo = Object.assign(Object.create(thread), { id: "slack:C0GENERAL:1731.5" }) as Thread;
  await inbound(connection, echo, [message("1731.5", "report.png", false)], "own");
  expect(spawn).not.toHaveBeenCalled();
  vi.mocked(postMarkdown).mockClear();

  const alert = message("1731.1", "chart.png", false);
  Object.assign(alert, { text: "[ALERT] Few tutor sessions" });
  await inbound(connection, thread, [alert], "own");
  expect(spawn.mock.calls[0]?.[0]).toMatchObject({
    prompt: expect.stringMatching(/\[ALERT\] Few tutor sessions[\s\S]*NO_REPLY/u),
  });
  await host.harness.behavior.emitThreadEvent("thread.idle", {
    thread: makeThreadResponse({ id: "thr_test" }), lastAssistantText: " NO_REPLY ",
  });
  expect(postMarkdown).not.toHaveBeenCalled();
  host.harness.inspection.sdk.stub("threads.defaultExecutionOptions", async () => null);
  host.harness.inspection.sdk.stub("plugins.callRpc", async () => null);
  await host.harness.behavior.emitThreadEvent("thread.idle", {
    thread: makeThreadResponse({ id: "thr_test" }), lastAssistantText: "Real incident",
  });
  expect(postMarkdown).toHaveBeenCalledWith(connection, "C1", "1731.1", "Real incident", expect.anything());
});

it("uploads the files of a slack-files fence under the reply and notes the ones it cannot read", async () => {
  await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
  const stub = host.harness.inspection.sdk.stub;
  stub("threads.defaultExecutionOptions", async () => null);
  stub("plugins.callRpc", async () => null);
  stub("threads.get", async () => makeThreadResponse({ id: "thr_test", environmentId: "env_test" }));
  stub("environments.get", async () => ({ id: "env_test", hostId: "host_remote" }));
  const read = vi.fn(async ({ path }: { path: string }) => {
    if (path !== "/shots/persona.png") throw new Error("ENOENT");
    return { path, content: Buffer.from("png").toString("base64"), contentEncoding: "base64", sha256: "", sizeBytes: 3 };
  });
  stub("files.read", read);
  vi.mocked(postMarkdown).mockClear();

  await host.harness.behavior.emitThreadEvent("thread.idle", {
    thread: makeThreadResponse({ id: "thr_test" }),
    lastAssistantText: "Screenshot:\n\n```slack-files\n/shots/persona.png\n/shots/missing.png\nrelative.png\n```",
  });

  expect(read).toHaveBeenCalledWith({ path: "/shots/persona.png", hostId: "host_remote" });
  expect(postMarkdown).toHaveBeenCalledWith(
    connection, "C1", "1731.1",
    "Screenshot:\n\n_(2 files could not be attached: missing.png: ENOENT; relative.png: not an absolute path)_",
    expect.anything(),
  );
  expect(uploadFiles).toHaveBeenCalledWith(connection, "C1", "1731.1", [
    { name: "persona.png", data: Buffer.from("png") },
  ]);
  expect(vi.mocked(postMarkdown).mock.invocationCallOrder[0])
    .toBeLessThan(vi.mocked(uploadFiles).mock.invocationCallOrder[0]!);
});

it("posts --file uploads in the thread of a new post", async () => {
  host.harness.inspection.sdk.stub("files.read", async ({ path }: { path: string }) => ({
    path, content: "a,b", contentEncoding: "utf8", sha256: "", sizeBytes: 3,
  }));
  const posted = await host.harness.behavior.runCli([
    "post", "--channel", "C0GENERAL", "--text", "Report", "--file", "/tmp/report.csv",
  ]);
  expect(posted.exitCode).toBe(0);
  expect(uploadFiles).toHaveBeenCalledWith(connection, "C0GENERAL", "1731.5", [
    { name: "report.csv", data: Buffer.from("a,b") },
  ]);
});

describe("fallback provider", () => {
  const exhausted = {
    routing: { claude: true, codex: true },
    accounts: [
      { provider: "claude", enabled: true, priority: 100, status: "exhausted",
        limitWindows: [{ windowMinutes: 300, utilization: 1, resetAt: Date.now() + 3_600_000, status: "rejected" }] },
      { provider: "codex", enabled: true, priority: 100, status: "ready",
        limitWindows: [{ windowMinutes: 10080, utilization: 0, resetAt: Date.now() + 3_600_000, status: "allowed" }] },
    ],
  };
  const failedTurn = (category: string, detail: string) => async () => [
    { type: "turn/completed", scope: { turnId: "t1" }, data: { status: "failed" } },
    { type: "provider/error", scope: { turnId: "t1" }, data: { detail, errorInfo: { category } } },
  ];
  const fail = (id: string, extra: Record<string, unknown> = {}) =>
    host.harness.behavior.emitThreadEvent("thread.failed", {
      thread: makeThreadResponse({
        id, providerId: "claude-code", projectId: "proj_test",
        environmentId: `env_${id}`, title: "#test · question", ...extra,
      }),
      error: null,
    });
  const deleted = vi.fn(async (_input: unknown) => ({}));
  const update = vi.fn(async (_input: unknown) => makeThreadResponse({ id: "thr_worker" }));

  beforeEach(async () => {
    await host.harness.behavior.setSettings({
      provider: "claude-code", model: "claude-opus-5-5", reasoningLevel: "xhigh",
      fallbackProvider: "codex", fallbackModel: "gpt-6.2-sol",
    });
    const stub = host.harness.inspection.sdk.stub;
    stub("plugins.callRpc", async () => exhausted);
    stub("providers.models", async () => ({ models: [{
      id: "gpt-6.2-sol", model: "gpt-6.2-sol", isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }],
    }] }));
    stub("threads.defaultExecutionOptions", async () => ({ model: "claude-opus-5-5" }));
    stub("threads.events.list", failedTurn("rate-limit", "API Error: Request rejected (429)"));
    stub("threads.queuedMessages.list", async () => []);
    stub("threads.queuedMessages.delete", deleted);
    stub("threads.update", update);
  });

  it("starts coordinators on the fallback while the main provider has no usage left", async () => {
    await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({ providerId: "codex", model: "gpt-6.2-sol" });
  });

  it("hands a coordinator that ran out of usage to a fallback thread in its workspace", async () => {
    await host.harness.behavior.setSettings({ fallbackProvider: "" });
    await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
    await host.harness.behavior.setSettings({ fallbackProvider: "codex" });
    openStore(host.bb).addTask({ workerThreadId: "thr_worker", slackKey: "T1:C1:1731.1", title: "Report" });
    host.harness.inspection.sdk.stub("threads.getPluginMetadata", async () => ({
      role: "coordinator", slack: { channelId: "C1", threadTs: "1731.1" },
    }));
    host.harness.inspection.sdk.stub("threads.queuedMessages.list", async () => [
      { id: "qmsg_retry", payload: { kind: "retry" }, content: [{ type: "text", text: "Please continue." }] },
      { id: "qmsg_result", payload: { kind: "message" }, content: [{ type: "text", text: "Worker result: 42" }] },
    ]);
    spawn.mockImplementationOnce(async () => makeThreadResponse({ id: "thr_codex" }));
    vi.mocked(postMarkdown).mockClear();

    await fail("thr_test");

    expect(spawn.mock.calls[1]?.[0]).toMatchObject({
      providerId: "codex", model: "gpt-6.2-sol", projectId: "proj_test",
      environment: { type: "reuse", environmentId: "env_thr_test" },
      prompt: expect.stringMatching(/bb thread log thr_test[\s\S]*thr_worker: Report/u),
      pluginMetadata: { role: "coordinator" },
    });
    expect(spawn.mock.calls[1]?.[0]).not.toHaveProperty("parentThreadId");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      threadId: "thr_codex",
      input: [expect.objectContaining({ text: expect.stringContaining("Worker result: 42") })],
    }));
    expect(send.mock.calls[0]?.[0]).not.toMatchObject({ input: [{ text: expect.stringContaining("Please continue.") }] });
    expect(deleted).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thr_worker", parentThreadId: "thr_codex" }));
    expect(postMarkdown).not.toHaveBeenCalled();
    expect(openStore(host.bb).forBbThread("thr_codex")).toHaveLength(1);

    // The retired thread failing again is not handed over twice.
    spawn.mockClear();
    await fail("thr_test");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("hands a worker to a fallback worker under its Slack thread's current coordinator", async () => {
    openStore(host.bb).save({
      slackKey: "T1:C1:1731.1", bbThreadId: "thr_new_coordinator", teamId: "T1", channelId: "C1",
      threadTs: "1731.1", channelName: null, permalink: null, origin: "slack",
    });
    openStore(host.bb).addTask({ workerThreadId: "thr_worker", slackKey: "T1:C1:1731.1", title: "Report" });
    host.harness.inspection.sdk.stub("threads.getPluginMetadata", async () => ({ role: "worker", channelId: "C1" }));
    spawn.mockImplementationOnce(async () => makeThreadResponse({ id: "thr_codex_worker" }));

    await fail("thr_worker", { parentThreadId: "thr_old_coordinator" });

    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      providerId: "codex", reasoningLevel: "xhigh", parentThreadId: "thr_new_coordinator",
      environment: { type: "reuse", environmentId: "env_thr_worker" },
    });
    expect(openStore(host.bb).activeTasks("thr_codex_worker")).toHaveLength(1);
    expect(openStore(host.bb).activeTasks("thr_worker")).toHaveLength(0);
  });

  it("keeps a thread that failed for another reason", async () => {
    await host.harness.behavior.setSettings({ fallbackProvider: "" });
    await inbound(connection, thread, [message("1731.1", "first.png")], "mention");
    await host.harness.behavior.setSettings({ fallbackProvider: "codex" });
    host.harness.inspection.sdk.stub("threads.getPluginMetadata", async () => ({
      role: "coordinator", slack: { channelId: "C1" },
    }));
    host.harness.inspection.sdk.stub("threads.events.list", failedTurn("context-window-exceeded", "Context window exceeded"));
    spawn.mockClear();
    await fail("thr_test");
    expect(spawn).not.toHaveBeenCalled();
    expect(postMarkdown).toHaveBeenCalledWith(
      connection, "C1", "1731.1", expect.stringContaining("stopped with an error"), expect.anything(),
    );
  });
});
