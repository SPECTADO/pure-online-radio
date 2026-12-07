declare const __APP_VERSION__: string | undefined;

/** Version injected by Vite's `define` (vite.config.ts); "dev" where it isn't (e.g. vitest). */
export const APP_VERSION: string = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";

export const GITHUB_URL = "https://github.com/SPECTADO/pure-online-radio";
