import * as fs from "node:fs";
import * as path from "node:path";
import type { Logger } from "../util/logger.js";

/**
 * The file the container healthcheck reads (docker-compose.prod.yml, deploy/docker-compose.yml: modified within the
 * last minute). The encoder rewrites it on every heartbeat tick while HealthMonitor.isContainerHealthy() -- with
 * HLS, Icecast, both or no output, and also with a refused output -- and stops rewriting it when a running output is
 * not on air, an enabled output failed to start, or the event loop hangs. docker/entrypoint.sh removes it at container
 * start, so a file from a previous run vouches for nothing.
 */
export class HealthFile {
  private warned = false;

  constructor(
    private readonly file: string,
    private readonly logger: Logger,
  ) {}

  touch(now: Date = new Date()): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${now.toISOString()}\n`);
      this.warned = false;
    } catch (err) {
      if (this.warned) return;
      this.warned = true;
      this.logger.warn({ err, file: this.file }, "could not write the health file (container healthcheck)");
    }
  }
}
