// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startKeyboardSwipe } from "./keyboard";
import { startPhoneLayout } from "./layout";
import { startPanelSlide } from "./slide";

// jsdom has no matchMedia; a test flips `matches` to leave the phone.
const phone = Object.assign(new EventTarget(), { matches: true });

beforeEach(() => {
  phone.matches = true;
  window.matchMedia = vi.fn(() => phone) as unknown as typeof window.matchMedia;
  document.body.innerHTML = `
    <main data-sidebar="inset"><textarea aria-label="Message"></textarea></main>
    <div data-testid="secondary-panel-shelf">
      <section data-app-terminal>
        <textarea class="xterm-helper-textarea"></textarea>
      </section>
    </div>`;
});

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

const page = () => document.querySelector<HTMLElement>("main")!;
const panel = () =>
  document.querySelector<HTMLElement>(
    '[data-testid="secondary-panel-shelf"]',
  )!;
const settle = () => new Promise((resolve) => setTimeout(resolve));
const terminal = () =>
  document.querySelector<HTMLElement>(".xterm-helper-textarea")!;
const message = () =>
  document.querySelector<HTMLElement>('[aria-label="Message"]')!;

/** A finger that lands on the element and slides by x and y. */
function swipe(element: Element, x: number, y: number) {
  const moves = [
    ["touchstart", 0, 0],
    ["touchmove", x, y],
  ] as const;
  for (const [type, dx, dy] of moves) {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, "touches", {
      value: [{ identifier: 1, clientX: 100 + dx, clientY: 100 + dy }],
    });
    element.dispatchEvent(event);
  }
}

it("marks the page for app.css while it is a phone's, until it stops", () => {
  const stop = startPhoneLayout(document);
  expect(document.documentElement.dataset.phoneLayout).toBe("");
  // A screen that turns or a window that widens leaves the phone layout.
  phone.matches = false;
  phone.dispatchEvent(new Event("change"));
  expect(document.documentElement.dataset.phoneLayout).toBeUndefined();
  phone.matches = true;
  phone.dispatchEvent(new Event("change"));
  expect(document.documentElement.dataset.phoneLayout).toBe("");
  stop();
  expect(document.documentElement.dataset.phoneLayout).toBeUndefined();
});

it("slides the right panel out with the page on a phone only", async () => {
  const stop = startPanelSlide(document);
  document.dispatchEvent(new Event("touchstart"));

  page().style.transition = "translate 200ms";
  page().style.translate = "-120px";
  await settle();
  expect(panel().style.translate).toBe("calc(100% - 120px)");
  expect(panel().style.transition).toBe("translate 200ms");

  phone.matches = false;
  page().style.translate = "-60px";
  await settle();
  expect(panel().style.translate).toBe("");

  stop();
});

it("hides the keyboard when a finger swipes down the terminal", () => {
  const stop = startKeyboardSwipe(document);
  terminal().focus();
  swipe(terminal(), 0, 30);
  expect(document.activeElement).toBe(terminal());
  swipe(terminal(), 10, 60);
  expect(document.activeElement).toBe(document.body);

  stop();
  terminal().focus();
  swipe(terminal(), 0, 60);
  expect(document.activeElement).toBe(terminal());
});

it("leaves the keyboard to other swipes, other fields and wider screens", () => {
  const stop = startKeyboardSwipe(document);
  terminal().focus();
  swipe(terminal(), 80, 60);
  swipe(terminal(), 0, -60);
  expect(document.activeElement).toBe(terminal());

  message().focus();
  swipe(terminal(), 0, 60);
  expect(document.activeElement).toBe(message());

  terminal().focus();
  phone.matches = false;
  swipe(terminal(), 0, 60);
  expect(document.activeElement).toBe(terminal());

  stop();
});

/**
 * BB's route change: the sidebar closes, and Settings puts its list of
 * sections in it.
 */
