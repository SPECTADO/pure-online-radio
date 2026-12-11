/**
 * The player's texts. One language for now (English); the rest is in place for more: add a dictionary to
 * DICTIONARIES and it is picked for browsers that ask for it. The language is the first of the browser's languages
 * we have a translation for, else the station's default language (a station setting once there is a second
 * language; "en" until then). A `lang` attribute on the element overrides both.
 */
export interface Dictionary {
  live: string;
  offAir: string;
  nowPlaying: string;
  podcast: string;
  play: string;
  stop: string;
  mute: string;
  unmute: string;
  volume: string;
  quality: string;
  low: string;
  high: string;
  links: string;
  website: string;
  email: string;
  cover: string;
  notBroadcasting: string;
  notBroadcastingHint: string;
  connectionLost: string;
}

const en: Dictionary = {
  live: "Live",
  offAir: "Off air",
  nowPlaying: "Now playing",
  podcast: "Podcast",
  play: "Play",
  stop: "Stop",
  mute: "Mute",
  unmute: "Unmute",
  volume: "Volume",
  quality: "Quality",
  low: "Low",
  high: "High",
  links: "Links",
  website: "Website",
  email: "Email",
  cover: "Cover",
  notBroadcasting: "The station is not broadcasting right now.",
  notBroadcastingHint: "We keep checking and will play as soon as it is back.",
  connectionLost: "Connection lost -- retrying…",
};

export const DICTIONARIES: Record<string, Dictionary> = { en };
export const FALLBACK_LANGUAGE = "en";

/** "cs-CZ" -> "cs". */
const baseLanguage = (tag: string) => tag.trim().toLowerCase().split("-")[0] ?? "";

/**
 * The language to show: `forced` (the element's `lang`) when we have it, else the first browser language we have,
 * else the station default, else English.
 */
export function resolveLanguage(
  browserLanguages: readonly string[],
  stationDefault: string | null = null,
  forced: string | null = null,
  available: readonly string[] = Object.keys(DICTIONARIES),
): string {
  const has = (tag: string | null) => (tag && available.includes(baseLanguage(tag)) ? baseLanguage(tag) : null);
  return (
    has(forced) ??
    browserLanguages.map(has).find((lang) => lang !== null) ??
    has(stationDefault) ??
    FALLBACK_LANGUAGE
  );
}

export function dictionaryFor(language: string): Dictionary {
  return DICTIONARIES[language] ?? en;
}
