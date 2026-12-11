// The help reader, server-rendered with fixture pages in place of docs/help.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("./content", async () => {
  const { parseMarkdown, blockText } = await import("./markdown");
  const page = (slug: string | null, section: string | null, src: string) => {
    const { blocks, title } = parseMarkdown(src);
    return { slug, section, blocks, title: title ?? "", text: blockText(blocks) };
  };
  const index = page(null, null, "# Help contents\n\nAll pages.");
  const first = page("getting-started", "Basics", "# Getting started\n\nHello <b>there</b>.");
  const second = page("queue", "On air", "# The queue\n\nWhat plays next.");
  return {
    helpImageUrl: () => undefined,
    helpContent: {
      index,
      pages: [first, second],
      sections: [
        { section: "Basics", pages: [first] },
        { section: "On air", pages: [second] },
      ],
    },
  };
});

const { HelpView } = await import("./HelpView");

const render = (path: string) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/help" element={<HelpView />} />
        <Route path="/help/:slug" element={<HelpView />} />
      </Routes>
    </MemoryRouter>,
  );

describe("HelpView", () => {
  it("shows the contents page at /help with the nav grouped by section", () => {
    const html = render("/help");
    expect(html).toContain("Help contents");
    expect(html).toMatch(/Basics<\/p><ul[^>]*><li><a[^>]*href="\/help\/getting-started"[^>]*>Getting started/);
    expect(html).toContain('href="/"');
    expect(html).toMatch(/rel="next"[^>]*>.*Getting started/);
  });

  it("shows a page with previous and next links", () => {
    const html = render("/help/getting-started");
    expect(html).toContain("Hello &lt;b&gt;there&lt;/b&gt;.");
    expect(html).toMatch(/<a rel="prev"[^>]*href="\/help"/);
    expect(html).toMatch(/<a rel="next"[^>]*href="\/help\/queue"/);
  });

  it("shows a not-found message for an unknown slug", () => {
    const html = render("/help/nope");
    expect(html).toContain("Page not found");
    expect(html).toContain("nope");
  });
});
