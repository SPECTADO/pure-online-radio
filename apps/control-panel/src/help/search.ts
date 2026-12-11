// Client-side search over the help pages (title + text). The whole help set is a few dozen kB of text, so a
// substring scan per keystroke is plenty.

export interface Searchable {
  slug: string | null;
  title: string;
  text: string;
}

export interface SearchHit<T extends Searchable> {
  page: T;
  snippet: string;
}

const SNIPPET_RADIUS = 70;

function snippetAround(text: string, at: number, length: number): string {
  const flat = text.replace(/\s+/g, " ");
  // Positions shift when whitespace collapses; find the term again in the flattened text.
  const term = text.slice(at, at + length).replace(/\s+/g, " ").toLowerCase();
  const pos = Math.max(0, flat.toLowerCase().indexOf(term));
  const start = Math.max(0, pos - SNIPPET_RADIUS);
  const end = Math.min(flat.length, pos + term.length + SNIPPET_RADIUS);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}

/**
 * Pages containing every word of the query (case-insensitive), title matches first, each with a snippet of
 * text around the first word's first occurrence.
 */
export function searchHelp<T extends Searchable>(pages: T[], query: string, limit = 10): SearchHit<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const hits: { hit: SearchHit<T>; titleScore: number }[] = [];
  for (const page of pages) {
    const title = page.title.toLowerCase();
    const text = page.text.toLowerCase();
    if (!words.every((w) => title.includes(w) || text.includes(w))) continue;
    const first = words[0] ?? "";
    const at = text.indexOf(first);
    const snippet = at >= 0 ? snippetAround(page.text, at, first.length) : snippetAround(page.text, 0, 0);
    hits.push({ hit: { page, snippet }, titleScore: words.filter((w) => title.includes(w)).length });
  }
  // Stable sort: equal scores keep the manifest order.
  return hits
    .sort((a, b) => b.titleScore - a.titleScore)
    .slice(0, limit)
    .map((h) => h.hit);
}