function go(path: string) {
  history.pushState(null, "", path);
  document
    .querySelector("[data-sidebar=panel]")!
    .setAttribute("data-state", "closed");
  const list = document.querySelector('[data-testid="settings-sidebar-body"]');
  if (path.startsWith("/settings") && !list)
    document
      .querySelector("[data-sidebar=panel]")!
      .insertAdjacentHTML(
        "beforeend",
        '<div data-testid="settings-sidebar-body"></div>',
      );
  if (!path.startsWith("/settings")) list?.remove();
}

it("marks the page while a field has the keyboard open, as on Android", async () => {
  const view = Object.assign(new EventTarget(), { height: 800, width: 400, scale: 1 });
  vi.stubGlobal("visualViewport", view);
  window.matchMedia = vi.fn((query: string) =>
    query.includes("orientation") ? Object.assign(new EventTarget(), { matches: false }) : phone,
  ) as unknown as typeof window.matchMedia;
  const open = () => document.documentElement.hasAttribute("data-phone-keyboard");
  const stop = startPhoneLayout(document);
  try {
    // A field with the focus but no keyboard yet, as with a hardware keyboard.
    message().focus();
    expect(open()).toBe(false);
    view.height = 420;
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(true);
    message().blur();
    await settle();
    expect(open()).toBe(false);
    // Turning the phone with the keyboard open: iOS turns the window's own
    // sides late, and the keyboard counts again once it has, shown, hidden
    // and shown with the focus kept.
    view.height = 800;
    view.dispatchEvent(new Event("resize"));
    message().focus();
    view.height = 420;
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(true);
    Object.assign(view, { height: 250, width: 280 });
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(false);
    Object.defineProperties(window, {
      outerWidth: { configurable: true, value: 283 },
      outerHeight: { configurable: true, value: 560 },
    });
    window.dispatchEvent(new Event("resize"));
    expect(open()).toBe(true);
    for (const [height, shown] of [[560, false], [300, true]] as const) {
      view.height = height;
      view.dispatchEvent(new Event("resize"));
      expect(open()).toBe(shown);
    }
    // Where the window's sides never match the page's, the keyboard counts
    // again once it has closed and opened with the focus kept.
    for (const [height, width, shown] of [[400, 400, false], [800, 400, false], [420, 400, true]] as const) {
      Object.assign(view, { height, width });
      view.dispatchEvent(new Event("resize"));
      expect(open()).toBe(shown);
    }
    // Where the keyboard leaves the page whole, as on iOS, the page's own
    // height counts at once.
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 600 });
    Object.assign(view, { height: 300, width: 300 });
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(true);
    delete (document.documentElement as { clientHeight?: number }).clientHeight;
    message().blur();
    await settle();
    // A file picker takes no keyboard, even when the page shrinks under its sheet.
    const picker = document.body.appendChild(Object.assign(document.createElement("input"), { type: "file" }));
    picker.focus();
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(false);
    picker.remove();
    // A short viewport without a field, as with the browser's own panels.
    view.dispatchEvent(new Event("resize"));
    expect(open()).toBe(false);
  } finally {
    stop();
    vi.unstubAllGlobals();
    delete (window as { outerWidth?: number }).outerWidth;
    delete (window as { outerHeight?: number }).outerHeight;
  }
  expect(open()).toBe(false);
});

it("fits an open foldable on its side and gives the page its viewport back", () => {
  const viewport = "width=device-width, initial-scale=1.0, viewport-fit=cover";
  document.head.innerHTML = `<meta name="viewport" content="${viewport}">`;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!;
  vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { width: 951, height: 669, scale: 1 }));
  Object.defineProperties(window, {
    outerWidth: { configurable: true, value: 951 },
    outerHeight: { configurable: true, value: 669 },
  });
  const stop = startPhoneLayout(document);
  try {
    expect(meta.content).toBe("width=767, initial-scale=1.2399, viewport-fit=cover");
  } finally {
    stop();
    vi.unstubAllGlobals();
    delete (window as { outerWidth?: number }).outerWidth;
    delete (window as { outerHeight?: number }).outerHeight;
  }
  expect(meta.content).toBe(viewport);
  document.head.replaceChildren();
});
