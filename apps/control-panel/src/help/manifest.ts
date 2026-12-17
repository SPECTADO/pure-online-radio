// The help pages' metadata: the Markdown itself lives in docs/help/<slug>.md (readable on GitHub too), titles
// come from each file's first "# " line. Kept free of the page contents, because the TopBar's contextual Help
// link imports it into the main bundle while the pages load in the lazy help chunk.

export const HELP_SECTIONS = [
  "Basics",
  "Library",
  "On air",
  "Programming",
  "Settings",
  "Administration",
  "Reference",
] as const;

export type HelpSection = (typeof HELP_SECTIONS)[number];

export interface HelpPageMeta {
  slug: string;
  section: HelpSection;
  /** Panel routes (React Router patterns, `:param` = one segment) whose header Help link opens this page. */
  routes: string[];
}

/** In reading order: the nav, previous/next and the contents follow it. */
export const HELP_PAGES: HelpPageMeta[] = [
  { slug: "getting-started", section: "Basics", routes: ["/"] },
  { slug: "how-the-station-plays", section: "Basics", routes: [] },
  { slug: "songs-library", section: "Library", routes: ["/library/songs"] },
  { slug: "categories", section: "Library", routes: ["/library/categories"] },
  {
    slug: "jingles-ads-voice-tracks",
    section: "Library",
    routes: ["/library/jingles", "/library/ads", "/library/voice-tracks"],
  },
  { slug: "podcasts", section: "Library", routes: ["/library/podcasts"] },
  { slug: "queue", section: "On air", routes: ["/queue"] },
  { slug: "live-mic-and-monitor", section: "On air", routes: [] },
  { slug: "queue-rules", section: "Programming", routes: ["/settings/queue-rules"] },
  { slug: "clock-wheels", section: "Programming", routes: ["/clock-wheels", "/clock-wheels/:id"] },
  { slug: "schedule", section: "Programming", routes: ["/schedule"] },
  { slug: "external-streams", section: "Programming", routes: ["/external-streams"] },
  { slug: "stream-settings", section: "Settings", routes: ["/settings/stream"] },
  {
    slug: "station-and-web-player",
    section: "Settings",
    routes: ["/settings/station", "/settings/web-player", "/settings/scratch-pad"],
  },
  { slug: "users-and-permissions", section: "Administration", routes: ["/settings/users", "/settings/audit"] },
  { slug: "account-security", section: "Administration", routes: ["/account/security"] },
  { slug: "reports-and-status", section: "Administration", routes: ["/reports", "/listeners", "/system-status"] },
  { slug: "troubleshooting", section: "Reference", routes: [] },
  { slug: "glossary", section: "Reference", routes: [] },
];

const segments = (path: string) => path.split("/").filter(Boolean);

function routeMatches(pattern: string, pathname: string): boolean {
  const want = segments(pattern);
  const got = segments(pathname);
  return want.length === got.length && want.every((seg, i) => seg.startsWith(":") || seg === got[i]);
}

/**
 * The help page for a panel location (a router pathname, without the /manage basename): the page whose route
 * patterns match it, else the help index.
 */
export function helpPathForRoute(pathname: string): string {
  const page = HELP_PAGES.find((p) => p.routes.some((r) => routeMatches(r, pathname)));
  return page ? `/help/${page.slug}` : "/help";
}
