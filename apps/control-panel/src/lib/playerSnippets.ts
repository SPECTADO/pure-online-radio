/**
 * The snippets Settings -> Web Player hands out (v0.9.0): the code that embeds the player in another website, and a
 * link that opens it in a popup window. Both are plain HTML a site owner pastes as is.
 */

export type EmbedLayout = "bar" | "window";
export type PopupShape = "tall" | "wide";

/** Default sizes of the popup. The player page is responsive, so these are only where the window starts. */
export const POPUP_SIZES: Record<PopupShape, { width: number; height: number }> = {
  tall: { width: 400, height: 760 },
  wide: { width: 880, height: 440 },
};

/** The name the popup window gets, so a second click reuses the open player instead of starting a second stream. */
export const POPUP_WINDOW_NAME = "spectado-player";

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** `origin` without trailing slashes ("https://radio.example.com"). */
function base(origin: string): string {
  let end = origin.length;
  while (end > 0 && origin[end - 1] === "/") end--;
  return origin.slice(0, end);
}

/**
 * The embed code: one script (the whole player, cached by the browser) and the player's tag. The tag may be placed
 * anywhere on the page and more than once; the script only needs to be there once.
 */
export function embedSnippet(origin: string, layout: EmbedLayout): string {
  const tag = layout === "window" ? '<spectado-player layout="window"></spectado-player>' : "<spectado-player></spectado-player>";
  return `<script type="module" src="${escapeHtml(base(origin))}/embed/player.js"></script>\n${tag}`;
}

/**
 * The popup link: one self-contained `<a>`. With JavaScript it opens the player page in a small window of the chosen
 * size; without it (or when popups are blocked) it is an ordinary link to the same page in a new tab.
 */
export function popupSnippet(origin: string, shape: PopupShape, text: string): string {
  const { width, height } = POPUP_SIZES[shape];
  const label = text.trim() || "Listen live";
  const onclick = `window.open(this.href,'${POPUP_WINDOW_NAME}','popup,width=${width},height=${height}');return false`;
  return `<a href="${escapeHtml(base(origin))}/" target="${POPUP_WINDOW_NAME}" onclick="${onclick}">${escapeHtml(label)}</a>`;
}
