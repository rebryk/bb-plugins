import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { tap } from "../haptics/drawers";

// A press this long is a hold, as iOS takes one for a context menu; a shorter
// one is a tap.
const HOLD_MS = 400;
// A finger that moves this far is scrolling or swiping, not pressing.
const SLOP_PX = 10;

type Press = { id: number; x: number; y: number; timer: number; long: boolean };

/**
 * Drops the click that may follow a press handled on release, wherever it
 * lands, such as on a sheet the press opened, as BB's Send does.
 */
function dropClick(doc: Document) {
  const lifetime = new AbortController();
  const options = { capture: true, signal: lifetime.signal };
  const stop = () => {
    window.clearTimeout(timer);
    lifetime.abort();
  };
  const timer = window.setTimeout(stop, 1000);
  doc.addEventListener(
    "click",
    (event) => {
      if (event.detail === 0) return;
      stop();
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    options,
  );
  doc.addEventListener("pointerdown", stop, options);
  doc.addEventListener("keydown", stop, options);
}

/**
 * A button's handlers that tell a tap from a hold, both on release; a hold
 * taps the phone when it becomes one. Like BB's Send, the button leaves the
 * focus where it is, so a message box keeps the keyboard, and acts on the
 * release, as iOS sends no click after such a press. A right click, a Control
 * click included, is a hold, and a keyboard's or a switch control's click a
 * tap. Without `onHold`, a press of any length is a tap.
 */
export function usePress(onTap: () => void, onHold?: () => void) {
  const press = useRef<Press | null>(null);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancel, []);
  // Another finger's end leaves this press alone.
  const end = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerId === press.current?.id) cancel();
  };

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the browser no longer tracks; the press still counts.
      }
      cancel();
      const next: Press = { id: event.pointerId, x: event.clientX, y: event.clientY, long: false, timer: 0 };
      if (onHold)
        next.timer = window.setTimeout(() => {
          next.long = true;
          tap(window);
        }, HOLD_MS);
      press.current = next;
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const held = press.current;
      if (!held || event.pointerId !== held.id) return;
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) > SLOP_PX) cancel();
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const held = press.current;
      if (!held || event.pointerId !== held.id) return;
      cancel();
      dropClick(event.currentTarget.ownerDocument);
      if (held.long) onHold?.();
      else onTap();
    },
    onPointerCancel: end,
    onLostPointerCapture: end,
    onClick(event: MouseEvent<HTMLElement>) {
      if (event.detail === 0) onTap();
    },
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      // A touch that is still down ends as a hold on release.
      if (!press.current) onHold?.();
    },
  };
}
