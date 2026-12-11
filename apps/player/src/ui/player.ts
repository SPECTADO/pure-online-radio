import type {
  IcecastQuality,
  NowPlayingDTO,
  PublicStreamDTO,
  StationLinkDTO,
  StationSettingsDTO,
} from "@spectado/shared-types";
import { AudioEngine } from "../audio/engine";
import { getJson, onStation, safeHref, stationOrigin } from "../lib/api";
import { dictionaryFor, resolveLanguage, type Dictionary } from "../lib/i18n";
import {
  QUALITY_STORAGE_KEY,
  fetchPublicStream,
  isNotBroadcasting,
  parseStoredQuality,
  pickStreamSource,
  streamRefetchInterval,
  type StreamSource,
} from "../lib/stream";
import { themeColors, themeStyle } from "../lib/theme";
import { VOLUME_STORAGE_KEY, parseStoredVolume } from "../lib/volume";
import { ICON, SOCIAL_NAMES, socialIcon } from "./icons";
import { STYLES } from "./styles";

export type PlayerLayout = "bar" | "window";

/** Consecutive failed now-playing polls before the connection note is shown. */
const FAILURE_THRESHOLD = 3;
const NOW_PLAYING_MS = 5_000;
/** Nobody is listening in this tab: the title may lag a little, and a page full of embeds stays light on the api. */
const NOW_PLAYING_IDLE_MS = 15_000;
const STATION_MS = 5 * 60_000;

type Station = Pick<StationSettingsDTO, "name" | "description" | "logoUrl" | "links"> & { playerTheme?: unknown };

/** localStorage is not always there for a script on another website (blocked third-party storage): never throw. */
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Not remembered, nothing else is lost.
    }
  },
};

const WINDOW_HTML = `
<div class="card" part="player">
  <div class="head">
    <div class="logo" data-r="logo"></div>
    <div class="names"><div class="name" data-r="name"></div><div class="desc" data-r="desc"></div></div>
    <span class="badge" data-r="badge"><i class="dot"></i><span data-r="badgeText"></span></span>
  </div>
  <div class="cover" data-r="cover"></div>
  <div class="body">
    <div>
      <div class="kind" data-r="kind"><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><span data-r="kindText"></span></div>
      <div class="artist" data-r="artist"></div>
      <div class="title" data-r="title"></div>
    </div>
    <div class="note" data-r="note" role="status" hidden></div>
    <hr>
    <div class="transport">
      <button type="button" class="play" data-r="play"></button>
      <div class="vol"><button type="button" data-r="mute"></button><input type="range" min="0" max="1" step="0.01" data-r="volume"></div>
    </div>
    <div class="chips" data-r="chips" hidden></div>
    <div class="foot" data-r="foot">
      <div class="social" data-r="social"></div>
      <div class="seg" data-r="quality" role="group" hidden><button type="button" data-q="low"></button><button type="button" data-q="high"></button></div>
    </div>
  </div>
</div>
<div class="page-foot" data-r="pageFoot" hidden></div>`;

const BAR_HTML = `
<div class="bar" part="player">
  <div class="cover" data-r="cover"></div>
  <div class="info">
    <div class="station"><span class="logo" data-r="logo"></span><span class="name" data-r="name"></span><span class="badge" data-r="badge"><i class="dot"></i><span data-r="badgeText"></span></span></div>
    <div class="scroll" data-r="scroll"><span class="title" data-r="title"></span></div>
    <div class="artist" data-r="artist" role="status"></div>
  </div>
  <div class="vol"><button type="button" data-r="mute"></button><input type="range" min="0" max="1" step="0.01" data-r="volume"></div>
  <button type="button" class="pill" data-r="pill" hidden></button>
  <button type="button" class="more" data-r="more" aria-haspopup="true" aria-expanded="false" hidden>${ICON.more}</button>
  <button type="button" class="play" data-r="play"></button>
  <div class="menu" data-r="menu" hidden></div>
</div>`;

/**
 * `<spectado-player>`: the station's public player as one custom element with a shadow root, so the page around it
 * cannot restyle it and it cannot restyle the page. Attributes:
 *  - `layout`: `bar` (default; the embed) or `window` (the card of the player page and the popup);
 *  - `station`: the station's address, when it is not the site this script was loaded from;
 *  - `lang`: forces a language;
 *  - `page`: the element is the whole page (the station's own player page): it also sets the document's title and
 *    background and shows the footer line.
 * No framework and no runtime dependency; hls.js is fetched on the first Play, and only where it is needed.
 */
