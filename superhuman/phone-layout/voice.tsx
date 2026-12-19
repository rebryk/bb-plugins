import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/ui/icon";
import { tap } from "../haptics/drawers";
import { usePress } from "../lib/press";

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
// How often BB's recording is checked, and how long a start may wait, such as
// for the microphone's permission, before a tap sent meanwhile is dropped.
const POLL_MS = 150;
const START_MS = 15000;

type Phase = "idle" | "starting" | "recording" | "sending";

// Where a recording started, a message box or a question: its sends and
// cancels stay there. With a tap that came before BB's recording started,
// which sends it once it has, it outlives a strip that comes back, as after
// the phone turns.
const recordingIn: { current: HTMLElement | null } = { current: null };
const sendOnStart = { current: false };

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
  const attach = () => {
    tap(window);
    pane()?.querySelector<HTMLInputElement>(`${FORM} input[type="file"]`)?.click();
  };
  // The message box keeps the keyboard while this is pressed.
  const press = usePress(attach);
  return (
    <button type="button" aria-label="Attach files" {...press}>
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
  const startedAt = useRef(0);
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
    // A recording goes on when the strip goes, as for a moment while the phone
    // turns: the strip that comes back picks it up, and BB's box shows its own
    // controls where the strip doesn't.
    return () => {
      window.clearInterval(follow);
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
      // A start that failed while the strip was away leaves nothing behind.
      recordingIn.current = null;
      sendOnStart.current = false;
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

  // The switch happens on release, while the touch still opens the keyboard.
  const press = usePress(tapped, switchMode);

  const listening = phase === "starting" || phase === "recording";
  return (
    <button
      type="button"
      aria-label={listening ? "Send voice message" : "Voice message"}
      title={typing ? "Tap to talk, hold to hide the box" : "Tap to talk, hold to type"}
      aria-busy={phase === "sending" || undefined}
      data-phase={listening ? "recording" : phase}
      {...press}
    >
      <Icon name={listening ? "ArrowUp" : "Mic"} aria-hidden />
    </button>
  );
}
