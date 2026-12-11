import { describe, expect, it } from "vitest";
import { embedSnippet, popupSnippet } from "./playerSnippets";

describe("embedSnippet", () => {
  it("is one module script from the station and the player's tag", () => {
    expect(embedSnippet("https://radio.example.com", "bar")).toBe(
      '<script type="module" src="https://radio.example.com/embed/player.js"></script>\n<spectado-player></spectado-player>',
    );
    expect(embedSnippet("https://radio.example.com/", "window")).toContain('<spectado-player layout="window"></spectado-player>');
  });
});

describe("popupSnippet", () => {
  it("is a self-contained link that opens the player page in a window of the chosen size", () => {
    expect(popupSnippet("https://radio.example.com", "tall", "Listen")).toBe(
      `<a href="https://radio.example.com/" target="spectado-player" onclick="window.open(this.href,'spectado-player','popup,width=400,height=760');return false">Listen</a>`,
    );
    expect(popupSnippet("https://radio.example.com", "wide", "Listen")).toContain("width=880,height=440");
  });

  it("escapes the link text and falls back to a default one", () => {
    expect(popupSnippet("https://r.example", "tall", '<b>"Hi" & bye</b>')).toContain(
      ">&lt;b&gt;&quot;Hi&quot; &amp; bye&lt;/b&gt;</a>",
    );
    expect(popupSnippet("https://r.example", "tall", "  ")).toContain(">Listen live</a>");
  });
});
