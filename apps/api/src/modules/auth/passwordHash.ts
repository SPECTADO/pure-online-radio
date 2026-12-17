import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

/** The bcrypt cost of every stored password (packages/database/prisma/seed.ts uses the same number for the admin). */
export const BCRYPT_COST = 12;

/**
 * Hash of a random string nobody knows, compared against when the user is unknown, so that the response time does not
 * reveal which usernames exist. Made at start with the cost of the real hashes, so the two can never differ.
 */
export const DUMMY_HASH = bcrypt.hashSync(randomBytes(32).toString("base64url"), BCRYPT_COST);
