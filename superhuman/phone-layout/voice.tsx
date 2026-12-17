import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/ui/icon";
import { tap } from "../haptics/drawers";

// app.css shows a page's message box while the page has this mark.
const COMPOSE = "data-phone-compose";
const FORM = "[data-app-composer] form[data-promptbox]";
// BB marks its message box while it records or transcribes.
const VOICE_ACTIVE = "data-promptbox-voice-active";
// An agent's question, whose Other… opens a field for your own answer with
// its own microphone: while the field is open, a voice message goes there.
const QUESTION = "[data-question-form]";
// The controls of BB's microphones: the message box's sends a voice message,
// a field's adds the words to it.
const START = 'button[aria-label="Start voice input"]';
const SEND = 'button[aria-label="Send voice input"], button[aria-label="Stop and add text"]';
const CANCEL = 'button[aria-label="Cancel recording"], button[aria-label="Cancel transcription"]';
// A press this long switches between voice and typing; a shorter one is a tap.
const HOLD_MS = 400;
// A finger that moves this far is scrolling or swiping, not pressing.
const SLOP_PX = 10;
// How often BB's recording is checked, and how long a start may wait, such as
// for the microphone's permission, before a tap sent meanwhile is dropped.
const POLL_MS = 150;
const START_MS = 15000;

type Phase = "idle" | "starting" | "recording" | "sending";
type Press = { id: number; x: number; y: number; timer: number; long: boolean };

// Typing or voice, kept from page to page until a long press switches it.
let typingMode = false;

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

/** Opens BB's file picker for the message box in view, which app.css shows while it holds files. */
export function AttachButton() {
  return (
    <button
      type="button"
      aria-label="Attach files"
      onClick={() => {
        tap(window);
        pane()?.querySelector<HTMLInputElement>(`${FORM} input[type="file"]`)?.click();
      }}
    >
      <Icon name="Paperclip" aria-hidden />
    </button>
  );
}

/** Marks the page in view while typing, and no other. */
function markPane() {
  const owner = typingMode ? pane() : null;
  for (const el of document.querySelectorAll(`[${COMPOSE}]`)) if (el !== owner) el.removeAttribute(COMPOSE);
  if (owner && !owner.hasAttribute(COMPOSE)) owner.setAttribute(COMPOSE, "");
}

/**
 * The strip's main action on a thread and on the home page. A long press
 * switches between voice and typing. In voice, a tap starts a voice message
 * and another tap sends it, as a reply or a new thread; in typing, the
 * message box shows and a tap sends what it holds. It drives BB's own
 * controls in the message box, which app.css hides: Start voice input, the
 * recording bar's Send voice input, and Send.
 */
export function VoiceButton() {
  const [phase, setPhaseState] = useState<Phase>("idle");
  const [typing, setTypingState] = useState(typingMode);
  const current = useRef<Phase>("idle");
  const press = useRef<Press | null>(null);
  // A tap that came before BB's recording started sends it once it has; a
  // switch to typing meanwhile drops it once BB lets it be cancelled.
  const sendOnStart = useRef(false);
  const dropOnStart = useRef(false);
  const startedAt = useRef(0);
  // Where a recording started, a message box or a question: its sends and cancels stay there.
  const recordingIn = useRef<HTMLElement | null>(null);
  const focusFrame = useRef(0);

  const setPhase = (next: Phase) => {
    current.current = next;
    setPhaseState(next);
  };
  // Typing goes to the box in view; a voice message to the question's open
  // field, which holds its own controls beside it, or else the box. A
  // recording's controls stay where it started.
  const box = () => pane()?.querySelector<HTMLFormElement>(FORM) ?? null;
  const target = () => pane()?.querySelector(`${QUESTION} textarea`)?.parentElement ?? box();
  const form = () => recordingIn.current ?? target();
  const control = (selector: string) => form()?.querySelector<HTMLButtonElement>(selector) ?? null;

  useEffect(() => {
    // The microphone follows BB's recording, which can start late, as after
    // the microphone's permission, and end anywhere: sent, failed, cancelled.
    // The mark follows the page in view, which BB may render anew.
    const follow = window.setInterval(() => {
      markPane();
      // A field that closes, as when Other… is deselected, takes its recording along.
      if (recordingIn.current && !recordingIn.current.isConnected) {
        recordingIn.current = null;
        sendOnStart.current = false;
        dropOnStart.current = false;
        setPhase("idle");
        return;
      }
      // The box marks its recording; a field has Cancel only while it records.
      const at = form();
      const active = at?.matches("form") ? at.hasAttribute(VOICE_ACTIVE) : !!at?.querySelector(CANCEL);
      const send = control(SEND);
      const phase = current.current;
      if (active && dropOnStart.current) {
        const cancel = control(CANCEL);
        if (!cancel) return;
        dropOnStart.current = false;
        recordingIn.current = null;
        cancel.click();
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
        recordingIn.current = null;
      }
    }, POLL_MS);
    markPane();
    return () => {
      window.clearInterval(follow);
      window.clearTimeout(press.current?.timer);
      cancelAnimationFrame(focusFrame.current);
      for (const owner of document.querySelectorAll(`[${COMPOSE}]`)) owner.removeAttribute(COMPOSE);
    };
  }, []);

  /**
   * Puts the caret in the box. BB keeps the box shut while it records, so
   * after a recording the caret goes in as soon as BB opens it again.
   */
  function focusBox(frames = 30) {
    const editor = box()?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (editor) editor.focus();
    else if (frames > 0) focusFrame.current = requestAnimationFrame(() => focusBox(frames - 1));
  }

  const setTyping = (on: boolean) => {
    typingMode = on;
    setTypingState(on);
    markPane();
  };

  /** Switches between voice and typing, within the touch, so iOS opens the keyboard. */
  const switchMode = () => {
    if (typingMode) {
      if (box()?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      setTyping(false);
      return;
    }
    const phase = current.current;
    if (phase === "starting") dropOnStart.current = true;
    else if (phase !== "idle") {
      control(CANCEL)?.click();
      recordingIn.current = null;
    }
    sendOnStart.current = false;
    setPhase("idle");
    setTyping(true);
    focusBox();
  };

  /** Sends the box's text; an empty box, or a run BB would stop instead, gets the caret. */
  const sendText = () => {
    const submit = box()?.querySelector<HTMLButtonElement>("button[data-promptbox-submit-action]");
    if (!submit || submit.disabled || submit.getAttribute("aria-label") === "Stop run") return focusBox();
    submit.click();
  };

  const tapped = () => {
    tap(window);
    if (typingMode) return sendText();
    const phase = current.current;
    if (phase === "idle") {
      const mic = control(START);
      if (!mic) return switchMode();
      dropOnStart.current = false;
      recordingIn.current = form();
      mic.click();
      startedAt.current = Date.now();
      setPhase("starting");
    } else if (phase === "starting") {
      sendOnStart.current = true;
    } else if (phase === "recording") {
      const send = control(SEND);
      if (!send || send.disabled) return;
      send.click();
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
      aria-label={typing ? "Send message" : listening ? "Send voice message" : "Voice message"}
      title={typing ? "Tap to send, hold for voice" : "Tap to talk, hold to type"}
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
        // The switch happens on release, while the touch still opens the keyboard.
        if (held.long) switchMode();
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
      <Icon name={typing || listening ? "ArrowUp" : "Mic"} aria-hidden />
    </button>
  );
}
