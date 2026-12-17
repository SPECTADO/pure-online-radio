import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BCRYPT_COST, DUMMY_HASH } from "./passwordHash.js";

it("an unknown user costs the same bcrypt work as a real one", async () => {
  expect(bcrypt.getRounds(DUMMY_HASH)).toBe(BCRYPT_COST);
  // A malformed hash would be refused at once, without any work.
  expect(DUMMY_HASH).toMatch(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
  // The seed is another package and cannot import the constant.
  const seed = readFileSync(new URL("../../../../../packages/database/prisma/seed.ts", import.meta.url), "utf8");
  expect(seed).toContain(`bcrypt.hash(password, ${BCRYPT_COST})`);
});
