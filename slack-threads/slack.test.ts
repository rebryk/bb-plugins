import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFiles, uploadFiles, type SlackConnection } from "./slack";

describe("extractFiles", () => {
  it("takes the slack-files fences out and keeps each path once", () => {
    const { text, paths } = extractFiles(
      "Here it is.\n\n```slack-files\n/tmp/a.png\n\n  /tmp/b.csv  \n```\n\nMore.\n```slack-files\n/tmp/a.png\n```",
    );
    expect(text).toBe("Here it is.\n\n\n\nMore.");
    expect(paths).toEqual(["/tmp/a.png", "/tmp/b.csv"]);
  });

  it("leaves text without fences alone", () => {
    expect(extractFiles("  [file] /tmp/a.png ")).toEqual({
      text: "[file] /tmp/a.png",
      paths: [],
    });
  });
});

describe("uploadFiles", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const connect = () => {
    let next = 0;
    const files = {
      getUploadURLExternal: vi.fn(async ({ filename }: { filename: string }) => {
        next += 1;
        return { ok: true, upload_url: `https://upload/${filename}`, file_id: `F${next}` };
      }),
      completeUploadExternal: vi.fn(async (_args: unknown) => ({ ok: true })),
    };
    const connection = {
      slack: { webClient: { files } },
    } as unknown as SlackConnection;
    return { connection, files };
  };

  it("sends each file's bytes, then shares them in the thread", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response("OK"));
    vi.stubGlobal("fetch", fetch);
    const { connection, files } = connect();
    await uploadFiles(connection, "C1", "1731.1", [
      { name: "a.png", data: Buffer.from("png") },
      { name: "b.csv", data: Buffer.from("x,y") },
    ]);
    expect(files.getUploadURLExternal).toHaveBeenCalledWith({ filename: "a.png", length: 3 });
    expect(fetch.mock.calls[1]?.[0]).toBe("https://upload/b.csv");
    expect(Buffer.from(fetch.mock.calls[1]?.[1].body as Uint8Array).toString()).toBe("x,y");
    expect(files.completeUploadExternal).toHaveBeenCalledWith({
      files: [{ id: "F1", title: "a.png" }, { id: "F2", title: "b.csv" }],
      channel_id: "C1",
      thread_ts: "1731.1",
    });
  });

  it("shares 10 files per message and posts at the top level without a thread", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("OK")));
    const { connection, files } = connect();
    const many = Array.from({ length: 11 }, (_, index) => ({
      name: `${index}.png`,
      data: Buffer.from("png"),
    }));
    await uploadFiles(connection, "D1", "", many);
    expect(files.completeUploadExternal).toHaveBeenCalledTimes(2);
    expect(files.completeUploadExternal.mock.calls[1]?.[0]).toEqual({
      files: [{ id: "F11", title: "10.png" }],
      channel_id: "D1",
    });
  });

  it("fails when Slack refuses the bytes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    const { connection, files } = connect();
    await expect(
      uploadFiles(connection, "C1", "1731.1", [{ name: "a.png", data: Buffer.from("png") }]),
    ).rejects.toThrow("Slack refused a.png: HTTP 500");
    expect(files.completeUploadExternal).not.toHaveBeenCalled();
  });
});
