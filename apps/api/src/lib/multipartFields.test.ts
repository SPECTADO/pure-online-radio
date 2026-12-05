import { describe, expect, it } from "vitest";
import { parseJsonField } from "./multipartFields.js";

describe("parseJsonField", () => {
  it("parses valid JSON", () => {
    expect(parseJsonField("[1]")).toEqual({ ok: true, value: [1] });
  });
  it("reports malformed JSON instead of throwing", () => {
    expect(parseJsonField("{nope")).toEqual({ ok: false });
    expect(parseJsonField(undefined)).toEqual({ ok: false });
  });
});
