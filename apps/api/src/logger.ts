import pino from "pino";
import { config } from "./config/env.js";

/** Process-wide pino instance. `pino-http` (in app.ts) wraps this same logger for per-request logs. */
export const logger = pino({
  level: config.isProduction ? "info" : "debug",
  // pino-http's default serializers log every request/response header. Without this, each encoder
  // callback logged ENCODER_CALLBACK_TOKEN (Authorization: Bearer ...) and each browser request its
  // JWT access/refresh cookies.
  redact: {
    paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
    censor: "[redacted]",
  },
});
