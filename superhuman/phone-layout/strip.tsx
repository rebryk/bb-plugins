import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { tap } from "../haptics/drawers";
import { usePress } from "../lib/press";
import { useColumn } from "./new-thread";
import { AttachButton, useComposeMark, VoiceButton } from "./voice";

/**
 * What the strip shows for one surface: a stand-in for each of the
 * surface's own buttons. A stand-in shows its button's icon and state, and
 * taps the button, which app.css hides where it was.
 */
type Stand = { selector: string; label: string; html: string; pressed: boolean; disabled: boolean };
type Layer = { top?: Stand; capsule: Stand[]; cancel?: Stand; send?: Stand; bottom?: Stand; voice?: boolean };
// The page underneath, a thread or the home page, and what can slide over it.
type Layers = { base: Layer | null; list: Layer | null; panel: Layer | null };
type Model = Layers & { key: string };

const LIST = '[role="dialog"][data-side="left"]';
const CHROME = '[data-testid="thread-secondary-panel-top-chrome"]';
const HEADER = 'header > [data-testid="app-page-header-content-row"]';
// A thread's header buttons that have no place in the strip.
const LEFT_OUT = /^(Close pane|Scroll to top|Open folder in|Choose another app|New thread)/;
// The page's message box: a thread's own, not a sent or queued message's
// editor, which BB renders as another, secondary one; or the home page's.
const THREAD_BOX = '[data-thread-window] [data-app-composer-role="primary"] > [data-follow-up-composer-anchor] form[data-promptbox]';
const HOME_BOX = '[data-testid="root-compose-compact-home"] form[data-promptbox]';
// BB's Send in the box while it holds something to send, not while it
// records, nor its Stop run or the microphone BB puts there when it's empty.
const send = (box: string) =>
  `${box}:not([data-promptbox-voice-active]) button[data-promptbox-submit-action]:enabled:not([aria-label="Stop run"], [aria-label="Start voice input"])`;
// While the box records, its Cancel stands in for Attach files.
const cancel = (box: string) =>
  `${box}[data-promptbox-voice-active] button:is([aria-label="Cancel recording"], [aria-label="Cancel transcription"])`;
// The counts of running servers and shared ports, which a phone leaves out.
const RUNNING = '[role="group"][aria-label="Running and shared"]';

