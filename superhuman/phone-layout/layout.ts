export const PHONE = "(width < 48rem) and (pointer: coarse)";
// The page's mark for a touch screen near square, such as a foldable's in every
// pose or a tablet's: app.css gives each surface's buttons a column at the
// right there. The screen's own sides decide, which the keyboard and turning
// the phone don't change; an ordinary phone's are about 0.46.
export const COLUMN = "data-phone-column";
const NEAR_SQUARE = 0.6;
// An open foldable on its side is wider than BB's phone layout, which ends at
// 48rem. Up to this wide, a near-square screen keeps the phone layout: the
// page lays out 767px wide and the screen scales it up, a little larger.
const PHONE_WIDTH = 767;
const FIT_UP_TO = 1024;
// What takes the keyboard: BB's message box, a terminal, a search field.
const TYPING =
  'input, textarea, [contenteditable]:not([contenteditable="false"])';
// The keyboard leaves the page well under this share of its full height.
const KEYBOARD = 0.75;

/**
 * Marks the page for app.css and slide.css while it is a phone's, and while
 * its screen is near square, until the returned function runs. The styles
 * read only these marks, so the layout follows the screen as it turns or a
 * window resizes.
 */
export function startPhoneLayout(doc: Document): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  const root = doc.documentElement;
  const phone = win.matchMedia(PHONE);
  const touch = win.matchMedia("(pointer: coarse)");
  const landscape = win.matchMedia("(orientation: landscape)");
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const sync = () => {
    const { width, height } = win.screen;
    const [short, long] = [Math.min(width, height), Math.max(width, height)];
    const square = touch.matches && short / long >= NEAR_SQUARE;
    // The device's own turn, which a keyboard can't fake as a viewport's can.
    const turned = win.screen.orientation?.type.startsWith("landscape") ?? landscape.matches;
    const across = turned ? long : short;
    const fit = square && across >= 768 && across <= FIT_UP_TO;
    const scale = fit ? (across / PHONE_WIDTH).toFixed(4) : "1.0";
    if (meta) {
      // Only these change, so the zoom lock's other limits stay.
      let content = meta.content.replace(/(^|,\s*)width=[^,]+/, `$1width=${fit ? PHONE_WIDTH : "device-width"}`);
      content = content.replace(/initial-scale=[^,]+/, `initial-scale=${scale}`);
      content = content.replace(/maximum-scale=[^,]+/, `maximum-scale=${scale}`);
      if (content !== meta.content) meta.content = content;
    }
    // app.css keeps the strip at the status bar's size, whatever the page's scale.
    root.style.setProperty("--phone-layout-zoom", scale);
    root.toggleAttribute("data-phone-layout", phone.matches);
    root.toggleAttribute(COLUMN, square);
  };
  phone.addEventListener("change", sync);
  touch.addEventListener("change", sync);
  landscape.addEventListener("change", sync);
  // Unfolding a foldable moves the page to another screen.
  win.addEventListener("resize", sync);
  sync();
  const stopKeyboard = startKeyboardMark(doc, win);
  return () => {
    phone.removeEventListener("change", sync);
    touch.removeEventListener("change", sync);
    landscape.removeEventListener("change", sync);
    win.removeEventListener("resize", sync);
    root.style.removeProperty("--phone-layout-zoom");
    if (meta)
      meta.content = meta.content
        .replace(/(^|,\s*)width=[^,]+/, "$1width=device-width")
        .replace(/initial-scale=[^,]+/, "initial-scale=1.0");
    stopKeyboard();
    root.removeAttribute("data-phone-layout");
    root.removeAttribute(COLUMN);
  };
}

/**
 * Marks the page while the on-screen keyboard is open, so the bars can give
 * the page their room. BB tells only of an iPhone's, by setting
 * --bb-safe-area-bottom on <body>; elsewhere, as on Android, the keyboard
 * shows as a visual viewport much shorter than it has been in this
 * orientation, while a field has the focus. The page's own height, not the
 * screen's, also suits a window that shares the screen.
 */
function startKeyboardMark(doc: Document, win: Window): () => void {
  const view = win.visualViewport;
  if (!view) return () => {};
  const root = doc.documentElement;
  const landscape = win.matchMedia("(orientation: landscape)");
  let turned = landscape.matches;
  let tallest = 0;
  const sync = () => {
    if (landscape.matches !== turned) {
      turned = landscape.matches;
      tallest = 0;
    }
    tallest = Math.max(tallest, view.height);
    const typing = !!doc.activeElement?.matches(TYPING);
    const open = typing && view.height < tallest * KEYBOARD;
    if (root.hasAttribute("data-phone-keyboard") !== open) {
      root.toggleAttribute("data-phone-keyboard", open);
    }
  };
  view.addEventListener("resize", sync);
  doc.addEventListener("focusin", sync);
  doc.addEventListener("focusout", sync);
  sync();
  return () => {
    view.removeEventListener("resize", sync);
    doc.removeEventListener("focusin", sync);
    doc.removeEventListener("focusout", sync);
    root.removeAttribute("data-phone-keyboard");
  };
}
