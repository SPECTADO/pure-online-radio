// Checks a set of help pages (file name -> Markdown) against the contract the panel renderer and GitHub both
// read correctly. Run over the real docs/help by helpContent.test.ts; pure so fixtures can exercise it.
import { HELP_PAGES } from "./manifest";
import { classifyImage, classifyLink, collectImages, collectLinks, headingIds, parseMarkdown, walkInlines, type Block } from "./markdown";

/**
 * Fenced code blocks and code spans blanked out (line breaks kept, so line numbers stay right): what they contain
 * is shown verbatim and may look like anything.
 */
function withoutCode(src: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return src
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[ \t]*$/gm, blank)
    .replace(/(`+)[\s\S]*?\1/g, blank);
}

/** Nesting depth of lists (1 = a list, 2 = a list inside an item of one). */
function listDepth(blocks: Block[]): number {
  let depth = 0;
  for (const b of blocks) {
    if (b.type === "list") depth = Math.max(depth, 1 + Math.max(0, ...b.items.map((i) => listDepth(i.children))));
    else if (b.type === "blockquote" || b.type === "callout") depth = Math.max(depth, listDepth(b.children));
  }
  return depth;
}

function blockquotesNotCallouts(blocks: Block[]): number {
  let n = 0;
  for (const b of blocks) {
    if (b.type === "blockquote") n++;
    if (b.type === "list") for (const i of b.items) n += blockquotesNotCallouts(i.children);
  }
  return n;
}

/**
 * `imageFiles` are the file names in docs/help/images: every image a page shows must be one of them, and every one
 * of them must be shown somewhere.
 */
export function lintHelpPages(
  files: Record<string, string>,
  manifestSlugs = HELP_PAGES.map((p) => p.slug),
  imageFiles: string[] = [],
): string[] {
  const errors: string[] = [];
  const usedImages = new Set<string>();
  const names = Object.keys(files);
  const docs = new Map(Object.entries(files).map(([name, src]) => [name, parseMarkdown(src)]));
  const ids = new Map([...docs].map(([name, doc]) => [name, headingIds(doc.blocks)]));

  if (!files["README.md"]) errors.push("README.md (the contents page) is missing");
  for (const slug of manifestSlugs) {
    if (!(`${slug}.md` in files)) errors.push(`${slug}.md: in manifest.ts but the file is missing`);
  }
  for (const name of names) {
    if (name !== "README.md" && !manifestSlugs.includes(name.replace(/\.md$/, ""))) {
      errors.push(`${name}: not in manifest.ts`);
    }
  }

  for (const [name, doc] of docs) {
    const src = files[name] ?? "";
    const where = (msg: string) => errors.push(`${name}: ${msg}`);

    if (!/^# \S/.test(src)) where('must start with a "# Title" line');
    if (doc.blocks.filter((b) => b.type === "heading" && b.level === 1).length > 1) where("more than one # heading");

    const plain = withoutCode(src);
    const lines = plain.split("\n");
    lines.forEach((line, i) => {
      const at = `line ${i + 1}`;
      if (/^ {0,3}#{5,6}(\s|$)/.test(line)) where(`${at}: only ## to #### headings are supported`);
      if (/(?<!\\)<\/?[a-z][\w-]*(\s[^<>]*)?\/?>|<!--/i.test(line)) where(`${at}: raw HTML is not supported (write \\<name> or \`<name>\` for a placeholder)`);
      // GitHub renders these, the panel renderer does not (it shows the characters as typed).
      if (/(?<!\\)<[a-z][a-z0-9+.-]*:[^\s<>]*>/i.test(line)) where(`${at}: <url> autolinks are not supported (write [text](url))`);
      if (/(?<![\\\w])(__?)(?=\S)[^_\n]*?\S\1(?!\w)/.test(line)) where(`${at}: use * for italic and ** for bold, not _`);
      // "text" directly above "---" or "===" is a setext heading on GitHub, not a rule.
      const previous = lines[i - 1] ?? "";
      if (/^ {0,3}(-+|=+)\s*$/.test(line) && previous.trim() && !/^ {0,3}[-*_]/.test(previous)) {
        where(`${at}: put a blank line before "${line.trim()}" (GitHub reads it as a heading underline)`);
      }
    });

    if (listDepth(doc.blocks) > 2) where("lists may nest only one level");
    if (blockquotesNotCallouts(doc.blocks) > 0) where("a blockquote must be a callout (> **Tip:**, > **Note:** or > **Warning:**)");

    // Text that still contains link syntax after parsing is a link the parser did not accept.
    walkInlines(doc.blocks, (nodes) => {
      for (const n of nodes) {
        if (n.type === "text" && /\]\([^)]*\)/.test(n.value)) where(`malformed link near "${n.value.trim().slice(0, 40)}"`);
      }
    });

    for (const image of collectImages(doc.blocks)) {
      const file = classifyImage(image.src);
      if (!file) where(`image "${image.src}" must be images/<name>.png, .jpg or .webp (lowercase letters, digits, -)`);
      else if (!imageFiles.includes(file)) where(`image "${image.src}": docs/help/images/${file} does not exist`);
      else usedImages.add(file);
      if (!image.alt) where(`image "${image.src}" needs alt text (![What it shows](${image.src}))`);
      if (image.inline) where(`image "${image.src}" must stand alone in its own paragraph`);
    }

    for (const href of collectLinks(doc.blocks)) {
      const target = classifyLink(href);
      if (target.kind === "refused") {
        where(`link "${href}" is not a help page (x.md), an #anchor or an http(s) URL`);
      } else if (target.kind === "help") {
        const file = target.slug ? `${target.slug}.md` : "README.md";
        if (!(file in files)) where(`link "${href}": ${file} does not exist`);
        else if (target.hash && !ids.get(file)?.has(target.hash)) where(`link "${href}": no heading #${target.hash} in ${file}`);
      } else if (target.kind === "anchor" && !ids.get(name)?.has(target.hash)) {
        where(`link "${href}": no heading #${target.hash} on this page`);
      }
    }
  }

  const readme = docs.get("README.md");
  if (readme) {
    const linked = new Set(
      collectLinks(readme.blocks)
        .map(classifyLink)
        .flatMap((t) => (t.kind === "help" && t.slug ? [t.slug] : [])),
    );
    for (const slug of manifestSlugs) if (!linked.has(slug)) errors.push(`README.md: does not link ${slug}.md`);
  }

  for (const file of imageFiles) {
    if (!usedImages.has(file)) errors.push(`images/${file}: not used by any page`);
  }

  // A page linking the same broken target twice gets one message.
  return [...new Set(errors)];
}
