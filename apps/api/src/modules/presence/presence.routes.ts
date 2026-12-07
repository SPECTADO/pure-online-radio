import { Router } from "express";
import { PresenceHeartbeatRequestSchema, PresenceTabIdSchema } from "@spectado/shared-types";
import { authOnly } from "../../middleware/routeAccess.js";
import {
  buildPresenceSnapshot,
  confirmHeartbeatSession,
  PresenceTabLimitError,
  publishPresenceIfChanged,
  recordHeartbeat,
  removeTab,
} from "./presenceStore.js";

/**
 * Presence (brief §3): auth-only for every logged-in user (amendment 9). requireAuth re-reads the user on each
 * request, so a deactivated or logged-out-everywhere user's heartbeats stop counting at once (401) and their tabs
 * expire. Not audited (authOnly guards don't run the audit hook): heartbeats are not changes.
 */
export const presenceRoutes = Router();

/** The current snapshot (the panel loads it on start and after a NATS reconnect). */
presenceRoutes.get("/", authOnly(), async (_req, res, next) => {
  try {
    res.json(await buildPresenceSnapshot());
  } catch (err) {
    next(err);
  }
});

/** A panel tab is alive; `micReady` is that tab's Mic ready hold (display only). */
presenceRoutes.post("/heartbeat", authOnly(), async (req, res, next) => {
  const parsed = PresenceHeartbeatRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid heartbeat", issues: parsed.error.issues });
    return;
  }
  const user = req.user!;
  try {
    const changed = await recordHeartbeat(user.id, parsed.data.tabId, parsed.data.micReady);
    // Revoked between requireAuth and the write above (role change, password reset, log out everywhere,
    // deactivation): the tab was removed again (a snapshot published in between may have shown it, so publish the
    // correction now rather than at the next sweep); answer like requireAuth would have.
    if (!(await confirmHeartbeatSession(user.id, parsed.data.tabId, user.sessionVersion))) {
      await publishPresenceIfChanged();
      res.status(401).json({ error: "session revoked or user no longer active" });
      return;
    }
    // A new tab or a Mic ready change is published now; plain refreshes wait for nothing.
    if (changed) await publishPresenceIfChanged();
    res.status(204).end();
  } catch (err) {
    if (err instanceof PresenceTabLimitError) {
      res.status(429).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/** The tab is closing (pagehide, sent with `keepalive`) or logging out. */
presenceRoutes.delete("/:tabId", authOnly(), async (req, res, next) => {
  const tabId = PresenceTabIdSchema.safeParse(req.params.tabId);
  if (!tabId.success) {
    res.status(400).json({ error: "invalid tabId" });
    return;
  }
  try {
    if (await removeTab(req.user!.id, tabId.data)) await publishPresenceIfChanged();
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
