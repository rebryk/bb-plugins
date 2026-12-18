import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/ui/icon";
import { tap } from "../haptics/drawers";

// app.css shows the message boxes while the page has this mark on <html>.
const COMPOSE = "data-phone-compose";
// Where the mark is kept between visits, for this browser only.
const STORED = "superhuman:phone-compose";
// The page's message box: a thread's own, not a sent or queued message's
// editor, which BB renders as another, secondary one; or the home page's.
const FORM =
  ':is([data-app-composer-role="primary"] > [data-follow-up-composer-anchor], [data-testid="root-compose-compact-home"]) form[data-promptbox]';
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

// Whether the box shows, kept until a long press switches it.
let typingMode = (() => {
  try {
    return localStorage.getItem(STORED) === "1";
  } catch {
    return false;
  }
})();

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

/** Keeps the mark on <html> as the last long press left it, while the strip shows. */
export function useComposeMark(on: boolean) {
  useEffect(() => {
    if (!on) return;
    document.documentElement.toggleAttribute(COMPOSE, typingMode);
    return () => document.documentElement.removeAttribute(COMPOSE);
  }, [on]);
}

/** Opens BB's file picker for the message box in view. */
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

/**
 * The strip's main action on a thread and on the home page: a tap starts a
 * voice message and another tap sends it, as a reply or a new thread, with
 * whatever the message box holds. A long press shows the box, or hides it,
 * until the next long press; the strip's Send sends what it holds without a
 * voice message. It drives BB's own microphone in the box, which app.css hides:
 * Start voice input, then the recording bar's Send voice input.
 */
export function VoiceButton() {
  const [phase, setPhaseState] = useState<Phase>("idle");
  const [typing, setTypingState] = useState(typingMode);
  const current = useRef<Phase>("idle");
  const press = useRef<Press | null>(null);
  // A tap that came before BB's recording started sends it once it has.
  const sendOnStart = useRef(false);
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
    const follow = window.setInterval(() => {
      // A field that closes, as when Other… is deselected, takes its recording along.
      if (recordingIn.current && !recordingIn.current.isConnected) {
        recordingIn.current = null;
        sendOnStart.current = false;
        setPhase("idle");
        return;
      }
      // The box marks its recording; a field has Cancel only while it records.
      const at = form();
      const active = at?.matches("form") ? at.hasAttribute(VOICE_ACTIVE) : !!at?.querySelector(CANCEL);
      const send = control(SEND);
      const phase = current.current;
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
      }
    }, POLL_MS);
    return () => {
      // A recording the strip started ends with it, as when the layout turns off.
      if (current.current === "starting" || current.current === "recording") control(CANCEL)?.click();
      window.clearInterval(follow);
      window.clearTimeout(press.current?.timer);
      cancelAnimationFrame(focusFrame.current);
    };
  }, []);


  /** Puts the caret in the box, as soon as BB shows it. */
  function focusBox(frames = 30) {
    const editor = box()?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (editor) editor.focus();
    else if (frames > 0) focusFrame.current = requestAnimationFrame(() => focusBox(frames - 1));
  }

  const setTyping = (on: boolean) => {
    typingMode = on;
    setTypingState(on);
    // The mark goes on now, within the touch, so the caret can go in.
    document.documentElement.toggleAttribute(COMPOSE, on);
    try {
      localStorage.setItem(STORED, on ? "1" : "0");
    } catch {
      // A private window keeps the mode for this visit only.
    }
  };

  /**
   * Shows the box for typing, with the caret in it within the touch, so iOS
   * opens the keyboard, or hides it again. A recording goes on either way.
   */
  const switchMode = () => {
    if (typingMode) {
      if (box()?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      setTyping(false);
    } else {
      setTyping(true);
      focusBox();
    }
  };

  const tapped = () => {
    tap(window);
    const phase = current.current;
    if (phase === "idle") {
      // None while BB sends, or where it can't record.
      const mic = control(START);
      if (!mic) return;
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
      aria-label={listening ? "Send voice message" : "Voice message"}
      title={typing ? "Tap to talk, hold to hide the box" : "Tap to talk, hold to type"}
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
      <Icon name={listening ? "ArrowUp" : "Mic"} aria-hidden />
    </button>
  );
}
