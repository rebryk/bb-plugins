import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/ui/icon";
import { tap } from "../haptics/drawers";

// app.css shows a thread's message box while its pane has this mark.
const COMPOSE = "data-phone-compose";
const FORM = "[data-app-composer] form[data-promptbox]";
// BB marks its message box while it records or transcribes.
const VOICE_ACTIVE = "data-promptbox-voice-active";
// A press this long switches to typing; a shorter one is a tap.
const HOLD_MS = 400;
// A finger that moves this far is scrolling or swiping, not pressing.
const SLOP_PX = 10;
// How often BB's recording is checked, and how long a start may wait, such as
// for the microphone's permission, before a tap sent meanwhile is dropped.
const POLL_MS = 150;
const START_MS = 15000;
// Where focus may go without leaving typing: BB's menus and pickers.
const POPUPS = '[role="menu"], [role="dialog"], [role="listbox"], [data-radix-popper-content-wrapper]';

type Phase = "idle" | "starting" | "recording" | "sending";
type Press = { id: number; x: number; y: number; timer: number; long: boolean };

/**
 * What the microphone writes to: the thread in view, the focused pane's where
 * BB splits the screen, or the home page's message box for a new thread.
 */
function pane() {
  const thread =
    document.querySelector('[data-split-pane-id][data-focused="true"] [data-thread-window]') ??
    document.querySelector("[data-thread-window]");
  return thread?.parentElement ?? document.querySelector<HTMLElement>('[data-testid="root-compose-compact-home"]');
}

/**
 * The strip's main action on a thread and on the home page: a tap starts a
 * voice message, another tap sends it, as a reply or a new thread, and a
 * long press switches to typing. It drives BB's own microphone in the
 * message box, which app.css keeps hidden, recording bar included, unless
 * typing or a draft needs it: Start voice input, then the recording bar's
 * Send voice input.
 */
export function VoiceButton() {
  const [phase, setPhaseState] = useState<Phase>("idle");
  const current = useRef<Phase>("idle");
  const press = useRef<Press | null>(null);
  // A tap that came before BB's recording started sends it once it has; a
  // long press meanwhile drops it once BB lets it be cancelled.
  const sendOnStart = useRef(false);
  const dropOnStart = useRef(false);
  const startedAt = useRef(0);
  // The message box a recording started in: its sends and cancels stay there.
  const recordingIn = useRef<HTMLFormElement | null>(null);

  const setPhase = (next: Phase) => {
    current.current = next;
    setPhaseState(next);
  };
  const form = () =>
    (recordingIn.current?.isConnected ? recordingIn.current : null) ??
    pane()?.querySelector<HTMLFormElement>(FORM) ??
    null;
  const control = (label: string) =>
    form()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;

  useEffect(() => {
    // Typing ends when the caret leaves an empty box for anything but BB's
    // menus and pickers, such as the messages.
    const left = () =>
      window.setTimeout(() => {
        const owner = pane();
        const box = form();
        const to = document.activeElement;
        if (!owner?.hasAttribute(COMPOSE) || !box) return;
        if (box.contains(to) || to?.closest(POPUPS)) return;
        if (box.querySelector(".ProseMirror > :not(p.is-editor-empty), [data-promptbox-attachments]")) return;
        owner.removeAttribute(COMPOSE);
      });
    // The microphone follows BB's recording, which can start late, as after
    // the microphone's permission, and end anywhere: sent, failed, cancelled.
    const follow = window.setInterval(() => {
      const active = form()?.hasAttribute(VOICE_ACTIVE) ?? false;
      const send = control("Send voice input");
      const phase = current.current;
      if (active && dropOnStart.current) {
        const cancel = control("Cancel recording");
        if (!cancel) return;
        dropOnStart.current = false;
        cancel.click();
        focusBox();
        return;
      }
      if (active) {
        if (phase === "recording" || phase === "sending" || !send || send.disabled) {
          if (phase === "idle") setPhase("recording");
          return;
        }
        if (sendOnStart.current) {
          sendOnStart.current = false;
          send.click();
          setPhase("sending");
        } else setPhase("recording");
      } else if (phase === "recording" || phase === "sending") {
        recordingIn.current = null;
        setPhase("idle");
      } else if (phase === "starting" && Date.now() - startedAt.current > START_MS) {
        sendOnStart.current = false;
        recordingIn.current = null;
        setPhase("idle");
      } else if (dropOnStart.current && Date.now() - startedAt.current > START_MS) {
        dropOnStart.current = false;
      }
    }, POLL_MS);
    document.addEventListener("focusout", left);
    return () => {
      document.removeEventListener("focusout", left);
      window.clearInterval(follow);
      for (const owner of document.querySelectorAll(`[${COMPOSE}]`)) owner.removeAttribute(COMPOSE);
    };
  }, []);

  /**
   * Puts the caret in the box. BB keeps the box shut while it records, so
   * after a recording the caret goes in as soon as BB opens it again.
   */
  function focusBox(frames = 30) {
    const editor = form()?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (editor) editor.focus();
    else if (frames > 0) requestAnimationFrame(() => focusBox(frames - 1));
  }

  /** Shows the box with the caret in it, within the touch, so iOS opens the keyboard. */
  const type = () => {
    const phase = current.current;
    if (phase === "starting") dropOnStart.current = true;
    else if (phase !== "idle") control("Cancel recording")?.click();
    sendOnStart.current = false;
    setPhase("idle");
    pane()?.setAttribute(COMPOSE, "");
    focusBox();
  };

  const tapped = () => {
    tap(window);
    const phase = current.current;
    if (phase === "idle") {
      const mic = control("Start voice input");
      if (!mic) return type();
      // A voice message leaves typing; a draft keeps its box once it is sent.
      pane()?.removeAttribute(COMPOSE);
      dropOnStart.current = false;
      recordingIn.current = form();
      mic.click();
      startedAt.current = Date.now();
      setPhase("starting");
    } else if (phase === "starting") {
      sendOnStart.current = true;
    } else if (phase === "recording") {
      control("Send voice input")?.click();
      setPhase("sending");
    }
  };

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };

  const listening = phase === "starting" || phase === "recording";
  return (
    <button
      type="button"
      aria-label={listening ? "Send voice message" : "Voice message"}
      title="Tap to talk, hold to type"
      aria-busy={phase === "sending" || undefined}
      data-phase={listening ? "recording" : phase}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // A pointer the browser no longer tracks; the press still counts.
        }
        cancelPress();
        const next: Press = { id: event.pointerId, x: event.clientX, y: event.clientY, long: false, timer: 0 };
        next.timer = window.setTimeout(() => {
          next.long = true;
          tap(window);
        }, HOLD_MS);
        press.current = next;
      }}
      onPointerMove={(event) => {
        const held = press.current;
        if (!held || event.pointerId !== held.id) return;
        if (Math.hypot(event.clientX - held.x, event.clientY - held.y) > SLOP_PX) cancelPress();
      }}
      onPointerUp={(event) => {
        const held = press.current;
        if (!held || event.pointerId !== held.id) return;
        cancelPress();
        // Typing opens on release, while the touch still opens the keyboard.
        if (held.long) type();
        else tapped();
      }}
      onPointerCancel={cancelPress}
      onLostPointerCapture={cancelPress}
      // A keyboard or switch control presses buttons with a click alone.
      onClick={(event) => {
        if (event.detail === 0) tapped();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Icon name={listening ? "ArrowUp" : "Mic"} aria-hidden />
    </button>
  );
}
