import { beforeEach, describe, expect, it, vi } from "vitest";

const $transaction = vi.hoisted(() => vi.fn());
vi.mock("@spectado/database", () => ({ prisma: { $transaction } }));
const { inSerializableTransaction } = await import("./serializable.js");

/** What Prisma throws when a statement fails, and what comes through unmapped when COMMIT does. */
const atStatement = () => Object.assign(new Error("write conflict"), { code: "P2034" });
const atCommit = (kind = "TransactionWriteConflict") =>
  Object.assign(new Error(kind, { cause: { kind, originalCode: "40001" } }), { name: "DriverAdapterError" });

beforeEach(() => {
  $transaction.mockReset();
});

describe("inSerializableTransaction", () => {
  it.each([
    ["a statement", atStatement],
    ["COMMIT", atCommit],
  ])("retries a conflict reported at %s", async (_where, conflict) => {
    $transaction.mockRejectedValueOnce(conflict()).mockResolvedValueOnce("done");
    expect(await inSerializableTransaction(async () => "done")).toBe("done");
    expect($transaction).toHaveBeenCalledTimes(2);
    expect($transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  });

  it("gives up after three conflicts, and never retries another error", async () => {
    $transaction.mockImplementation(async () => Promise.reject(atCommit()));
    await expect(inSerializableTransaction(async () => 1)).rejects.toThrow("TransactionWriteConflict");
    expect($transaction).toHaveBeenCalledTimes(3);
    for (const other of [atCommit("ConnectionClosed"), new Error("boom", { cause: { kind: "TransactionWriteConflict" } })]) {
      $transaction.mockReset().mockRejectedValue(other);
      await expect(inSerializableTransaction(async () => 1)).rejects.toBe(other);
      expect($transaction).toHaveBeenCalledTimes(1);
    }
  });
});
