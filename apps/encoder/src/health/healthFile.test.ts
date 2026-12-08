import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { capturingLogger } from "../__tests__/helpers.js";
import { HealthFile } from "./healthFile.js";

describe("HealthFile", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "health-file-"));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes the time into the file, creating its directory", () => {
    const file = path.join(dir, "run", "healthy");
    new HealthFile(file, capturingLogger().logger).touch(new Date("2026-12-08T12:00:00.000Z"));
    expect(fs.readFileSync(file, "utf8")).toBe("2026-12-08T12:00:00.000Z\n");
  });

  it("warns once, not on every tick, when it cannot write", () => {
    const blocker = path.join(dir, "not-a-dir");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(blocker, "x");
    const { logger, lines } = capturingLogger();
    const health = new HealthFile(path.join(blocker, "healthy"), logger);
    health.touch();
    health.touch();
    expect(lines.filter((line) => line.includes("could not write the health file"))).toHaveLength(1);
  });
});
