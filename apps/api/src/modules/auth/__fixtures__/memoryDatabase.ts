/**
 * The part of the Prisma client the login and account-security routes use, on arrays. Conditional updates are evaluated
 * and applied without a pause, as Postgres does for one statement; transactions run one after another and roll back
 * when they throw. That is stricter than Postgres, so `transactions` records the isolation level each one asked for (a
 * test cannot see a lost race here), and `conflicts` makes the next ones fail the way Postgres does at COMMIT.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
type Where = Record<string, unknown>;

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([field, want]) => {
    if (want === undefined) return true;
    if (field === "OR") return (want as Where[]).some((one) => matches(row, one));
    const value = row[field] ?? null;
    if (want !== null && typeof want === "object" && !(want instanceof Date)) {
      const { gt, lt, ...rest } = want as { gt?: number | Date; lt?: number | Date };
      if (Object.keys(rest).length > 0) throw new Error(`unsupported condition on ${field}`);
      // SQL: a comparison with NULL is never true.
      return value !== null && (gt === undefined || value > gt) && (lt === undefined || value < lt);
    }
    return value === want;
  });
}

function table(rows: Row[], prefix: string, defaults: () => Row) {
  let next = 1;
  const apply = (row: Row, data: Row) => {
    for (const [field, value] of Object.entries(data)) {
      row[field] = value !== null && typeof value === "object" && "increment" in value ? row[field] + value.increment : value;
    }
    return { ...row };
  };
  const insert = (data: Row) => {
    const row = { id: `${prefix}${next++}`, createdAt: new Date(), ...defaults(), ...data };
    rows.push(row);
    return { ...row };
  };
  const find = (where?: Where) => rows.filter((row) => matches(row, where));
  return {
    findUnique: async ({ where }: { where: Where }) => find(where).map((row) => ({ ...row }))[0] ?? null,
    findFirst: async ({ where }: { where?: Where } = {}) => find(where).map((row) => ({ ...row }))[0] ?? null,
    findMany: async ({ where }: { where?: Where } = {}) => find(where).map((row) => ({ ...row })),
    count: async ({ where }: { where?: Where } = {}) => find(where).length,
    create: async ({ data }: { data: Row }) => insert(data),
    createMany: async ({ data }: { data: Row[] }) => ({ count: data.map(insert).length }),
    update: async ({ where, data }: { where: Where; data: Row }) => {
      const [row] = find(where);
      if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
      return apply(row, data);
    },
    updateMany: async ({ where, data }: { where?: Where; data: Row }) => ({
      count: find(where).map((row) => apply(row, data)).length,
    }),
    deleteMany: async ({ where }: { where?: Where } = {}) => {
      const gone = new Set(find(where));
      rows.splice(0, rows.length, ...rows.filter((row) => !gone.has(row)));
      return { count: gone.size };
    },
  };
}

export function createMemoryDatabase() {
  const rows = {
    user: [] as Row[],
    passkey: [] as Row[],
    recoveryCode: [] as Row[],
    trustedDevice: [] as Row[],
    stationSettings: [] as Row[],
    auditEvent: [] as Row[],
  };
  const transactions = { isolation: [] as unknown[], conflicts: 0 };
  let last: Promise<unknown> = Promise.resolve();
  const prisma = {
    user: table(rows.user, "user", () => ({})),
    passkey: table(rows.passkey, "pk", () => ({ lastUsedAt: null })),
    recoveryCode: table(rows.recoveryCode, "rc", () => ({ usedAt: null })),
    trustedDevice: table(rows.trustedDevice, "td", () => ({ lastUsedAt: null })),
    stationSettings: table(rows.stationSettings, "st", () => ({})),
    auditEvent: table(rows.auditEvent, "ev", () => ({})),
    $transaction: (
      run: (tx: unknown) => Promise<unknown>,
      options?: { isolationLevel?: unknown },
    ): Promise<unknown> => {
      transactions.isolation.push(options?.isolationLevel);
      const result = last.then(async () => {
        const before = Object.entries(rows).map(([name, list]) => [name, list.map((row) => ({ ...row }))] as const);
        try {
          const value = await run(prisma);
          if (transactions.conflicts > 0) {
            transactions.conflicts--;
            const cause = { kind: "TransactionWriteConflict", originalCode: "40001" };
            throw Object.assign(new Error("conflict at COMMIT", { cause }), { name: "DriverAdapterError" });
          }
          return value;
        } catch (err) {
          for (const [name, list] of before) rows[name as keyof typeof rows].splice(0, Infinity, ...list);
          throw err;
        }
      });
      last = result.catch(() => undefined);
      return result;
    },
  };
  return { prisma, rows, transactions };
}
