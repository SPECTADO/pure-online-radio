import type { StationLinkPlatform } from "@spectado/shared-types";

/** Inline icons, drawn in the text colour. Simple hand-drawn glyphs, not brand marks: no icon library and no
 * copyrighted assets in a script other websites load. */
const svg = (body: string, attrs = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"') =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" ${attrs}>${body}</svg>`;
const solid = (body: string) => svg(body, 'fill="currentColor"');

export const ICON = {
  play: solid('<path d="M8.5 5.6v12.8a.8.8 0 0 0 1.2.7l10.4-6.4a.8.8 0 0 0 0-1.4L9.7 4.9a.8.8 0 0 0-1.2.7z"/>'),
  stop: solid('<rect x="7" y="7" width="10" height="10" rx="2"/>'),
  volume: svg('<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.8 7.8 0 0 1 0 11"/>'),
  muted: svg('<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  more: solid('<circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/>'),
  globe: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.9 5.2 3.9 8.5s-1.3 6.1-3.9 8.5c-2.6-2.4-3.9-5.2-3.9-8.5s1.3-6.1 3.9-8.5z"/>'),
  external: svg('<path d="M10 5.5H6.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V14"/><path d="M13.5 5.5h5v5M18.5 5.5l-7.5 7.5"/>'),
  mail: svg('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>'),
} as const;

const SOCIAL: Partial<Record<StationLinkPlatform, string>> = {
  FACEBOOK: solid('<path d="M13.5 21v-7.2h2.4l.36-2.8h-2.76V9.1c0-.81.22-1.36 1.39-1.36h1.48V5.2A19.8 19.8 0 0 0 14.2 5c-2.1 0-3.54 1.28-3.54 3.64V11H8.25v2.8h2.41V21z"/>'),
  INSTAGRAM: svg('<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r=".9" fill="currentColor" stroke="none"/>'),
  TWITTER: solid('<path d="M4 4l7.2 9.4L4.4 20h2.3l5.9-5.9 4.4 5.9H21l-7.5-9.9L19.9 4h-2.3l-5.4 5.4L8.1 4z"/>'),
  YOUTUBE: svg('<rect x="2.5" y="5.5" width="19" height="13" rx="3.5"/><path d="M10.3 9v6l5-3z" fill="currentColor" stroke="none"/>'),
  TIKTOK: solid('<path d="M14.5 3.5c.4 2 1.9 3.4 4 3.6v2.6a6.6 6.6 0 0 1-4-1.3v6.4a5.3 5.3 0 1 1-4.6-5.25v2.7a2.6 2.6 0 1 0 1.9 2.5V3.5z"/>'),
};

/** The icon of a social platform; undefined for the platforms shown as labelled links (website, e-mail, other). */
export function socialIcon(platform: StationLinkPlatform): string | undefined {
  return SOCIAL[platform];
}

export const SOCIAL_NAMES: Partial<Record<StationLinkPlatform, string>> = {
  FACEBOOK: "Facebook",
  INSTAGRAM: "Instagram",
  TWITTER: "X",
  YOUTUBE: "YouTube",
  TIKTOK: "TikTok",
};
