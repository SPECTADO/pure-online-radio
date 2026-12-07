import { open, stat, type FileHandle } from "node:fs/promises";

/**
 * Follows Caddy's rolling playlist log file (ADR-0020) the way `tail -F` does, by polling: read whatever was
 * appended since the last poll, split it into lines, and survive the file being rolled or truncated underneath.
 *
 * - **Start mid-file:** the first time the file is found it is read from its END (older lines are history from
 *   before this process started, and a listener re-fetches its playlist every few seconds anyway). A file that
 *   only appears later, or a new file after a roll, is read from its start.
 * - **Roll** (Caddy renames the file to a backup name and creates a new one at the same path): detected by the
 *   path pointing at a different inode. The old handle is drained to its end first (Caddy closed it before the
 *   rename, so nothing more arrives there), then the new file is followed from offset 0. While the path is briefly
 *   missing between the rename and the re-create, the old handle is kept.
 * - **Truncation** (the file is shorter than the read position): reading restarts at offset 0.
 * - **Bounds:** at most `maxBytesPerPoll` per poll (the rest is read on the next one, so a burst can't stall the
 *   event loop), and a line longer than `maxLineBytes` is dropped rather than buffered.
 *
 * No timers here: the caller drives `poll()`, so it is tested directly against real files.
 */

const NEWLINE = 0x0a;

export interface LogTailerOptions {
  path: string;
  onLine: (line: string) => void;
  /** Bytes read per poll at most (default 4 MiB). */
  maxBytesPerPoll?: number;
  /** Longer lines are dropped (default 64 KiB). Caddy's playlist lines are well under 1 KiB. */
  maxLineBytes?: number;
  /** Read chunk size (default 256 KiB). */
  chunkBytes?: number;
}

export class LogFileTailer {
  private readonly path: string;
  private readonly onLine: (line: string) => void;
  private readonly maxBytesPerPoll: number;
  private readonly maxLineBytes: number;
  private readonly chunk: Buffer;
  private handle: FileHandle | null = null;
  private ino = -1;
  private dev = -1;
  private pos = 0;
  /** Bytes of an unfinished line from the previous read. */
  private carry: Buffer[] = [];
  private carryBytes = 0;
  /** Inside a line that grew past maxLineBytes: skip until its newline. */
  private discarding = false;
  /** The very first open seeks to the end of an existing file. */
  private firstOpen = true;

  constructor(options: LogTailerOptions) {
    this.path = options.path;
    this.onLine = options.onLine;
    this.maxBytesPerPoll = options.maxBytesPerPoll ?? 4 * 1024 * 1024;
    this.maxLineBytes = options.maxLineBytes ?? 64 * 1024;
    this.chunk = Buffer.allocUnsafe(options.chunkBytes ?? 256 * 1024);
  }

  /** True while a log file is open (the collector is actually following one). */
  isFollowing(): boolean {
    return this.handle !== null;
  }

  /** Reads everything new. Throws only on unexpected I/O errors (after closing the handle, so the next poll
   * starts clean); a missing file is not an error. */
  async poll(): Promise<void> {
    try {
      await this.pollInner();
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  private async pollInner(): Promise<void> {
    if (!this.handle && !(await this.openCurrent())) return;
    let budget = this.maxBytesPerPoll;

    budget -= await this.drain(budget);
    if (budget <= 0) return; // more to read; continue next poll before looking at rolls

    const own = await this.handle!.stat();
    if (own.size < this.pos) {
      // Truncated in place: start over from its beginning.
      this.pos = 0;
      this.resetLine();
      budget -= await this.drain(budget);
      if (budget <= 0) return;
    }

    let current;
    try {
      current = await stat(this.path);
    } catch {
      return; // Mid-roll (renamed, not yet re-created) or gone: keep the handle we have.
    }
    if (current.ino === this.ino && current.dev === this.dev) return;

    // Rolled: the old file is complete; drain it, then follow the new one from the start.
    budget -= await this.drain(budget);
    if (budget <= 0) return;
    await this.close();
    if (await this.openCurrent()) await this.drain(budget);
  }

  /** Opens the file at `path`. Returns false when it doesn't exist (yet). */
  private async openCurrent(): Promise<boolean> {
    const fromEnd = this.firstOpen;
    this.firstOpen = false;
    let handle: FileHandle;
    try {
      handle = await open(this.path, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
    const st = await handle.stat();
    this.handle = handle;
    this.ino = st.ino;
    this.dev = st.dev;
    this.pos = fromEnd ? st.size : 0;
    this.resetLine();
    return true;
  }

  /** Reads from `pos` until EOF or `budget` bytes; returns the bytes read. */
  private async drain(budget: number): Promise<number> {
    let total = 0;
    while (total < budget) {
      const want = Math.min(this.chunk.length, budget - total);
      const { bytesRead } = await this.handle!.read(this.chunk, 0, want, this.pos);
      if (bytesRead === 0) break;
      this.pos += bytesRead;
      total += bytesRead;
      this.feed(this.chunk.subarray(0, bytesRead));
    }
    return total;
  }

  private feed(data: Buffer): void {
    let start = 0;
    for (;;) {
      const nl = data.indexOf(NEWLINE, start);
      if (nl === -1) break;
      const piece = data.subarray(start, nl);
      if (this.discarding) {
        this.discarding = false;
      } else if (this.carryBytes + piece.length <= this.maxLineBytes) {
        const line = this.carryBytes === 0 ? piece : Buffer.concat([...this.carry, piece]);
        if (line.length > 0) this.onLine(line.toString("utf8"));
      }
      this.resetCarry();
      start = nl + 1;
    }
    if (start < data.length && !this.discarding) {
      const rest = data.subarray(start);
      if (this.carryBytes + rest.length > this.maxLineBytes) {
        this.resetCarry();
        this.discarding = true;
      } else {
        // Copy: `data` is the reused read buffer.
        this.carry.push(Buffer.from(rest));
        this.carryBytes += rest.length;
      }
    }
  }

  private resetCarry(): void {
    this.carry = [];
    this.carryBytes = 0;
  }

  private resetLine(): void {
    this.resetCarry();
    this.discarding = false;
  }

  async close(): Promise<void> {
    const handle = this.handle;
    this.handle = null;
    this.resetLine();
    if (handle) await handle.close().catch(() => undefined);
  }
}
