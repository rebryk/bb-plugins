// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { usePress } from "./press";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup() {
  const onTap = vi.fn();
  const onHold = vi.fn();
  const other = vi.fn();
  function Pressable() {
    return (
      <>
        <button type="button" {...usePress(onTap, onHold)}>
          Press
        </button>
        <button type="button" onClick={other}>
          Other
        </button>
      </>
    );
  }
  render(<Pressable />);
  const button = screen.getByRole("button", { name: "Press" });
  const touch = { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 10 };
  return { onTap, onHold, other, button, touch };
}

describe("usePress", () => {
  it("taps on release and keeps the focus where it is", () => {
    const { onTap, onHold, button, touch } = setup();
    const down = fireEvent.pointerDown(button, touch);
    expect(down).toBe(false);
    expect(onTap).not.toHaveBeenCalled();
    fireEvent.pointerUp(button, touch);
    expect(onTap).toHaveBeenCalledTimes(1);
    expect(onHold).not.toHaveBeenCalled();
  });

  it("drops the click that follows a release, wherever it lands, until the next press", () => {
    const { onTap, other, button, touch } = setup();
    fireEvent.pointerDown(button, touch);
    fireEvent.pointerUp(button, touch);
    const otherButton = screen.getByRole("button", { name: "Other" });
    fireEvent.click(otherButton, { detail: 1 });
    expect(other).not.toHaveBeenCalled();
    fireEvent.pointerDown(otherButton, touch);
    fireEvent.click(otherButton, { detail: 1 });
    expect(other).toHaveBeenCalledTimes(1);
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("holds after 400 ms, on release", () => {
    vi.useFakeTimers();
    const { onTap, onHold, button, touch } = setup();
    fireEvent.pointerDown(button, touch);
    act(() => vi.advanceTimersByTime(399));
    fireEvent.pointerUp(button, touch);
    expect(onTap).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(button, touch);
    act(() => vi.advanceTimersByTime(400));
    // A long touch may also bring a context menu.
    expect(fireEvent.contextMenu(button)).toBe(false);
    expect(onHold).not.toHaveBeenCalled();
    fireEvent.pointerUp(button, touch);
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("keeps a press when another finger ends", () => {
    const { onTap, button, touch } = setup();
    fireEvent.pointerDown(button, touch);
    fireEvent.lostPointerCapture(button, { pointerId: 2 });
    fireEvent.pointerUp(button, touch);
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a finger that moves away", () => {
    const { onTap, onHold, button, touch } = setup();
    fireEvent.pointerDown(button, touch);
    fireEvent.pointerMove(button, { ...touch, clientY: 30 });
    fireEvent.pointerUp(button, { ...touch, clientY: 30 });
    expect(onTap).not.toHaveBeenCalled();
    expect(onHold).not.toHaveBeenCalled();
  });

  it("takes a right click, or a Control click, for a hold and a keyboard's click for a tap", () => {
    const { onTap, onHold, button, touch } = setup();
    expect(fireEvent.contextMenu(button)).toBe(false);
    fireEvent.pointerDown(button, { ...touch, ctrlKey: true });
    fireEvent.contextMenu(button);
    fireEvent.pointerUp(button, { ...touch, ctrlKey: true });
    expect(onHold).toHaveBeenCalledTimes(2);
    fireEvent.click(button, { detail: 0 });
    expect(onTap).toHaveBeenCalledTimes(1);
  });
});
