import { prisma, type Prisma } from "@spectado/database";

type TxClient = Prisma.TransactionClient;

/**
 * "Transaction failed due to a write conflict or a deadlock" -- retry the whole transaction. Prisma reports it as P2034
 * only when a statement fails. Postgres may also find the conflict at COMMIT, and then the driver adapter's own error
 * comes through unmapped; nothing was committed in either case.
 */
export function isSerializationFailure(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { code, name, cause } = err as { code?: unknown; name?: unknown; cause?: { kind?: unknown } | null };
  return code === "P2034" || (name === "DriverAdapterError" && cause?.kind === "TransactionWriteConflict");
}

/**
 * Runs `fn` in a SERIALIZABLE transaction, retrying up to `attempts` times on a serialization failure
 * (isSerializationFailure). Used where a check spans rows another request may change at the same moment -- e.g. "at least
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
