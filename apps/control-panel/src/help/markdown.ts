// A small Markdown parser for the subset the help pages (docs/help/*.md) are written in -- see the contract in
// docs/help/README.md and apps/control-panel/src/help/manifest.ts. Dependency-free on purpose: the help chunk stays
// small and nothing here can emit HTML (the renderer builds React elements from this tree, so raw HTML in the text
// is shown as text).

export type Inline =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "image"; alt: string; src: string };

export type CalloutKind = "tip" | "note" | "warning";
export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  children: Block[];
}

export type Block =
  | { type: "heading"; level: number; id: string; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  /** A paragraph holding only `![alt](src)`: a screenshot, rendered as a figure. */
  | { type: "figure"; alt: string; src: string }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "code"; lang: string; value: string }
  | { type: "hr" }
  | { type: "blockquote"; children: Block[] }
  | { type: "callout"; kind: CalloutKind; label: string; children: Block[] }
  | { type: "table"; align: Align[]; header: Inline[][]; rows: Inline[][][] };

// ---------------------------------------------------------------------------------------------------------------
// Heading slugs, the way GitHub makes them (github-slugger), so `page.md#anchor` links work on GitHub and here.

/** GitHub's slug of one heading text: lowercase, punctuation dropped (except '-' and '_'), each space -> '-'. */
export function githubSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/** Dedupes repeated slugs like GitHub: the second "setup" becomes "setup-1", the third "setup-2". */
export class Slugger {
  private readonly seen = new Map<string, number>();

