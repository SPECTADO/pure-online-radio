import { Router } from "express";
import { prisma, type Prisma } from "@spectado/database";
import { AuditQuerySchema, type AuditEventDTO, type AuditPageDTO } from "@spectado/shared-types";
import { allow } from "../../middleware/routeAccess.js";

/** `GET /audit` (audit.view): the generic audit log, newest first, paged. See lib/audit.ts for what is written. */
export const auditRoutes = Router();

auditRoutes.get("/", allow("audit.view"), async (req, res, next) => {
  const parsed = AuditQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", issues: parsed.error.issues });
    return;
  }
  const { userId, action, from, to, page, pageSize } = parsed.data;
  const where: Prisma.AuditEventWhereInput = {
    ...(userId ? { userId } : {}),
    ...(action ? { action: action.endsWith(".") ? { startsWith: action } : action } : {}),
    ...(from || to
      ? { createdAt: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) } }
      : {}),
  };
  try {
    const [total, rows] = await Promise.all([
      prisma.auditEvent.count({ where }),
      prisma.auditEvent.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: { select: { username: true, displayName: true } } },
      }),
    ]);
    const items: AuditEventDTO[] = rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      userId: row.userId,
      username: row.user?.username ?? null,
      displayName: row.user?.displayName ?? null,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      meta: row.meta && typeof row.meta === "object" && !Array.isArray(row.meta) ? (row.meta as Record<string, unknown>) : {},
    }));
    const body: AuditPageDTO = { items, total, page, pageSize };
    res.json(body);
  } catch (err) {
    next(err);
  }
});
