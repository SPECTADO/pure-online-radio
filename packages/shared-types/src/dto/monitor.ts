import { z } from "zod";
import { MonitorStateSchema } from "../nats/monitor.js";

/**
 * GET /status/monitor (MANAGER/ADMIN) -- the api's cached copy of the latest `radio.encoder.status.monitor`.
 * `state`/`receivedAt` are null until the first message arrives. `serverTime` is the api's clock at response time,
 * for the panel's clock-offset estimate (api and encoder share a host clock).
 */
export const MonitorSnapshotResponseSchema = z.object({
  serverTime: z.string().datetime(),
  state: MonitorStateSchema.nullable(),
  receivedAt: z.string().datetime().nullable(),
});
export type MonitorSnapshotResponseDTO = z.infer<typeof MonitorSnapshotResponseSchema>;
