import { describe, expect, it } from "vitest";
import { publicSongCoverArtUrl } from "./publicCoverArt.js";

describe("publicSongCoverArtUrl", () => {
  it("points at the public route, not the login-only library route", () => {
    expect(publicSongCoverArtUrl("abc123")).toBe("/public/songs/abc123/cover-art");
    expect(publicSongCoverArtUrl("abc123")).not.toMatch(/^\/library\//);
  });

  it("encodes the id", () => {
    expect(publicSongCoverArtUrl("a/b")).toBe("/public/songs/a%2Fb/cover-art");
  });
});
