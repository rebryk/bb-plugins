import { expect, it } from "vitest";
import { hasUsageLeft, type PoolStatus } from "./usage";

const NOW = 1_000_000;
const window = (utilization: number, resetAt: number, status = "allowed") => ({
  windowMinutes: 300, utilization, resetAt, status,
});
const account = (
  provider: string,
  limitWindows: PoolStatus["accounts"][number]["limitWindows"],
  extra: Partial<PoolStatus["accounts"][number]> = {},
) => ({
  provider, enabled: true, priority: 100, status: "ready", limitWindows, ...extra,
});
const pool = (...accounts: PoolStatus["accounts"]): PoolStatus => ({
  routing: { claude: true, codex: true }, accounts,
});

it("finds usage left only on accounts with every window open", () => {
  const spent = account("claude", [window(1, NOW + 1, "rejected")], { status: "exhausted" });
  expect(hasUsageLeft(pool(spent), "claude-code", "claude-opus-5-5", NOW)).toBe(false);
  expect(hasUsageLeft(pool(account("claude", [window(0.96, NOW + 1)])), "claude-code", "", NOW)).toBe(false);
  expect(hasUsageLeft(pool(spent, account("claude", [window(0.2, NOW + 1)])), "claude-code", "", NOW)).toBe(true);
  expect(hasUsageLeft(pool(spent), "codex", "", NOW)).toBe(false);
  expect(hasUsageLeft(pool(spent, account("codex", [window(0, NOW + 1)])), "codex", "", NOW)).toBe(true);
});

it("skips held accounts", () => {
  const held = account("claude", [window(0.2, NOW + 1)], { heldUntil: NOW + 1 });
  expect(hasUsageLeft(pool(held), "claude-code", "", NOW)).toBe(false);
  expect(hasUsageLeft(pool({ ...held, heldUntil: NOW - 1 }), "claude-code", "", NOW)).toBe(true);
});

it("counts a refused account again once its window has reset", () => {
  const reset = account("claude", [window(1, NOW - 1, "rejected")], { status: "exhausted" });
  expect(hasUsageLeft(pool(reset), "claude-code", "claude-opus-5-5", NOW)).toBe(true);
});

it("checks the model family's weekly limit", () => {
  const opusOut = account("claude", [window(0.1, NOW + 1)], {
    familyWeekly: { opus: { utilization: 1, resetAt: NOW + 1, status: "rejected" }, fable: null },
  });
  expect(hasUsageLeft(pool(opusOut), "claude-code", "claude-opus-5-5", NOW)).toBe(false);
  expect(hasUsageLeft(pool(opusOut), "claude-code", "claude-fable-5-2", NOW)).toBe(true);
});

it("knows nothing about providers outside the pool", () => {
  expect(hasUsageLeft(pool(), "acp-grok", "", NOW)).toBeNull();
  expect(hasUsageLeft({ routing: { claude: false }, accounts: [] }, "claude-code", "", NOW)).toBeNull();
});