export class SpectadoPlayer extends HTMLElement {
  static observedAttributes = ["layout", "station", "lang"];

  private readonly root = this.attachShadow({ mode: "open" });
  private refs: Record<string, HTMLElement> = {};
  // Not named `layout`: a framework (React) that sees a property of that name sets it instead of the attribute.
  private mode: PlayerLayout = "bar";
  private origin = "";
  private t: Dictionary = dictionaryFor("en");
  private engine: AudioEngine | null = null;
  private connected = false;

  private station: Station | null = null;
  private now: NowPlayingDTO | null = null;
  private stream: PublicStreamDTO | undefined;
  private streamFailed = false;
  private playing = false;
  private muted = false;
  private volume = parseStoredVolume(store.get(VOLUME_STORAGE_KEY));
  private quality: IcecastQuality = parseStoredQuality(store.get(QUALITY_STORAGE_KEY));
  private streamError: string | null = null;
  private failingSince: number | null = null;
  private nowFailures = 0;
  private menuOpen = false;
  private themeOverride: unknown;

  /** Colours to draw with instead of the station's saved ones: the admin's preview of a theme that is not saved yet. */
  set theme(value: unknown) {
    this.themeOverride = value;
    this.render();
  }

  private nowTimer: ReturnType<typeof setTimeout> | null = null;
  private streamTimer: ReturnType<typeof setTimeout> | null = null;
  private stationTimer: ReturnType<typeof setInterval> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private coverUrl: string | null | undefined;
  private logoUrl: string | null | undefined;
  private linksKey = "";

  private readonly onVisibility = () => {
    if (document.visibilityState !== "visible") return;
    // Back from the background: catch up at once rather than at the next tick.
    void this.loadNowPlaying();
    void this.loadStream();
  };
  private readonly onDocumentClick = (event: Event) => {
    if (this.menuOpen && !event.composedPath().includes(this)) this.setMenu(false);
  };

