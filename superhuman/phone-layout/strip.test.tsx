// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { COLUMN } from "./layout";
import { Strip } from "./strip";

// The strip's Attach files and microphone show BB's icons.
beforeAll(() => installTestPluginRuntime());

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute(COLUMN);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("strip", () => {
  it("passes a tap on a stand-in to its button as a click, and a hold as a right click", async () => {
    // jsdom lays nothing out; the strip leaves out buttons that take no room.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    document.body.innerHTML = `
      <header><div data-testid="app-page-header-content-row">
        <div data-thread-header-workflow-actions></div>
        <button aria-label="Snooze until tomorrow"></button>
      </div></header>`;
    const source = document.querySelector("button")!;
    const click = vi.fn();
    const menu = vi.fn();
    source.addEventListener("click", click);
    source.addEventListener("contextmenu", menu);
    document.documentElement.setAttribute(COLUMN, "");
    const { container } = render(<Strip />);

    const stand = await within(container).findByRole("button", { name: "Snooze until tomorrow" });
    const touch = { pointerId: 1, isPrimary: true, button: 0, clientX: 5, clientY: 5 };
    expect(fireEvent.pointerDown(stand, touch)).toBe(false);
    fireEvent.pointerUp(stand, touch);
    expect(click).toHaveBeenCalledTimes(1);
    expect(menu).not.toHaveBeenCalled();

    vi.useFakeTimers();
    fireEvent.pointerDown(stand, touch);
    act(() => vi.advanceTimersByTime(400));
    fireEvent.pointerUp(stand, touch);
    expect(menu).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
