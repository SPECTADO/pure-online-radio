import { describe, expect, it } from "vitest";
import { resolveLanguage } from "./i18n";

describe("resolveLanguage", () => {
  const available = ["en", "cs"];

  it("takes the first browser language we have a translation for", () => {
    expect(resolveLanguage(["de-DE", "cs-CZ", "en"], "en", null, available)).toBe("cs");
    expect(resolveLanguage(["en-GB"], "cs", null, available)).toBe("en");
  });

  it("falls back to the station's default language, then to English", () => {
    expect(resolveLanguage(["de", "fr"], "cs", null, available)).toBe("cs");
    expect(resolveLanguage(["de"], "pl", null, available)).toBe("en");
    expect(resolveLanguage([], null, null, available)).toBe("en");
  });

  it("a language forced on the element wins when we have it", () => {
    expect(resolveLanguage(["en"], "en", "cs", available)).toBe("cs");
    expect(resolveLanguage(["cs"], "en", "de", available)).toBe("cs");
  });

  it("with English only, every browser gets English", () => {
    expect(resolveLanguage(["cs-CZ", "sk"])).toBe("en");
  });
});
