export const PHONE = "(width < 48rem) and (pointer: coarse)";
// The page's mark for a touch screen near square, such as a foldable's in every
// pose or a tablet's: app.css gives each surface's buttons a column at the
// right there. The window's own sides decide, which neither the keyboard nor
// the page's scale changes; an ordinary phone's are about 0.46.
export const COLUMN = "data-phone-column";
const NEAR_SQUARE = 0.6;
// An open foldable on its side is wider than BB's phone layout, which ends at
// 48rem. Up to this wide, a near-square screen keeps the phone layout: the
// page lays out 767px wide and the screen scales it up, a little larger.
const PHONE_WIDTH = 767;
const FIT_UP_TO = 1024;
// What takes the keyboard: BB's message box, a terminal, a search field, not
// a file picker or a checkbox.
const TYPING =
  'input:not([type="file"], [type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"]), textarea, [contenteditable]:not([contenteditable="false"])';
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
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const view = win.visualViewport;
  const directive = (name: string) => meta?.content.match(new RegExp(`(?:^|,)\\s*${name}=([^,]+)`))?.[1].trim();
  // What the page asked for, which it keeps unless it's fitted.
  const own = { width: directive("width") ?? "device-width", scale: directive("initial-scale") ?? "1.0" };
  const ownLimit = directive("maximum-scale");
  // Only these change, so the zoom lock's other limits stay. It holds the
  // limit to the scale, and so does a fitted page.
  const setViewport = (width: string, scale: string, limit = scale) => {
    if (!meta) return;
    const content = meta.content
      .replace(/(^|,\s*)width=[^,]+/, `$1width=${width}`)
      .replace(/initial-scale=[^,]+/, `initial-scale=${scale}`)
      .replace(/maximum-scale=[^,]+/, `maximum-scale=${limit}`);
    if (content !== meta.content) meta.content = content;
  };
  const unfit = () => setViewport(own.width, own.scale, ownLimit ?? own.scale);
  const sync = () => {
    // The window's sides, not the screen's: an open iPhone Duo reports its
    // outer screen's. iOS updates them late as the phone turns, which leaves
    // their ratio as it is; the width across now is the visible width at the
    // page's scale.
    const [width, height] = win.outerWidth ? [win.outerWidth, win.outerHeight] : [win.screen.width, win.screen.height];
    const square = touch.matches && Math.min(width, height) / Math.max(width, height) >= NEAR_SQUARE;
    const across = Math.round(view ? view.width * view.scale : width);
    const fit = square && across >= 768 && across <= FIT_UP_TO;
    const scale = fit ? (across / PHONE_WIDTH).toFixed(4) : "1";
    if (fit) setViewport(String(PHONE_WIDTH), scale);
    else unfit();
    // app.css keeps the strip at the status bar's size, whatever the page's scale.
    root.style.setProperty("--phone-layout-zoom", scale);
    root.toggleAttribute("data-phone-layout", phone.matches);
    // Only with the phone layout, once the page has its phone width.
    root.toggleAttribute(COLUMN, square && phone.matches);
  };
  phone.addEventListener("change", sync);
  touch.addEventListener("change", sync);
  // Turning the phone, or unfolding a foldable, resizes the window.
  win.addEventListener("resize", sync);
  view?.addEventListener("resize", sync);
  sync();
  const stopKeyboard = startKeyboardMark(doc, win);
  return () => {
    phone.removeEventListener("change", sync);
    touch.removeEventListener("change", sync);
    win.removeEventListener("resize", sync);
    view?.removeEventListener("resize", sync);
    root.style.removeProperty("--phone-layout-zoom");
    unfit();
    stopKeyboard();
    root.removeAttribute("data-phone-layout");
    root.removeAttribute(COLUMN);
  };
}

/**
 * Marks the page while the on-screen keyboard is open, so the bars can give
 * the page their room: the visible height, while a field has the focus, is
 * well under what it was before. BB's own mark on <body> remembers the
 * height a field first had, which folding the phone leaves stale. Heights
 * are in the screen's units, which zooming doesn't change, and turning or
 * folding the phone, which changes the width, starts them over.
 */
function startKeyboardMark(doc: Document, win: Window): () => void {
  const view = win.visualViewport;
  if (!view) return () => {};
  const root = doc.documentElement;
  let full = 0;
  let across = 0;
  const sync = () => {
    const typing = !!doc.activeElement?.matches(TYPING);
    const height = view.height * view.scale;
    const width = Math.round(view.width * view.scale);
    if (width !== across) {
      across = width;
      full = typing ? 0 : height;
    } else full = typing ? Math.max(full, height) : height;
    // Turned or folded with a field in focus, the full height is unknown
    // until the page shows it, as when the keyboard closes. Meanwhile the
    // page's own height stands in where the keyboard leaves it whole, as on
    // iOS, and the window's, once iOS, which turns it late, has turned it.
    if (typing) {
      const zoom = Number(root.style.getPropertyValue("--phone-layout-zoom")) || 1;
      full = Math.max(full, root.clientHeight * zoom);
      if (Math.abs(win.outerWidth - width) <= width * 0.05) full = Math.max(full, win.outerHeight);
    }
    const open = typing && height < full * KEYBOARD;
    if (root.hasAttribute("data-phone-keyboard") !== open) {
      root.toggleAttribute("data-phone-keyboard", open);
    }
    // How much of the page's foot the keyboard covers, where the page doesn't
    // shrink with it, as on iOS: app.css stands the strip above it, as BB
    // moves its own page.
    const covered = open ? Math.max(0, root.clientHeight - view.offsetTop - view.height) : 0;
    root.style.setProperty("--phone-layout-keyboard-inset", `${Math.round(covered)}px`);
  };
  // Read once focus has landed: moving from field to field keeps the keyboard.
  let landing = 0;
  const left = () => {
    window.clearTimeout(landing);
    landing = window.setTimeout(sync);
  };
  view.addEventListener("resize", sync);
  view.addEventListener("scroll", sync);
  win.addEventListener("resize", sync);
  doc.addEventListener("focusin", sync);
  doc.addEventListener("focusout", left);
  sync();
  return () => {
    view.removeEventListener("resize", sync);
    view.removeEventListener("scroll", sync);
    win.removeEventListener("resize", sync);
    doc.removeEventListener("focusin", sync);
    doc.removeEventListener("focusout", left);
    window.clearTimeout(landing);
    root.removeAttribute("data-phone-keyboard");
    root.style.removeProperty("--phone-layout-keyboard-inset");
  };
}