const css = (value: string) => value.replace(/["\\]/g, "\\$&");
const labelled = (scope: string, label: string) => `${scope} button[aria-label="${css(label)}"]`;
const present = (list: (Stand | null)[]) => list.filter((item): item is Stand => item !== null);

/** A stand-in for the button the selector finds now, or null without it. */
function stand(selector: string): Stand | null {
  const source = document.querySelector<HTMLElement>(selector);
  if (!source) return null;
  // A badge beside the button, as on the navigation rail, comes along.
  const box = source.parentElement?.matches("span.flex") ? source.parentElement : null;
  const badges = box ? [...box.children].filter((el) => el !== source).map((el) => el.outerHTML).join("") : "";
  return {
    selector,
    label: source.getAttribute("aria-label") ?? source.title ?? "",
    html: source.innerHTML + badges,
    pressed: source.getAttribute("aria-pressed") === "true" || source.getAttribute("aria-current") === "page",
    disabled: source.matches(":disabled") || source.getAttribute("aria-disabled") === "true",
  };
}

function readBase(): Layer | null {
  const trigger = stand('button[data-sidebar="trigger"]') ?? undefined;
  // Where BB splits the screen, the focused thread's header.
  const pane = document.querySelector<HTMLElement>('[data-split-pane-id][data-focused="true"]')?.dataset.splitPaneId;
  const scope = pane ? `[data-split-pane-id="${css(pane)}"] ` : "";
  const header = scope + HEADER;
  if (document.querySelector(`${header} [data-thread-header-workflow-actions]`)) {
    // The header's buttons in their order, the thread's menu last, as a More
    // menu ends a toolbar.
    const labels = [...document.querySelectorAll<HTMLElement>(`${header} button[aria-label]`)]
      .filter((button) => button.getClientRects().length > 0 && !button.closest(RUNNING))
      .map((button) => button.getAttribute("aria-label")!)
      .filter((label, i, all) => !LEFT_OUT.test(label) && all.indexOf(label) === i)
      .sort((a, b) => Number(a === "Thread actions") - Number(b === "Thread actions"));
    // While the agent works, its Stop run, from the message box, which hides.
    const box = scope + THREAD_BOX;
    const stop = stand(`${box} button[aria-label="Stop run"]`);
    // Upside down, so the thread's menu tops the capsule and Stop run sits by the microphone.
    const capsule = present([stop, ...labels.map((label) => stand(labelled(header, label)))]).reverse();
    return {
      top: trigger,
      capsule,
      cancel: stand(cancel(box)) ?? undefined,
      send: stand(send(box)) ?? undefined,
      voice: true,
    };
  }
  if (document.querySelector('[data-testid="root-compose-compact-home"]'))
    return {
      top: trigger,
      capsule: present([stand('[data-pane-content] > div.fixed > button[aria-label*="right panel"]')]),
      cancel: stand(cancel(HOME_BOX)) ?? undefined,
      send: stand(send(HOME_BOX)) ?? undefined,
      voice: true,
    };
  // Any other page still opens the thread list from the strip.
  return trigger ? { top: trigger, capsule: [] } : null;
}

function readList(): Layer | null {
  if (!document.querySelector(LIST)) return null;
  // The rail stacks up from Home, as Mobile Layout turns it on a phone.
  const rail = [...document.querySelectorAll(`${LIST} [data-testid="app-nav-rail"] button[aria-label]`)]
    .map((button) => labelled(`${LIST} [data-testid="app-nav-rail"]`, button.getAttribute("aria-label")!))
    .reverse();
  return {
    top: stand(`${LIST} button[aria-label^="Settings"]`) ?? undefined,
    capsule: present(rail.map(stand)),
    bottom: stand(`${LIST} [data-testid="app-sidebar-top-reserve-row"] button[aria-label^="New thread"]`) ?? undefined,
  };
}

function readPanel(): Layer | null {
  if (!document.querySelector(`[data-testid="secondary-panel-shelf"] ${CHROME}`)) return null;
  return {
    top: stand(`${CHROME} button[aria-label^="Hide right panel"]`) ?? undefined,
    // The tabs stay BB's row, which app.css makes a bar at the panel's foot.
    capsule: [],
    bottom: stand(`${CHROME} button[aria-label^="Open new tab"]`) ?? undefined,
  };
}

function read(): Model {
  const layers = { base: readBase(), list: readList(), panel: readPanel() };
  const flat = (layer: Layer | null) =>
    layer &&
    [layer.voice, ...[layer.top, ...layer.capsule, layer.cancel, layer.send, layer.bottom].map((s) => s && [s.selector, s.pressed, s.disabled, s.html])];
  return { ...layers, key: JSON.stringify([location.pathname, ...Object.values(layers).map(flat)]) };
}

/** Taps the button a stand-in stands for; on a phone BB opens a menu as a sheet. */
function press(item: Stand) {
  const source = document.querySelector<HTMLElement>(item.selector);
  if (!source) return;
  tap(window);
  source.click();
}

/** Holds the button a stand-in stands for, as a right click on it does, such as Snooze's times. */
function hold(item: Stand) {
  document
    .querySelector(item.selector)
    ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
}

function Button({ item }: { item: Stand }) {
  // The message box keeps the keyboard while Send or Attach files is pressed.
  const handlers = usePress(
    () => press(item),
    () => hold(item),
  );
  return (
    <button
      type="button"
      aria-label={item.label}
      title={item.label}
      aria-pressed={item.pressed || undefined}
      disabled={item.disabled}
      {...handlers}
      dangerouslySetInnerHTML={{ __html: item.html }}
    />
  );
}

/** Follows the page and rebuilds the strip's model when what it shows changes. */
function useModel(on: boolean) {
  const [model, setModel] = useState<Model | null>(null);
  const key = useRef("");
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = read();
      if (next.key === key.current) return;
      key.current = next.key;
      setModel(next);
    };
    // A streaming reply changes the messages every frame and nothing the
    // strip shows lives there but the message box's Send and Stop run, nor
    // in the strip itself.
    const observer = new MutationObserver((records) => {
      if (frame) return;
      const messages = document.querySelector("[data-thread-window] [data-page-scroll-viewport]");
      const composer = messages?.querySelector('[data-app-composer-role="primary"]');
      const strip = document.querySelector("[data-phone-strip]");
      // The message box counts, for its Send and Stop run, and so does
      // putting a new one in, but not the text typed in it.
      const quiet = ({ target }: MutationRecord) =>
        !!strip?.contains(target) ||
        (!!messages?.contains(target) &&
          !(composer && target.contains(composer)) &&
          (!composer?.contains(target) || !!(target as Element).closest?.('[contenteditable="true"]')));
      if (records.every(quiet)) return;
      frame = requestAnimationFrame(update);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-state",
        "data-focused",
        "data-promptbox-voice-active",
        "aria-pressed",
        "aria-current",
        "aria-disabled",
        "aria-label",
        "disabled",
        "class",
      ],
    });
    update();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      key.current = "";
    };
  }, [on]);
  return on ? model : null;
}

