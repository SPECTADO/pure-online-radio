import { describe, expect, it } from "vitest";
import {
  Slugger,
  blockText,
  classifyImage,
  classifyLink,
  collectImages,
  collectLinks,
  githubSlug,
  headingIds,
  parseInline,
  parseMarkdown,
  type Block,
} from "./markdown";

const blocks = (src: string) => parseMarkdown(src).blocks;

describe("githubSlug", () => {
  it("lowercases, drops punctuation except - and _, and turns each space into -", () => {
    expect(githubSlug("Editing a slot")).toBe("editing-a-slot");
    expect(githubSlug("What's new? (0.9.0)")).toBe("whats-new-090");
    expect(githubSlug("HLS & Icecast")).toBe("hls--icecast");
    expect(githubSlug("Schedule → Clock Wheels")).toBe("schedule--clock-wheels");
    expect(githubSlug("snake_case and-dash")).toBe("snake_case-and-dash");
    expect(githubSlug("Příliš žluťoučký")).toBe("příliš-žluťoučký");
  });

  it("dedupes repeated slugs with -1, -2 like GitHub", () => {
    const s = new Slugger();
    expect([s.slug("Setup"), s.slug("Setup"), s.slug("Setup"), s.slug("Setup 1")]).toEqual([
      "setup",
      "setup-1",
      "setup-2",
      // "setup-1" is taken, so GitHub moves on to the next free number.
      "setup-1-1",
    ]);
  });
});

describe("parseInline", () => {
  it("parses bold, italic, code and links, nested", () => {
    expect(parseInline("a **b *c* d** `d` [e **f**](x.md) *g*")).toEqual([
      { type: "text", value: "a " },
      {
        type: "strong",
        children: [
          { type: "text", value: "b " },
          { type: "em", children: [{ type: "text", value: "c" }] },
          { type: "text", value: " d" },
        ],
      },
      { type: "text", value: " " },
      { type: "code", value: "d" },
      { type: "text", value: " " },
      {
        type: "link",
        href: "x.md",
        children: [{ type: "text", value: "e " }, { type: "strong", children: [{ type: "text", value: "f" }] }],
      },
      { type: "text", value: " " },
      { type: "em", children: [{ type: "text", value: "g" }] },
    ]);
  });

  it("keeps code spans literal and leaves unclosed markers as text", () => {
    expect(parseInline("`**not bold**` and ``a ` b``")).toEqual([
      { type: "code", value: "**not bold**" },
      { type: "text", value: " and " },
      { type: "code", value: "a ` b" },
    ]);
    expect(parseInline("2 * 3 and **open")).toEqual([{ type: "text", value: "2 * 3 and **open" }]);
  });

  it("honours backslash escapes", () => {
    expect(parseInline("\\*not em\\* \\[x\\]")).toEqual([{ type: "text", value: "*not em* [x]" }]);
  });

  it("keeps raw HTML as text", () => {
    expect(parseInline('<img src=x onerror="alert(1)">')).toEqual([
      { type: "text", value: '<img src=x onerror="alert(1)">' },
    ]);
  });

  it("does not treat a link with a space in the target as a link", () => {
    expect(parseInline("[a](b c)")).toEqual([{ type: "text", value: "[a](b c)" }]);
  });
});

