// Lints the real help pages in docs/help/ (repo root): they must render in the panel and on GitHub alike, and
// match manifest.ts. See helpLint.ts for the rules. The files come in through the same import.meta.glob the panel
// uses (the panel's tsconfig has no Node types).
import { describe, expect, it } from "vitest";
import { lintHelpPages } from "./helpLint";
import { helpImages, helpSources } from "./content";

describe("docs/help", () => {
  it("keeps to the help page contract", () => {
    expect(lintHelpPages(helpSources, undefined, Object.keys(helpImages))).toEqual([]);
  });
});