/**
 * Follows the page as it slides, under a finger or on its own, and hands the
 * strip how far the thread list or the right panel has come over it: the
 * page's offset against how far BB slides it for each, the list's width,
 * min(86vw, 360px), or the whole page for the panel. It runs while a touch,
 * a transition or a drawer's change can move the page, and rests once the
 * page has stood still for a moment. A panel whose buttons BB hasn't
 * mounted yet, as while a finger drags it in, leaves the page's in front.
 */
function useSlide(strip: RefObject<HTMLDivElement | null>, on: boolean) {
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    let still = 0;
    let last = "";
    const follow = () => {
      frame = 0;
      const el = strip.current;
      const main = document.querySelector<HTMLElement>('main[data-sidebar="inset"]');
      if (!el || !main) return;
      const offset = main.getBoundingClientRect().left;
      let over = offset > 0.5 ? "list" : offset < -0.5 ? "panel" : "";
      if (over === "panel" && !document.querySelector(`[data-testid="secondary-panel-shelf"] ${CHROME}`)) over = "";
      const width = over === "list" ? Math.min(innerWidth * 0.86, 360) : main.offsetWidth;
      const p = over ? Math.min(1, Math.abs(offset) / width).toFixed(3) : "0";
      const front = Number(p) >= 0.5 ? (over as "list" | "panel") : "base";
      const next = `${over} ${p}`;
      still = next === last ? still + 1 : 0;
      if (next !== last) {
        last = next;
        el.style.setProperty("--phone-layout-p", p);
        el.dataset.over = over;
        el.dataset.front = front === "base" ? "base" : "over";
        // Only the side in front takes taps and focus.
        for (const layer of el.querySelectorAll<HTMLElement>("[data-layer]"))
          layer.inert = layer.dataset.layer !== front;
      }
      if (still < 12) frame = requestAnimationFrame(follow);
    };
    const kick = () => {
      still = 0;
      if (!frame) frame = requestAnimationFrame(follow);
    };
    const events = ["touchstart", "touchmove", "transitionrun", "transitionend"];
    for (const type of events) document.addEventListener(type, kick, { capture: true, passive: true });
    const observer = new MutationObserver(kick);
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-sidebar-shelf", "data-panel-shelf"],
    });
    kick();
    return () => {
      for (const type of events) document.removeEventListener(type, kick, { capture: true });
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [on]);
}

/** One slot of the strip, holding the page's buttons and those of each surface that can slide over it. */
function Slot({ kind, layers }: { kind: "top" | "capsule" | "attach" | "send" | "bottom"; layers: Layers }) {
  const count = (layer: Layer | null) =>
    !layer
      ? 0
      : kind === "capsule"
        ? layer.capsule.length
        : kind === "top"
          ? +!!layer.top
          : kind === "attach"
            ? +!!layer.voice
            : kind === "send"
              ? +!!layer.send
              : +!!(layer.bottom || layer.voice);
  const style = { "--na": count(layers.base), "--nl": count(layers.list), "--np": count(layers.panel) } as CSSProperties;
  return (
    <div data-strip-slot={kind} style={style}>
      {(Object.entries(layers) as [keyof Layers, Layer | null][]).map(([name, layer]) => (
        <div key={name} data-layer={name}>
          {layer &&
            (kind === "top" ? (
              layer.top && <Button item={layer.top} />
            ) : kind === "capsule" ? (
              layer.capsule.map((item) => <Button key={item.label} item={item} />)
            ) : kind === "attach" ? (
              layer.cancel ? <Button item={layer.cancel} /> : layer.voice && <AttachButton />
            ) : kind === "send" ? (
              layer.send && <Button item={layer.send} />
            ) : layer.voice ? (
              <VoiceButton key={location.pathname} />
            ) : (
              layer.bottom && <Button item={layer.bottom} />
            ))}
        </div>
      ))}
    </div>
  );
}

/**
 * One strip at the screen's right edge, on the status bar's center line,
 * that stays put while the thread list or the right panel slides over the
 * page: a navigation circle on top, a capsule of the surface's buttons, and
 * its main action at the bottom, under Attach files on a thread and the home
 * page, Cancel instead while their message box records, and Send while it
 * holds something to send. As the
 * list or the panel comes over, under
 * a finger or on its own, the page's buttons fade into its, and the capsule
 * grows or shrinks to them, as far as the slide has gone.
 */
export function Strip() {
  const on = useColumn();
  const model = useModel(on);
  const ref = useRef<HTMLDivElement>(null);
  useSlide(ref, on && !!model);
  useComposeMark(on);
  if (!model) return null;
  const { base, list, panel } = model;
  return (
    <div ref={ref} data-phone-strip="" data-front="base">
      {(["top", "capsule", "attach", "send", "bottom"] as const).map((kind) => (
        <Slot key={kind} kind={kind} layers={{ base, list, panel }} />
      ))}
    </div>
  );
}
