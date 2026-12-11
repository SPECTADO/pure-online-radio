// The help pages, bundled from docs/help/*.md at build time (only into the lazy help chunk: see App.tsx).
import { HELP_PAGES, HELP_SECTIONS, type HelpSection } from "./manifest";
import { blockText, parseMarkdown, type Block } from "./markdown";

export interface HelpPage {
  /** null for the index (README.md). */
  slug: string | null;
  title: string;
  section: HelpSection | null;
  blocks: Block[];
  /** Plain text for search. */
  text: string;
}

const sources = import.meta.glob<string>("../../../../docs/help/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Glob result keyed by path -> keyed by file name (`clock-wheels.md`). */
export function byFileName(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([path, src]) => [path.slice(path.lastIndexOf("/") + 1), src]));
}

function toPage(slug: string | null, section: HelpSection | null, src: string): HelpPage {
  const { blocks, title } = parseMarkdown(src);
  return { slug, section, blocks, title: title ?? slug ?? "Help", text: blockText(blocks) };
}

/** Builds the page set; exported so tests can feed fixtures instead of docs/help. */
export function loadHelpPages(files: Record<string, string>) {
  const named = new Map(Object.entries(byFileName(files)));
  const readme = named.get("README.md");
  const index = toPage(null, null, readme ?? "# Help\n\nThe help contents are missing from this build.");
  // Manifest order; a manifest entry without a file is left out rather than shown as a dead link.
  const pages = HELP_PAGES.flatMap((meta) => {
    const src = named.get(`${meta.slug}.md`);
    return src === undefined ? [] : [toPage(meta.slug, meta.section, src)];
  });
  const sections = HELP_SECTIONS.map((section) => ({
    section,
    pages: pages.filter((p) => p.section === section),
  })).filter((s) => s.pages.length > 0);
  return { index, pages, sections };
}

// Screenshots: Vite copies each into the build (hashed name) and gives its URL.
const images = import.meta.glob<string>("../../../../docs/help/images/*.{png,jpg,webp}", {
  query: "?url",
  import: "default",
  eager: true,
});

/** docs/help/images by file name -> bundled URL. */
export const helpImages = byFileName(images);

/** The bundled URL of a docs/help/images file, or undefined. */
export const helpImageUrl = (file: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(helpImages, file) ? helpImages[file] : undefined;

/** docs/help by file name (the content lint reads the same files). */
export const helpSources = byFileName(sources);

export const helpContent = loadHelpPages(sources);
