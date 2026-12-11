/**
 * Where the player's station lives. The player talks to the site its own script was loaded from: on the station's
 * player page that is the page's origin, on another website (an embed) it is still the station. A `station`
 * attribute on the element overrides it.
 */
export function stationOrigin(scriptUrl: string, override: string | null): string {
  for (const candidate of [override, scriptUrl]) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    } catch {
      // Not a URL: try the next one.
    }
  }
  return "";
}

/** A station-relative path ("/master.m3u8", "/public/station/logo") as an address on the station. */
export function onStation(origin: string, path: string): string {
  return /^https?:\/\//i.test(path) ? path : `${origin}${path}`;
}

export async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${url} failed with status ${res.status}`);
  return res.json();
}

/**
 * A link as an href the player may put on a page: http(s) and mailto only (a bare e-mail address becomes mailto).
 * Station links are typed by the station's staff, and the player runs on other people's websites, so nothing else
 * (javascript:, data:) is ever written into an `href`. Null = not shown.
 */
/** "name@host.tld": one @, no whitespace, slash or colon, and a dot inside the host part. Written without a regexp. */
function isBareEmail(value: string): boolean {
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  for (const c of value) if (c === "/" || c === ":" || c.trim() === "") return false;
  const dot = value.indexOf(".", at + 2);
  return dot !== -1 && dot < value.length - 1;
}

export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (isBareEmail(value)) return `mailto:${value}`;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" ? url.href : null;
  } catch {
    return null;
  }
}
