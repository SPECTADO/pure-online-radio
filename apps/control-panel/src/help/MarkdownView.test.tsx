// Server-rendered like the other *.test.tsx: what the help renderer turns each construct into.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Markdown } from "./MarkdownView";
import { parseMarkdown } from "./markdown";

const bundled: Record<string, string> = { "queue.png": "/manage/assets/queue-abc123.png" };
const render = (src: string) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <Markdown blocks={parseMarkdown(src).blocks} currentPath="/help/queue" imageUrl={(f) => bundled[f]} />
    </MemoryRouter>,
  );

describe("Markdown", () => {
  it("renders headings with their ids", () => {
    const html = render("# Title\n\n## A section\n\n## A section");
    expect(html).toMatch(/<h1 id="title"[^>]*>Title<\/h1>/);
    expect(html).toMatch(/<h2 id="a-section"/);
    expect(html).toMatch(/<h2 id="a-section-1"/);
  });

  it("renders inline formatting", () => {
    const html = render("**b** *i* `c`");
    expect(html).toMatch(/<strong[^>]*>b<\/strong>/);
    expect(html).toContain("<em>i</em>");
    expect(html).toMatch(/<code[^>]*>c<\/code>/);
  });

  it("shows raw HTML as text", () => {
    const html = render('<script>alert(1)</script> <img src=x onerror="alert(1)">');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("turns help, anchor and external links into the right kind of link", () => {
    const html = render("[a](clock-wheels.md) [b](clock-wheels.md#editing-a-slot) [c](#here) [d](README.md) [e](https://x.example)");
    expect(html).toContain('href="/help/clock-wheels"');
    expect(html).toContain('href="/help/clock-wheels#editing-a-slot"');
    expect(html).toContain('href="/help/queue#here"');
    expect(html).toContain('href="/help"');
    expect(html).toMatch(/<a href="https:\/\/x.example" target="_blank" rel="noopener noreferrer"/);
  });

  it("renders refused links as plain text", () => {
    const html = render("[click](javascript:alert(1)) [d](data:text/html,x) [m](mailto:a@b.c)");
    expect(html).not.toContain("href");
    expect(html).toContain("<span>click</span>");
  });

  it("renders lists, nested lists and the start number", () => {
    const html = render("2. one\n3. two\n   - a\n\n- x");
    expect(html).toMatch(/<ol start="2"[^>]*><li[^>]*><p[^>]*>one<\/p><\/li><li[^>]*><p[^>]*>two<\/p><ul/);
    expect(html).toMatch(/<\/ol><ul[^>]*><li[^>]*><p[^>]*>x<\/p><\/li><\/ul>/);
  });

  it("renders tables with alignment", () => {
    const html = render("| A | B |\n|---|--:|\n| 1 | 2 |");
    expect(html).toMatch(/<th class="[^"]*text-left">A<\/th>/);
    expect(html).toMatch(/<td class="[^"]*text-right">2<\/td>/);
  });

  it("renders code blocks verbatim and rules", () => {
    const html = render("```\n<b>&x\n```\n\n---");
    expect(html).toContain("<pre");
    expect(html).toContain("&lt;b&gt;&amp;x");
    expect(html).toContain("<hr");
  });

  it("styles callouts by their kind and lifts the label out", () => {
    const tip = render("> **Tip:** Use it.");
    expect(tip).toMatch(/<aside class="[^"]*emerald[^"]*"><p class="[^"]*">Tip<\/p><p[^>]*>Use it.<\/p><\/aside>/);
    expect(render("> **Warning:** Careful.")).toMatch(/<aside class="[^"]*amber/);
    expect(render("> **Note:** Hm.")).toMatch(/<aside class="[^"]*sky/);
    expect(render("> quoted")).toContain("<blockquote");
  });

  it("renders a screenshot as a figure that links to the full-size image", () => {
    const html = render("![The queue page](images/queue.png)");
    expect(html).toContain("<figure");
    expect(html).toMatch(/<img src="\/manage\/assets\/queue-abc123\.png" alt="The queue page" loading="lazy" decoding="async"/);
    expect(html).toMatch(/<a href="\/manage\/assets\/queue-abc123\.png" target="_blank" rel="noopener noreferrer"/);
    expect(html).toContain("<figcaption");
  });

  it("never makes an <img> from an unknown, foreign or inline image: the alt text stands in", () => {
    const html = render(
      "![Not bundled](images/missing.png)\n\n![Foreign](https://evil.example/x.png)\n\n![Data](data:image/png;base64,AAAA)\n\nText ![Inline](images/queue.png) here.",
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("Not bundled");
    expect(html).toContain("Foreign");
    expect(html).toContain("Text Inline here.");
  });
});
