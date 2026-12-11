import { describe, expect, it } from "vitest";
import { formSnapshot } from "./formDirty";

describe("formSnapshot", () => {
  it("is equal for equal values and differs when a field changes", () => {
    expect(formSnapshot({ title: "A", ids: ["1"] })).toBe(formSnapshot({ title: "A", ids: ["1"] }));
    expect(formSnapshot({ title: "A", ids: ["1"] })).not.toBe(formSnapshot({ title: "A ", ids: ["1"] }));
    expect(formSnapshot({ title: "A", ids: ["1"] })).not.toBe(formSnapshot({ title: "A", ids: ["1", "2"] }));
  });

  it("tells a picked file from none and one file from another", () => {
    const a = new File(["x"], "a.mp3", { lastModified: 1 });
    const b = new File(["xy"], "b.mp3", { lastModified: 1 });
    expect(formSnapshot({ file: null })).not.toBe(formSnapshot({ file: a }));
    expect(formSnapshot({ file: a })).not.toBe(formSnapshot({ file: b }));
    expect(formSnapshot({ files: [a] })).toBe(formSnapshot({ files: [a] }));
  });
});