  slug(text: string): string {
    const original = githubSlug(text);
    let result = original;
    while (this.seen.has(result)) {
      const count = (this.seen.get(original) ?? 0) + 1;
      this.seen.set(original, count);
      result = `${original}-${count}`;
    }
    this.seen.set(result, 0);
    return result;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Inline

// CommonMark: any ASCII punctuation character may be backslash-escaped (GitHub shows `\:` or `\&` as `:` / `&`).
const ESCAPABLE = /[!-\/:-@[-`{-~]/;

/** Index of the backtick run closing a code span that opens at `start` with `ticks` backticks, or -1. */
function closingTicks(src: string, start: number, ticks: number): number {
  let i = start;
  while (i < src.length) {
    const j = src.indexOf("`", i);
    if (j < 0) return -1;
    let k = j;
    while (src[k] === "`") k++;
    if (k - j === ticks) return j;
    i = k;
  }
  return -1;
}

function tickRun(src: string, i: number): number {
  let k = i;
  while (src[k] === "`") k++;
  return k - i;
}

/** Index just past a whole code span starting at i (or i + 1 if it does not close). */
function skipCode(src: string, i: number): number {
  const ticks = tickRun(src, i);
  const close = closingTicks(src, i + ticks, ticks);
  return close < 0 ? i + ticks : close + ticks;
}

/** The `]` matching the `[` at `open`, skipping code spans and escapes; -1 if none. */
function matchingBracket(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
    } else if (c === "`") {
      i = skipCode(src, i) - 1;
    } else if (c === "[") {
      depth++;
    } else if (c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Closing `**` for a bold opened at `from - 2`: not preceded by whitespace. */
function closingStrong(src: string, from: number): number {
  for (let i = from; i < src.length - 1; i++) {
    if (src[i] === "\\") {
      i++;
    } else if (src[i] === "`") {
      i = skipCode(src, i) - 1;
    } else if (src[i] === "*" && src[i + 1] === "*" && i > from && !/\s/.test(src.charAt(i - 1))) {
      return i;
    }
  }
  return -1;
}

/** Closing single `*` for an italic opened at `from - 1`, stepping over `**` pairs inside it. */
function closingEm(src: string, from: number): number {
  for (let i = from; i < src.length; i++) {
    if (src[i] === "\\") {
      i++;
    } else if (src[i] === "`") {
      i = skipCode(src, i) - 1;
    } else if (src[i] === "*" && src[i + 1] === "*") {
      const close = closingStrong(src, i + 2);
      if (close < 0) return -1;
      i = close + 1;
    } else if (src[i] === "*" && i > from && !/\s/.test(src.charAt(i - 1))) {
      return i;
    }
  }
  return -1;
}

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ type: "text", value: text });
    text = "";
  };

  let i = 0;
  while (i < src.length) {
    const c = src[i];

    if (c === "\\" && i + 1 < src.length && ESCAPABLE.test(src.charAt(i + 1))) {
      text += src[i + 1];
      i += 2;
      continue;
    }

    if (c === "`") {
      const ticks = tickRun(src, i);
      const close = closingTicks(src, i + ticks, ticks);
      if (close < 0) {
        text += src.slice(i, i + ticks);
        i += ticks;
        continue;
      }
      flush();
      let value = src.slice(i + ticks, close).replace(/\n/g, " ");
      // CommonMark: one leading and trailing space are stripped when both are there (lets `` ` `` be written).
      if (value.length > 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim()) value = value.slice(1, -1);
      out.push({ type: "code", value });
      i = close + ticks;
      continue;
    }

    if (c === "!" && src[i + 1] === "[") {
      const close = matchingBracket(src, i + 1);
      if (close > 0 && src[close + 1] === "(") {
        const end = src.indexOf(")", close + 2);
        const target = end > 0 ? src.slice(close + 2, end).trim() : "";
        if (end > 0 && target && !/\s/.test(target)) {
          flush();
          out.push({ type: "image", alt: inlineText(parseInline(src.slice(i + 2, close))).trim(), src: target });
          i = end + 1;
          continue;
        }
      }
      text += c;
      i++;
      continue;
    }

    if (c === "[") {
      const close = matchingBracket(src, i);
      if (close > 0 && src[close + 1] === "(") {
        const end = src.indexOf(")", close + 2);
        const href = end > 0 ? src.slice(close + 2, end).trim() : "";
        if (end > 0 && href && !/\s/.test(href)) {
          flush();
          out.push({ type: "link", href, children: parseInline(src.slice(i + 1, close)) });
          i = end + 1;
          continue;
        }
      }
      text += c;
      i++;
      continue;
    }

    if (c === "*" && src[i + 1] === "*" && src.charAt(i + 2) && !/\s/.test(src.charAt(i + 2))) {
      const close = closingStrong(src, i + 2);
      if (close > 0) {
        flush();
        out.push({ type: "strong", children: parseInline(src.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
      text += "**";
      i += 2;
      continue;
    }

    if (c === "*" && src.charAt(i + 1) && src[i + 1] !== "*" && !/\s/.test(src.charAt(i + 1))) {
      const close = closingEm(src, i + 1);
      if (close > 0) {
        flush();
        out.push({ type: "em", children: parseInline(src.slice(i + 1, close)) });
        i = close + 1;
        continue;
      }
    }

    text += c;
    i++;
  }
  flush();
  return out;
}

/** The text a reader sees (formatting dropped): heading slugs, search, titles. */
export function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => (n.type === "text" || n.type === "code" ? n.value : n.type === "image" ? n.alt : inlineText(n.children)))
    .join("");
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks

// Info string: the first word is the language; GitHub ignores the rest ("```bash title" is still a fence).
const FENCE = /^ {0,3}(?:(`{3,})[ \t]*([^`\s]*)[^`]*|(~{3,})[ \t]*(\S*).*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BULLET = /^( {0,3})([-*+])( +|$)(.*)$/;
const ORDERED = /^( {0,3})(\d{1,9})([.)])( +|$)(.*)$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const TABLE_DELIMITER = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;

const isBlank = (line: string) => line.trim() === "";
/** Line i, or "" past the end (keeps index access total under noUncheckedIndexedAccess). */
const at = (lines: string[], i: number) => lines[i] ?? "";
const indentOf = (line: string) => line.length - line.trimStart().length;

interface Marker {
  ordered: boolean;
  bullet: string;
  start: number;
  /** Columns from the line start to the item's content. */
  contentOffset: number;
  rest: string;
}

function listMarker(line: string): Marker | null {
  const b = BULLET.exec(line);
  // "- - -" and "***" are thematic breaks, not list items.
  if (b && !HR.test(line)) {
    const [, indent = "", bullet = "", gap = "", rest = ""] = b;
    const spaces = gap.length > 4 ? 1 : Math.max(gap.length, 1);
    return { ordered: false, bullet, start: 1, contentOffset: indent.length + 1 + spaces, rest };
  }
  const o = ORDERED.exec(line);
  if (o) {
    const [, indent = "", digits = "", bullet = "", gap = "", rest = ""] = o;
    const spaces = gap.length > 4 ? 1 : Math.max(gap.length, 1);
    return { ordered: true, bullet, start: Number(digits), contentOffset: indent.length + digits.length + 1 + spaces, rest };
  }
  return null;
}

/** Splits a table row on unescaped pipes (GFM splits inside code spans too), dropping the outer ones. */
export function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (row[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += row[i];
    }
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  if (!at(lines, i).includes("|") || i + 1 >= lines.length || !TABLE_DELIMITER.test(at(lines, i + 1))) return false;
  return splitRow(at(lines, i)).length === splitRow(at(lines, i + 1)).length;
}

/** Whether `line` starts a block that ends a paragraph (CommonMark's "can interrupt a paragraph"). */
function interruptsParagraph(line: string): boolean {
  if (FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line)) return true;
  const m = listMarker(line);
  // An ordered list interrupts a paragraph only when it starts at 1, and an empty item never does.
  return m !== null && m.rest.trim() !== "" && (!m.ordered || m.start === 1);
}

function stripIndent(line: string, n: number): string {
  let i = 0;
  while (i < n && line[i] === " ") i++;
  return line.slice(i);
}

class BlockParser {
  constructor(private readonly slugger: Slugger) {}

  parse(lines: string[]): Block[] {
    const blocks: Block[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = at(lines, i);
      if (isBlank(line)) {
        i++;
        continue;
      }

      const fence = FENCE.exec(line);
      if (fence) {
        const marker = fence[1] ?? fence[3] ?? "```";
        const body: string[] = [];
        i++;
        while (i < lines.length) {
          const t = at(lines, i).trim();
          if (t.startsWith(marker.charAt(0).repeat(marker.length)) && /^([`~])\1*$/.test(t)) break;
          body.push(at(lines, i));
          i++;
        }
        i++; // the closing fence (or past the end when unclosed)
        blocks.push({ type: "code", lang: fence[2] ?? fence[4] ?? "", value: body.join("\n") });
        continue;
      }

      const heading = HEADING.exec(line);
      if (heading) {
        const children = parseInline((heading[2] ?? "").trim());
        blocks.push({ type: "heading", level: (heading[1] ?? "#").length, id: this.slugger.slug(inlineText(children)), children });
        i++;
        continue;
      }

      if (HR.test(line)) {
        blocks.push({ type: "hr" });
        i++;
        continue;
      }

      if (QUOTE.test(line)) {
        const inner: string[] = [];
        while (i < lines.length) {
          const quoted = QUOTE.exec(at(lines, i));
          if (quoted) {
            inner.push(quoted[1] ?? "");
          } else if (
            // Lazy continuation, as on GitHub: a plain line right after quoted paragraph text stays in the quote.
            !isBlank(at(lines, i)) &&
            !isBlank(inner.at(-1) ?? "") &&
            !interruptsParagraph(at(lines, i)) &&
            !FENCE.test(inner.at(-1) ?? "")
          ) {
            inner.push(at(lines, i).trim());
          } else {
            break;
          }
          i++;
        }
        blocks.push(toCallout(this.parse(inner)));
        continue;
      }

      if (isTableStart(lines, i)) {
        const header = splitRow(at(lines, i));
        const align = splitRow(at(lines, i + 1)).map((d): Align => {
          const left = d.startsWith(":");
          const right = d.endsWith(":");
          return left && right ? "center" : right ? "right" : left ? "left" : null;
        });
        const rows: Inline[][][] = [];
        i += 2;
        // GFM: the table runs to the first blank line or block start; a row needs no pipe.
        while (i < lines.length && !isBlank(at(lines, i)) && !interruptsParagraph(at(lines, i))) {
          const cells = splitRow(at(lines, i));
          rows.push(header.map((_, c) => parseInline(cells[c] ?? "")));
          i++;
        }
        blocks.push({ type: "table", align, header: header.map((h) => parseInline(h)), rows });
        continue;
      }

      const marker = listMarker(line);
      if (marker) {
        i = this.parseList(lines, i, marker, blocks);
        continue;
      }

      const para: string[] = [line.trim()];
      i++;
      while (i < lines.length && !isBlank(at(lines, i)) && !interruptsParagraph(at(lines, i)) && !isTableStart(lines, i)) {
        para.push(at(lines, i).trim());
        i++;
      }
      const children = parseInline(para.join("\n").replace(/\n/g, " "));
      const only = children.length === 1 ? children[0] : undefined;
      blocks.push(only?.type === "image" ? { type: "figure", alt: only.alt, src: only.src } : { type: "paragraph", children });
    }
    return blocks;
  }

  /** Parses one list starting at line `i`; returns the index of the first line after it. */
  private parseList(lines: string[], i: number, first: Marker, blocks: Block[]): number {
    const items: ListItem[] = [];
    let marker: Marker | null = first;
    while (marker && marker.ordered === first.ordered && marker.bullet === first.bullet) {
      const offset = marker.contentOffset;
      const body: string[] = [marker.rest];
      i++;
      let previousBlank = false;
      while (i < lines.length) {
        const line = at(lines, i);
        if (isBlank(line)) {
          body.push("");
          previousBlank = true;
          i++;
          continue;
        }
        if (indentOf(line) >= offset) {
          body.push(stripIndent(line, offset));
        } else if (!previousBlank && !interruptsParagraph(line) && !listMarker(line)) {
          // Lazy continuation of the item's paragraph.
          body.push(line.trim());
        } else {
          break;
        }
        previousBlank = false;
        i++;
      }
      // Trailing blank lines belong between the items, not to this one.
      while (body.length > 1 && isBlank(body.at(-1) ?? "")) body.pop();
      items.push({ children: this.parse(body) });
      marker = i < lines.length ? listMarker(at(lines, i)) : null;
      if (marker && indentOf(at(lines, i)) >= offset) marker = null;
    }
    blocks.push({ type: "list", ordered: first.ordered, start: first.start, items });
    return i;
  }
}

const CALLOUT_LABEL = /^(Tip|Note|Warning):?$/;

/** A blockquote whose first word is a bold Tip/Note/Warning becomes a callout; the label is lifted out. */
function toCallout(children: Block[]): Block {
  const first = children[0];
  if (first?.type !== "paragraph") return { type: "blockquote", children };
  const lead = first.children[0];
  if (lead?.type !== "strong") return { type: "blockquote", children };
  const label = inlineText(lead.children).trim();
  const match = CALLOUT_LABEL.exec(label);
  if (!match) return { type: "blockquote", children };

  const rest = first.children.slice(1);
  // Drop the ":" (when written outside the bold) and the space after the label.
  if (rest[0]?.type === "text") {
    const value = rest[0].value.replace(/^:?\s*/, "");
    if (value) rest[0] = { type: "text", value };
    else rest.shift();
  }
  const body: Block[] = rest.length ? [{ type: "paragraph", children: rest }, ...children.slice(1)] : children.slice(1);
  const name = match[1] ?? "Note";
  return { type: "callout", kind: name.toLowerCase() as CalloutKind, label: name, children: body };
}

export interface ParsedDocument {
  blocks: Block[];
  /** The text of the first `# ` heading, or null. */
  title: string | null;
}

export function parseMarkdown(src: string): ParsedDocument {
  const lines = src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks = new BlockParser(new Slugger()).parse(lines);
  const h1 = blocks.find((b) => b.type === "heading" && b.level === 1);
  return { blocks, title: h1?.type === "heading" ? inlineText(h1.children).trim() : null };
}

// ---------------------------------------------------------------------------------------------------------------
// Tree helpers (search text, link lint)

export function blockText(blocks: Block[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
      case "paragraph":
        parts.push(inlineText(b.children));
        break;
      case "figure":
        parts.push(b.alt);
        break;
      case "code":
        parts.push(b.value);
        break;
      case "list":
        for (const item of b.items) parts.push(blockText(item.children));
        break;
      case "blockquote":
      case "callout":
        parts.push(blockText(b.children));
        break;
      case "table":
        parts.push(b.header.map(inlineText).join(" "));
        for (const row of b.rows) parts.push(row.map(inlineText).join(" "));
        break;
      case "hr":
        break;
    }
  }
  return parts.filter(Boolean).join("\n");
}

/** Calls `fn` for every inline run in the tree (paragraphs, headings, list items, callouts, table cells). */
export function walkInlines(blocks: Block[], fn: (nodes: Inline[]) => void): void {
  for (const b of blocks) {
    if (b.type === "heading" || b.type === "paragraph") fn(b.children);
    else if (b.type === "list") for (const item of b.items) walkInlines(item.children, fn);
    else if (b.type === "blockquote" || b.type === "callout") walkInlines(b.children, fn);
    else if (b.type === "table") for (const cells of [b.header, ...b.rows]) for (const cell of cells) fn(cell);
  }
}

/** Every link href in the document, in order. */
export function collectLinks(blocks: Block[]): string[] {
  const hrefs: string[] = [];
  const visit = (nodes: Inline[]) => {
    for (const n of nodes) {
      if (n.type === "link") hrefs.push(n.href);
      if (n.type === "strong" || n.type === "em" || n.type === "link") visit(n.children);
    }
  };
  walkInlines(blocks, visit);
  return hrefs;
}

export function headingIds(blocks: Block[]): Set<string> {
  const ids = new Set<string>();
  const visit = (list: Block[]) => {
    for (const b of list) {
      if (b.type === "heading") ids.add(b.id);
      else if (b.type === "list") for (const item of b.items) visit(item.children);
      else if (b.type === "blockquote" || b.type === "callout") visit(b.children);
    }
  };
  visit(blocks);
  return ids;
}

// ---------------------------------------------------------------------------------------------------------------
// Links

export type LinkTarget =
  | { kind: "help"; slug: string | null; hash: string }
  | { kind: "anchor"; hash: string }
  | { kind: "external"; href: string }
  | { kind: "refused" };

/**
 * What a link may become. Only relative `page.md(#anchor)` links (help pages; README.md is the index, slug null),
 * in-page `#anchor` links and http(s) links are links; any other scheme (javascript:, data:, mailto:, ...) and any
 * other relative path is refused and rendered as plain text.
 */
export function classifyLink(href: string): LinkTarget {
  if (/^#[\p{L}\p{M}\p{N}_-]+$/u.test(href)) return { kind: "anchor", hash: href.slice(1) };
  if (/^https?:\/\/[^\s/]+/i.test(href)) return { kind: "external", href };
  const help = /^(?:\.\/)?([a-z0-9][a-z0-9-]*)\.md(?:#([\p{L}\p{M}\p{N}_-]+))?$/iu.exec(href);
  if (help) {
    const slug = help[1] === "README" ? null : (help[1] ?? null);
    return { kind: "help", slug, hash: help[2] ?? "" };
  }
  return { kind: "refused" };
}

// ---------------------------------------------------------------------------------------------------------------
// Images

/**
 * The file name of an image a page may show: only `images/<name>.png|jpg|webp` (docs/help/images, bundled by
 * content.ts), lowercase letters, digits and '-'. Anything else is null and the renderer shows the alt text.
 */
export function classifyImage(src: string): string | null {
  const m = /^(?:\.\/)?images\/([a-z0-9][a-z0-9-]*\.(?:png|jpg|webp))$/.exec(src);
  return m?.[1] ?? null;
}

/** Every image in the document: figures and (not allowed by the lint) inline images. */
export function collectImages(blocks: Block[]): { alt: string; src: string; inline: boolean }[] {
  const out: { alt: string; src: string; inline: boolean }[] = [];
  const visitInline = (nodes: Inline[]) => {
    for (const n of nodes) {
      if (n.type === "image") out.push({ alt: n.alt, src: n.src, inline: true });
      if (n.type === "strong" || n.type === "em" || n.type === "link") visitInline(n.children);
    }
  };
  const visit = (list: Block[]) => {
    for (const b of list) {
      if (b.type === "figure") out.push({ alt: b.alt, src: b.src, inline: false });
      else if (b.type === "list") for (const item of b.items) visit(item.children);
      else if (b.type === "blockquote" || b.type === "callout") visit(b.children);
    }
  };
  visit(blocks);
  walkInlines(blocks, visitInline);
  return out;
}