describe("parseMarkdown blocks", () => {
  it("takes the title from the first # line and gives headings GitHub ids", () => {
    const doc = parseMarkdown("# Clock wheels\n\nSummary.\n\n## Editing a slot\n\n### Editing a slot\n\n#### Deep `code`\n");
    expect(doc.title).toBe("Clock wheels");
    expect(doc.blocks.filter((b) => b.type === "heading").map((b) => b.type === "heading" && [b.level, b.id])).toEqual([
      [1, "clock-wheels"],
      [2, "editing-a-slot"],
      [3, "editing-a-slot-1"],
      [4, "deep-code"],
    ]);
  });

  it("joins paragraph lines and splits paragraphs on blank lines", () => {
    expect(blocks("one\ntwo\n\nthree")).toEqual([
      { type: "paragraph", children: [{ type: "text", value: "one two" }] },
      { type: "paragraph", children: [{ type: "text", value: "three" }] },
    ]);
  });

  it("parses fenced code verbatim, with the language", () => {
    expect(blocks("```sh\n# not a heading\n<b>x</b>\n```\nafter")).toEqual([
      { type: "code", lang: "sh", value: "# not a heading\n<b>x</b>" },
      { type: "paragraph", children: [{ type: "text", value: "after" }] },
    ]);
  });

  it("parses a horizontal rule", () => {
    expect(blocks("a\n\n---\n\nb").map((b) => b.type)).toEqual(["paragraph", "hr", "paragraph"]);
  });

  it("parses an unordered list with one nested level (2 spaces)", () => {
    const [list] = blocks("- one\n- two\n  - two.a\n  - two.b\n- three");
    expect(list).toMatchObject({ type: "list", ordered: false });
    const items = (list as Extract<Block, { type: "list" }>).items;
    expect(items).toHaveLength(3);
    expect(items[1]!.children[1]).toMatchObject({ type: "list", ordered: false, items: [{}, {}] });
    expect(blockText(items[1]!.children)).toBe("two\ntwo.a\ntwo.b");
  });

  it("parses an ordered list with a nested list (3 spaces) and keeps the start number", () => {
    const [list] = blocks("3. one\n4. two\n   - a\n   - b\n5. three\n   continued");
    expect(list).toMatchObject({ type: "list", ordered: true, start: 3 });
    const items = (list as Extract<Block, { type: "list" }>).items;
    expect(items).toHaveLength(3);
    expect(items[1]!.children[1]).toMatchObject({ type: "list", ordered: false });
    expect(blockText(items[2]!.children)).toBe("three continued");
  });

  it("keeps a list together across blank lines between items and ends it at unindented text", () => {
    const out = blocks("- a\n\n- b\n\nafter");
    expect(out.map((b) => b.type)).toEqual(["list", "paragraph"]);
    expect((out[0] as Extract<Block, { type: "list" }>).items).toHaveLength(2);
  });

  it("starts a new list when the marker type changes", () => {
    expect(blocks("- a\n1. b").map((b) => b.type === "list" && b.ordered)).toEqual([false, true]);
  });

  it("parses a GFM table with alignment, escaped pipes and short rows", () => {
    const [table] = blocks("| A | B | C |\n|:--|:-:|--:|\n| `x` | a \\| b |\n| 1 | 2 | 3 |");
    expect(table).toMatchObject({ type: "table", align: ["left", "center", "right"] });
    const t = table as Extract<Block, { type: "table" }>;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0]![0]).toEqual([{ type: "code", value: "x" }]);
    expect(t.rows[0]![1]).toEqual([{ type: "text", value: "a | b" }]);
    expect(t.rows[0]![2]).toEqual([]);
  });

  it("does not take a pipe line without a delimiter row for a table", () => {
    expect(blocks("a | b\nc | d").map((b) => b.type)).toEqual(["paragraph"]);
  });

  it("turns > **Tip:** / **Note:** / **Warning:** blockquotes into callouts, spanning lines", () => {
    const [tip, note, warning] = blocks(
      "> **Tip:** Use the\n> queue.\n\n> **Note:** A note.\n\n> **Warning:**\n> Careful.\n>\n> - a list",
    );
    expect(tip).toEqual({
      type: "callout",
      kind: "tip",
      label: "Tip",
      children: [{ type: "paragraph", children: [{ type: "text", value: "Use the queue." }] }],
    });
    expect(note).toMatchObject({ type: "callout", kind: "note" });
    expect(warning).toMatchObject({ type: "callout", kind: "warning" });
    expect((warning as Extract<Block, { type: "callout" }>).children.map((b) => b.type)).toEqual(["paragraph", "list"]);
  });

  it("keeps a lazy continuation line in the callout, like GitHub", () => {
    const out = blocks("> **Tip:** Use the\nqueue.\n\nafter");
    expect(out.map((b) => b.type)).toEqual(["callout", "paragraph"]);
    expect(blockText((out[0] as Extract<Block, { type: "callout" }>).children)).toBe("Use the queue.");
  });

  it("reads a code fence with extra info after the language, and ~~~ fences", () => {
    expect(blocks("```bash title\nx\n```")).toEqual([{ type: "code", lang: "bash", value: "x" }]);
    expect(blocks("~~~\n```\n~~~")).toEqual([{ type: "code", lang: "", value: "```" }]);
  });

  it("unescapes an escaped pipe inside a code span in a table cell, and takes a pipeless row", () => {
    const t = blocks("| A | B |\n|---|---|\n| `a \\| b` | c |\nlone")[0] as Extract<Block, { type: "table" }>;
    expect(t.rows[0]![0]).toEqual([{ type: "code", value: "a | b" }]);
    expect(t.rows[1]![0]).toEqual([{ type: "text", value: "lone" }]);
  });

  it("drops the backslash of any escaped ASCII punctuation", () => {
    expect(parseInline("a\\: b\\& c\\<name>")).toEqual([{ type: "text", value: "a: b& c<name>" }]);
  });

  it("keeps any other blockquote a plain blockquote", () => {
    expect(blocks("> **Hint:** no")[0]).toMatchObject({ type: "blockquote" });
    expect(blocks("> plain")[0]).toMatchObject({ type: "blockquote" });
  });

  it("finds links and heading ids anywhere in the tree", () => {
    const tree = blocks(
      "# T\n\n- [a](a.md)\n  - [b](b.md)\n\n> **Note:** [c](#c)\n\n| x |\n|---|\n| [d](https://d.example) |",
    );
    expect(collectLinks(tree)).toEqual(["a.md", "b.md", "#c", "https://d.example"]);
    expect([...headingIds(tree)]).toEqual(["t"]);
  });
});