  connectedCallback(): void {
    this.connected = true;
    this.engine = new AudioEngine({
      onError: (message) => {
        this.streamError = message;
        this.render();
      },
      onPlayingChange: (playing) => {
        this.playing = playing;
        this.sync();
      },
      onStreamFailingChange: (failing) => {
        const was = this.failingSince !== null;
        this.failingSince = failing ? (this.failingSince ?? Date.now()) : null;
        // The stream just started failing: re-read where to listen right away, not at the next poll. If its output
        // was switched off and the other one runs, the new answer swaps the engine.
        if (failing && !was && this.playing) void this.loadStream();
      },
    });
    this.engine.setVolume(this.volume);
    this.configure();
    document.addEventListener("visibilitychange", this.onVisibility);
    document.addEventListener("click", this.onDocumentClick);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.measureTitle());
      this.resizeObserver.observe(this);
    }
    void this.loadStation();
    void this.loadNowPlaying();
    void this.loadStream();
    this.stationTimer = setInterval(() => void this.loadStation(), STATION_MS);
    this.setMediaSessionHandlers();
  }

  disconnectedCallback(): void {
    this.connected = false;
    if (this.nowTimer) clearTimeout(this.nowTimer);
    if (this.streamTimer) clearTimeout(this.streamTimer);
    if (this.stationTimer) clearInterval(this.stationTimer);
    this.nowTimer = this.streamTimer = this.stationTimer = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.removeEventListener("click", this.onDocumentClick);
    this.engine?.destroy();
    this.engine = null;
    this.playing = false;
  }

  attributeChangedCallback(name: string, before: string | null, after: string | null): void {
    if (!this.connected || before === after) return;
    this.configure();
    if (name === "station") {
      void this.loadStation();
      void this.loadNowPlaying();
      void this.loadStream();
    }
  }

  /** Reads the attributes and (re)builds the skeleton of the chosen layout. */
  private configure(): void {
    this.mode = this.getAttribute("layout") === "window" ? "window" : "bar";
    this.origin = stationOrigin(import.meta.url, this.getAttribute("station"));
    this.t = dictionaryFor(resolveLanguage(navigator.languages ?? [navigator.language], null, this.getAttribute("lang")));

    this.root.innerHTML = `<style>${STYLES}</style>${this.mode === "window" ? WINDOW_HTML : BAR_HTML}`;
    this.refs = {};
    for (const el of this.root.querySelectorAll<HTMLElement>("[data-r]")) this.refs[el.dataset.r!] = el;
    this.coverUrl = this.logoUrl = undefined;
    this.linksKey = "";
    this.menuOpen = false;

    const { play, mute, volume, more, pill, quality } = this.refs;
    play!.addEventListener("click", () => {
      this.playing = !this.playing;
      this.sync();
    });
    mute!.addEventListener("click", () => {
      // "Unmute" at volume 0 would otherwise change nothing audible.
      if (this.volume === 0) this.setVolume(1);
      else this.muted = !this.muted;
      this.engine?.setMuted(this.muted);
      this.render();
    });
    volume!.addEventListener("input", () => this.setVolume(Number((volume as HTMLInputElement).value)));
    more?.addEventListener("click", () => this.setMenu(!this.menuOpen));
    pill?.addEventListener("click", () => this.setQuality(this.quality === "high" ? "low" : "high"));
    quality?.addEventListener("click", (event) => {
      const q = (event.target as HTMLElement).closest<HTMLElement>("[data-q]")?.dataset.q;
      if (q === "low" || q === "high") this.setQuality(q);
    });
    this.root.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape" && this.menuOpen) {
        this.setMenu(false);
        this.refs.more?.focus();
      }
    });
    this.render();
  }

  private get api(): string {
    return `${this.origin}/api`;
  }

  // ---- data ----

  private async loadStation(): Promise<void> {
    try {
      const data = (await getJson(`${this.api}/public/station`)) as Station;
      if (!this.connected || typeof data?.name !== "string") return;
      this.station = data;
      this.render();
    } catch {
      // The player works without it (no name, logo, links, default colours); the next round asks again.
    }
  }

  private async loadNowPlaying(): Promise<void> {
    if (this.nowTimer) clearTimeout(this.nowTimer);
    this.nowTimer = null;
    // A hidden tab that is not playing shows nothing to anybody.
    if (document.visibilityState === "visible" || this.playing) {
      try {
        const data = (await getJson(`${this.api}/public/now-playing`)) as NowPlayingDTO;
        this.now = typeof data === "object" && data !== null ? data : null;
        this.nowFailures = 0;
      } catch {
        this.nowFailures++;
      }
      if (!this.connected) return;
      this.render();
    }
    if (this.connected) {
      this.nowTimer = setTimeout(() => void this.loadNowPlaying(), this.playing ? NOW_PLAYING_MS : NOW_PLAYING_IDLE_MS);
    }
  }

  /**
   * The output listeners should open (HLS or an Icecast mount). Polled, and re-read when the tab comes back, so an
   * operator's output switch reaches an open player without a reload; the engine is swapped while playing. Every
   * 30 s, every 10 s while no output runs (the station recovers by itself), and every few seconds while the stream
   * being played fails (its output may be gone while the other one runs).
   */
  private async loadStream(): Promise<void> {
    if (this.streamTimer) clearTimeout(this.streamTimer);
    this.streamTimer = null;
    const recovering = this.playing && this.failingSince !== null;
    if (document.visibilityState === "visible" || this.playing) {
      try {
        // Past the browser's HTTP cache while the stream fails: a cached answer would still name the output that
        // was just switched off.
        this.stream = await fetchPublicStream(recovering, this.api);
        this.streamFailed = false;
      } catch {
        // A failed poll keeps the last answer; only a first load that failed outright (an api older than 0.6)
        // falls back to HLS.
        this.streamFailed = true;
      }
      if (!this.connected) return;
      this.sync();
    }
    if (!this.connected) return;
    const failingFor = this.playing && this.failingSince !== null ? Date.now() - this.failingSince : null;
    this.streamTimer = setTimeout(() => void this.loadStream(), streamRefetchInterval(this.stream, failingFor));
  }

  // ---- state ----

  private source(): StreamSource | null {
    const source = pickStreamSource(this.stream, this.quality, this.streamFailed);
    if (!source) return null;
    return { ...source, url: onStation(this.origin, source.url) };
  }

  /** Hands the current wish and source to the audio engine, then redraws. */
  private sync(): void {
    const source = this.source();
    this.engine?.setSource(source);
    // The listener's wish to play is kept while nothing is broadcast: sound starts by itself when an output returns.
    this.engine?.setPlaying(this.playing && source !== null);
    this.render();
  }

  private setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 1));
    // Moving the slider up from a muted state is an explicit "I want to hear it".
    if (this.volume > 0) this.muted = false;
    store.set(VOLUME_STORAGE_KEY, String(this.volume));
    this.engine?.setVolume(this.volume);
    this.engine?.setMuted(this.muted);
    this.render();
  }

  private setQuality(quality: IcecastQuality): void {
    this.quality = quality;
    store.set(QUALITY_STORAGE_KEY, quality);
    this.sync();
  }

  private setMenu(open: boolean): void {
    this.menuOpen = open;
    this.render();
  }

  // ---- drawing ----

  private render(): void {
    const r = this.refs;
    if (!r.play) return;
    const t = this.t;
    const station = this.station;
    const now = this.now;
    const colors = themeColors(this.themeOverride ?? station?.playerTheme, this.mode === "window" ? "window" : "embed");
    this.style.cssText = themeStyle(colors);

    const notBroadcasting = isNotBroadcasting(this.stream);
    const icecast = this.stream?.preferred === "ICECAST" ? (this.stream.icecast ?? null) : null;
    const stationName = station?.name ?? "";
    const title = now?.title || stationName || " ";
    const artist = now?.title ? (now.artist ?? "") : (station?.description ?? "");
    const note = notBroadcasting
      ? t.notBroadcasting
      : this.streamError ?? (this.nowFailures >= FAILURE_THRESHOLD ? t.connectionLost : null);

    r.name!.textContent = stationName;
    if (r.desc) r.desc.textContent = station?.description ?? "";
    this.setImage(r.logo!, "logoUrl", station?.logoUrl ? `${this.api}${station.logoUrl}` : null, "");
    this.setImage(r.cover!, "coverUrl", now?.coverArtUrl ? `${this.api}${now.coverArtUrl}` : null, t.cover);

    r.title!.textContent = title;
    r.title!.title = title;
    r.badge!.classList.toggle("off", notBroadcasting);
    const active = this.playing && !notBroadcasting;
    (r.kind ?? r.badge!).classList.toggle("on", active);

    if (this.mode === "window") {
      r.badgeText!.textContent = notBroadcasting ? t.offAir : t.live;
      r.kindText!.textContent = now?.isPodcast ? t.podcast : t.nowPlaying;
      r.artist!.textContent = artist;
      r.artist!.hidden = artist === "";
      r.note!.hidden = note === null;
      r.note!.textContent = notBroadcasting ? `${t.notBroadcasting} ${t.notBroadcastingHint}` : (note ?? "");
      r.note!.classList.toggle("err", !notBroadcasting && note !== null);
    } else {
      r.badgeText!.textContent = notBroadcasting ? t.offAir : now?.isPodcast ? t.podcast : t.live;
      r.artist!.textContent = note ?? artist;
      r.artist!.title = note ?? artist;
    }

    r.play!.innerHTML = this.playing ? ICON.stop : ICON.play;
    r.play!.setAttribute("aria-label", this.playing ? t.stop : t.play);
    r.play!.title = this.playing ? t.stop : t.play;
    const silent = this.muted || this.volume === 0;
    r.mute!.innerHTML = silent ? ICON.muted : ICON.volume;
    r.mute!.setAttribute("aria-label", silent ? t.unmute : t.mute);
    r.mute!.title = silent ? t.unmute : t.mute;
    const slider = r.volume as HTMLInputElement;
    const shown = this.muted ? 0 : this.volume;
    if (Number(slider.value) !== shown) slider.value = String(shown);
    slider.style.setProperty("--v", `${Math.round(shown * 100)}%`);
    slider.setAttribute("aria-label", t.volume);

    // Icecast only: an HLS player picks its variant itself.
    if (r.quality) {
      r.quality.hidden = !icecast;
      r.quality.setAttribute("aria-label", t.quality);
      for (const button of r.quality.querySelectorAll<HTMLElement>("[data-q]")) {
        const q = button.dataset.q as IcecastQuality;
        button.textContent = q === "low" ? t.low : t.high;
        button.setAttribute("aria-pressed", String(q === this.quality));
        if (icecast) button.title = `${icecast[q].bitrateKbps} kbps`;
      }
    }
    if (r.pill) {
      r.pill.hidden = !icecast;
      r.pill.textContent = this.quality === "low" ? t.low : t.high;
      if (icecast) {
        r.pill.title = `${t.quality}: ${icecast[this.quality].bitrateKbps} kbps`;
        r.pill.setAttribute("aria-label", `${t.quality}: ${r.pill.textContent}`);
      }
    }

    this.renderLinks(station?.links ?? []);
    if (r.menu) {
      r.menu.hidden = !this.menuOpen;
      r.more!.setAttribute("aria-expanded", String(this.menuOpen));
      r.more!.setAttribute("aria-label", t.links);
      r.more!.title = t.links;
    }

    if (this.hasAttribute("page")) {
      if (stationName) document.title = stationName;
      document.documentElement.style.background = `color-mix(in srgb, ${colors.accent} 10%, color-mix(in srgb, ${colors.text} 4%, ${colors.surface}))`;
      if (r.pageFoot) {
        r.pageFoot.hidden = stationName === "";
        r.pageFoot.textContent = `© ${stationName}`;
      }
    }
    this.measureTitle();
    this.setMediaMetadata(title, artist, stationName);
  }

  /** An <img> in a slot, replaced only when its address changes; a picture that fails to load gives way to `fallback`. */
  private setImage(slot: HTMLElement, key: "logoUrl" | "coverUrl", url: string | null, fallback: string): void {
    if (this[key] === url) return;
    this[key] = url;
    slot.textContent = fallback;
    if (!url) return;
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.addEventListener("error", () => img.remove());
    img.src = url;
    slot.append(img);
  }

  /** Website-like links as labelled chips (window) or menu rows (bar), social platforms as icons. */
  private renderLinks(links: readonly StationLinkDTO[]): void {
    const key = JSON.stringify(links);
    if (key === this.linksKey) return;
    this.linksKey = key;
    const r = this.refs;
    const labelled: HTMLElement[] = [];
    const social: HTMLElement[] = [];
    for (const link of links) {
      const href = safeHref(link.url);
      if (!href) continue;
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      const icon = socialIcon(link.platform);
      if (icon) {
        const name = link.label || SOCIAL_NAMES[link.platform] || link.platform;
        a.innerHTML = icon;
        a.title = name;
        a.setAttribute("aria-label", name);
        social.push(a);
        continue;
      }
      const email = link.platform === "EMAIL" || href.startsWith("mailto:");
      a.innerHTML = email ? ICON.mail : ICON.globe;
      const text = document.createElement("span");
      text.textContent = link.label || (email ? this.t.email : link.platform === "WEBSITE" ? this.t.website : hostOf(href));
      a.append(text);
      if (this.mode === "bar") {
        a.className = "row";
        a.insertAdjacentHTML("beforeend", ICON.external);
      } else {
        a.className = "chip";
      }
      labelled.push(a);
    }

    if (this.mode === "window") {
      r.chips!.replaceChildren(...labelled);
      r.chips!.hidden = labelled.length === 0;
      r.social!.replaceChildren(...social);
      return;
    }
    const menu = r.menu!;
    menu.replaceChildren(...labelled);
    if (social.length > 0) {
      const row = document.createElement("div");
      row.className = "social";
      row.append(...social);
      menu.append(row);
    }
    r.more!.hidden = labelled.length + social.length === 0;
  }

  /** Bar: a title wider than its slot scrolls on hover; the distance and a steady speed are set here. */
  private measureTitle(): void {
    const { scroll, title } = this.refs;
    if (!scroll || !title) return;
    const overflow = title.scrollWidth - scroll.clientWidth;
    scroll.classList.toggle("long", overflow > 0);
    if (overflow > 0) {
      scroll.style.setProperty("--shift", `-${overflow}px`);
      scroll.style.setProperty("--dur", `${Math.max(4, overflow / 30)}s`);
    }
  }

  // ---- lock screen, headset and media keys ----

  private setMediaSessionHandlers(): void {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler("play", () => {
        this.playing = true;
        this.sync();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        this.playing = false;
        this.sync();
      });
    } catch {
      // An action this browser does not know: the buttons on the page still work.
    }
  }

  private mediaKey = "";
  private setMediaMetadata(title: string, artist: string, album: string): void {
    if (!this.playing || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    const artwork = this.coverUrl ?? this.logoUrl ?? null;
    const key = `${title}\n${artist}\n${album}\n${artwork}`;
    if (key === this.mediaKey) return;
    this.mediaKey = key;
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist,
      album,
      ...(artwork ? { artwork: [{ src: artwork }] } : {}),
    });
  }
}

function hostOf(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
}

export function definePlayer(): void {
  if (!customElements.get("spectado-player")) customElements.define("spectado-player", SpectadoPlayer);
}
