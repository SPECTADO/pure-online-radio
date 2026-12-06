import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

const warn = vi.fn();
vi.mock("../logger.js", () => ({ logger: { info: vi.fn(), warn: (...a: unknown[]) => warn(...a), error: vi.fn(), debug: vi.fn() } }));
vi.mock("./storage.js", () => ({ getObjectStream: vi.fn() }));

const { pipeObjectToResponse } = await import("./streamAudioResponse.js");

/**
 * Real sockets on both sides, like production: an "S3" server whose body is an http.IncomingMessage (what the AWS
 * SDK hands us), piped by pipeObjectToResponse into a real Express-style response, read by a client that can abort.
 */
const servers: http.Server[] = [];
function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

afterEach(async () => {
  warn.mockReset();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** "S3": streams chunks forever until the socket goes, or destroys the socket after `failAfterMs`. */
async function storage(failAfterMs?: number): Promise<string> {
  return listen((_req, res) => {
    res.writeHead(206, { "content-type": "audio/mpeg" });
    const timer = setInterval(() => res.write(Buffer.alloc(16 * 1024)), 5);
    res.on("close", () => clearInterval(timer));
    if (failAfterMs !== undefined) setTimeout(() => res.socket?.destroy(), failAfterMs);
  });
}

async function api(storageUrl: string, done: (p: Promise<void>) => void): Promise<string> {
  return listen((_req, res) => {
    http.get(storageUrl, (body) => {
      res.writeHead(206, { "content-type": "audio/mpeg" });
      done(pipeObjectToResponse(body, res as never));
    });
  });
}

describe("pipeObjectToResponse", () => {
  it("does not log when the browser drops the request mid-stream (a seek, a monitor deck unloading)", async () => {
    let piped!: Promise<void>;
    const apiUrl = await api(await storage(), (p) => (piped = p));
    await new Promise<void>((resolve) => {
      const req = http.get(apiUrl, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => {});
    });
    await vi.waitFor(() => expect(piped).toBeDefined());
    await piped;
    expect(warn).not.toHaveBeenCalled();
  });

  it("still logs when the storage side fails mid-stream", async () => {
    let piped!: Promise<void>;
    const apiUrl = await api(await storage(50), (p) => (piped = p));
    await new Promise<void>((resolve) => {
      const req = http.get(apiUrl, (res) => {
        res.on("data", () => {});
        res.on("close", () => resolve());
        res.on("error", () => resolve());
      });
      req.on("error", () => resolve());
    });
    await vi.waitFor(() => expect(piped).toBeDefined());
    await piped;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toBe("failed streaming object to response");
  });
});
