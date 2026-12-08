import { beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({ icecast: { url: "http://icecast:8000", adminUser: "admin", adminPassword: "s3cret" as string | undefined } }));
vi.mock("../../config/env.js", () => ({ config: cfg }));

const { pollIcecast } = await import("./icecastClient.js");

const xml = '<icestats><source mount="/high"><listeners>2</listeners><listener_peak>3</listener_peak></source></icestats>';
const respond = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));

beforeEach(() => {
  cfg.icecast.adminPassword = "s3cret";
});

describe("pollIcecast", () => {
  it("does not call Icecast without an admin password", async () => {
    cfg.icecast.adminPassword = undefined;
    const fetchImpl = respond(xml);
    expect(await pollIcecast(fetchImpl as unknown as typeof fetch)).toEqual({ state: "not-configured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("authenticates with basic auth in a header, never in the URL", async () => {
    const fetchImpl = respond(xml);
    const poll = await pollIcecast(fetchImpl as unknown as typeof fetch);
    expect(poll).toMatchObject({ state: "ok", stats: { high: { connected: true, listeners: 2, listenerPeak: 3 } } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://icecast:8000/admin/stats");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("admin:s3cret").toString("base64")}`);
  });

  it("reports a wrong password without echoing it", async () => {
    const poll = await pollIcecast(respond("", 401) as unknown as typeof fetch);
    expect(poll).toEqual({ state: "unreachable", error: "Icecast rejected the admin password (HTTP 401)" });
  });

  it("reports other HTTP errors, an unreadable body and a refused connection as unreachable", async () => {
    expect(await pollIcecast(respond("", 500) as unknown as typeof fetch)).toMatchObject({ state: "unreachable", error: "Icecast answered HTTP 500" });
    expect(await pollIcecast(respond("<html/>") as unknown as typeof fetch)).toMatchObject({ state: "unreachable" });
    const refused = vi.fn(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    });
    const poll = await pollIcecast(refused as unknown as typeof fetch);
    expect(poll).toEqual({ state: "unreachable", error: "fetch failed (ECONNREFUSED)" });
    expect(JSON.stringify(poll)).not.toContain("s3cret");
  });
});
