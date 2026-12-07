import { prisma, type Prisma } from "@spectado/database";

type TxClient = Prisma.TransactionClient;

/** Prisma's "transaction failed due to a write conflict or a deadlock" -- retry the whole transaction. */
export function isSerializationFailure(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { code?: unknown }).code === "P2034";
}

/**
 * Runs `fn` in a SERIALIZABLE transaction, retrying up to `attempts` times on a serialization failure
 * (P2034). Used where a check spans rows another request may change at the same moment -- e.g. "at least
 * one active ADMIN must remain" when two admins demote each other concurrently.
 */
export async function inSerializableTransaction<T>(fn: (tx: TxClient) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: "Serializable" });
    } catch (err) {
      if (attempt >= attempts || !isSerializationFailure(err)) throw err;
    }
  }
}
