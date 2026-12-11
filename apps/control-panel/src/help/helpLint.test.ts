// The help content lint, exercised on fixtures (the real pages are checked by helpContent.test.ts).
import { describe, expect, it } from "vitest";
import { byFileName } from "./content";
import { lintHelpPages } from "./helpLint";

// import.meta.glob options must be literals (Vite reads them at build time).
const fixtures = {
  good: byFileName(import.meta.glob<string>("./__fixtures__/good/*.md", { query: "?raw", import: "default", eager: true })),
  bad: byFileName(import.meta.glob<string>("./__fixtures__/bad/*.md", { query: "?raw", import: "default", eager: true })),
};
const readDir = (dir: keyof typeof fixtures) => fixtures[dir];

describe("lintHelpPages", () => {
  it("accepts pages that keep to the contract", () => {
    expect(lintHelpPages(readDir("good"), ["alpha", "beta"])).toEqual([]);
  });

  it("reports every broken rule", () => {
    const errors = lintHelpPages(readDir("bad"), ["alpha", "beta"]);
    expect(errors).toEqual(
      expect.arrayContaining([
        "beta.md: in manifest.ts but the file is missing",
        "extra.md: not in manifest.ts",
        'alpha.md: must start with a "# Title" line',
        'alpha.md: link "gamma.md": gamma.md does not exist',
        'alpha.md: link "alpha.md#nope": no heading #nope in alpha.md',
        'alpha.md: link "#also-nope": no heading #also-nope on this page',
        'alpha.md: link "javascript:alert(1" is not a help page (x.md), an #anchor or an http(s) URL',
        'alpha.md: link "../adr/0001.md" is not a help page (x.md), an #anchor or an http(s) URL',
        'alpha.md: image "shot.png" must be images/<name>.png, .jpg or .webp (lowercase letters, digits, -)',
        "alpha.md: line 10: only ## to #### headings are supported",
        "alpha.md: line 12: raw HTML is not supported (write \\<name> or `<name>` for a placeholder)",
        "alpha.md: a blockquote must be a callout (> **Tip:**, > **Note:** or > **Warning:**)",
        "alpha.md: lists may nest only one level",
        'alpha.md: line 20: put a blank line before "---" (GitHub reads it as a heading underline)',
        "README.md: does not link beta.md",
      ]),
    );
  });

  it("reports syntax GitHub renders but the panel does not", () => {
    const files = {
      "README.md": "# Help\n\n- [Alpha](alpha.md)\n",
      "alpha.md": "# Alpha\n\nSee <https://example.com>, _this_ and __that__; snake_case_name and `_code_` are fine.\n",
    };
    expect(lintHelpPages(files, ["alpha"])).toEqual([
      "alpha.md: line 3: <url> autolinks are not supported (write [text](url))",
      "alpha.md: line 3: use * for italic and ** for bold, not _",
    ]);
  });

  it("checks images: contract path, existing file, alt text, alone in a paragraph, unused files", () => {
    const files = {
      "README.md": "# Help\n\n- [Alpha](alpha.md)\n",
      "alpha.md": [
        "# Alpha",
        "",
        "![The queue](images/queue.png)",
        "",
        "![](images/dashboard.png)",
        "",
        "![Missing](images/missing.png)",
        "",
        "![Foreign](https://evil.example/x.png)",
        "",
        "Text with ![Inline](images/queue.png) in it.",
        "",
      ].join("\n"),
    };
    expect(lintHelpPages(files, ["alpha"], ["queue.png", "dashboard.png", "unused.png"])).toEqual([
      'alpha.md: image "images/dashboard.png" needs alt text (![What it shows](images/dashboard.png))',
      'alpha.md: image "images/missing.png": docs/help/images/missing.png does not exist',
      'alpha.md: image "https://evil.example/x.png" must be images/<name>.png, .jpg or .webp (lowercase letters, digits, -)',
      'alpha.md: image "images/queue.png" must stand alone in its own paragraph',
      "images/unused.png: not used by any page",
    ]);
  });

  it("accepts a page whose images all exist and are used", () => {
    const files = { "README.md": "# Help\n\n- [Alpha](alpha.md)\n", "alpha.md": "# Alpha\n\n![The queue](images/queue.png)\n" };
    expect(lintHelpPages(files, ["alpha"], ["queue.png"])).toEqual([]);
  });

  it("reports a missing README.md", () => {
    expect(lintHelpPages({ "alpha.md": "# Alpha\n" }, ["alpha"])).toContain("README.md (the contents page) is missing");
  });
});