describe("classifyLink", () => {
  it("maps relative .md links to help pages, README.md to the index", () => {
    expect(classifyLink("clock-wheels.md")).toEqual({ kind: "help", slug: "clock-wheels", hash: "" });
    expect(classifyLink("./clock-wheels.md#editing-a-slot")).toEqual({
      kind: "help",
      slug: "clock-wheels",
      hash: "editing-a-slot",
    });
    expect(classifyLink("README.md")).toEqual({ kind: "help", slug: null, hash: "" });
  });

  it("keeps #anchors in-page and http(s) external", () => {
    expect(classifyLink("#steps")).toEqual({ kind: "anchor", hash: "steps" });
    expect(classifyLink("https://example.com/x?y=1")).toEqual({ kind: "external", href: "https://example.com/x?y=1" });
    expect(classifyLink("HTTP://example.com")).toMatchObject({ kind: "external" });
  });

  it("refuses every other scheme and path", () => {
    for (const href of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<b>",
      "vbscript:x",
      "mailto:a@b.c",
      "//evil.example/x.md",
      "../adr/0001.md",
      "/manage/queue",
      "x.md#a b",
      "https:/x",
    ]) {
      expect(classifyLink(href), href).toEqual({ kind: "refused" });
    }
  });
});

describe("images", () => {
  it("parses an image alone in its paragraph as a figure", () => {
    expect(parseMarkdown("![The **queue** page](images/queue.png)").blocks).toEqual([
      { type: "figure", alt: "The queue page", src: "images/queue.png" },
    ]);
  });

  it("keeps an image inside text as an inline node, and an image link as a link", () => {
    const [p] = parseMarkdown("See ![x](images/a.png) and [![y](images/b.png)](queue.md)").blocks;
    expect(p).toEqual({
      type: "paragraph",
      children: [
        { type: "text", value: "See " },
        { type: "image", alt: "x", src: "images/a.png" },
        { type: "text", value: " and " },
        { type: "link", href: "queue.md", children: [{ type: "image", alt: "y", src: "images/b.png" }] },
      ],
    });
  });

  it("leaves a lone ! and an escaped \\![ as text", () => {
    expect(parseMarkdown("Wow! \\![x](images/a.png)").blocks).toEqual([
      { type: "paragraph", children: [{ type: "text", value: "Wow! !" }, { type: "link", href: "images/a.png", children: [{ type: "text", value: "x" }] }] },
    ]);
  });

  it("accepts only images/<name>.png|jpg|webp", () => {
    expect(classifyImage("images/queue.png")).toBe("queue.png");
    expect(classifyImage("./images/clock-wheel-2.webp")).toBe("clock-wheel-2.webp");
    expect(classifyImage("images/a.jpg")).toBe("a.jpg");
    for (const bad of [
      "images/Queue.png",
      "images/a.svg",
      "images/../secret.png",
      "images/sub/a.png",
      "/images/a.png",
      "https://x.example/a.png",
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "images/a.png?x=1",
    ]) {
      expect(classifyImage(bad)).toBeNull();
    }
  });

  it("collects figures and inline images, and counts alt text as page text", () => {
    const { blocks } = parseMarkdown("![A](images/a.png)\n\n- item ![B](images/b.png)");
    expect(collectImages(blocks)).toEqual([
      { alt: "A", src: "images/a.png", inline: false },
      { alt: "B", src: "images/b.png", inline: true },
    ]);
    expect(blockText(blocks)).toContain("A");
  });
});

