import { describe, expect, it } from "vitest";
import { parseIcecastStats } from "./icecastStats.js";

// Shaped like a real Icecast 2.5.0 /admin/stats response (trimmed): server-wide totals first, then one <source>
// per mount that has a source connected.
const head =
  '<?xml version="1.0"?><icestats><admin>admin@localhost</admin><clients>2</clients><listeners>3</listeners>' +
  "<server_id>Icecast 2.5.0</server_id><server_start_iso8601>2026-12-08T09:46:11+0000</server_start_iso8601>";
const source = (mount: string, listeners: string, peak: string) =>
  `<source mount="${mount}"><listener_peak>${peak}</listener_peak><listeners>${listeners}</listeners>` +
  `<max_listeners>unlimited</max_listeners><playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList/></playlist>` +
  "<metadata/></source>";
const doc = (...sources: string[]) => `${head}${sources.join("")}</icestats>`;

describe("parseIcecastStats", () => {
  it("reads both mounts when two sources are connected (an array of <source>)", () => {
    const stats = parseIcecastStats(doc(source("/high", "2", "5"), source("/low", "1", "4")));
    expect(stats).toMatchObject({
      low: { connected: true, listeners: 1, listenerPeak: 4, title: null },
      high: { connected: true, listeners: 2, listenerPeak: 5, title: null },
    });
    expect(stats?.serverStart?.toISOString()).toBe("2026-12-08T09:46:11.000Z");
  });

  it("reads one connected mount (a single <source> object) and reports the other as not connected", () => {
    const stats = parseIcecastStats(doc(source("/high", "1", "1")));
    expect(stats?.high).toEqual({ connected: true, listeners: 1, listenerPeak: 1, title: null });
    expect(stats?.low).toEqual({ connected: false, listeners: 0, listenerPeak: 0, title: null });
  });

  it("reports no mounts connected when no source is listed", () => {
    const stats = parseIcecastStats(doc());
    expect(stats?.low.connected).toBe(false);
    expect(stats?.high.connected).toBe(false);
  });

  it("ignores mounts that are not /low or /high", () => {
    const stats = parseIcecastStats(doc(source("/other", "9", "9")));
    expect(stats?.low.connected).toBe(false);
    expect(stats?.high.connected).toBe(false);
  });

  it("tolerates missing, empty and non-numeric fields", () => {
    const stats = parseIcecastStats(
      doc('<source mount="/low"><listeners>unlimited</listeners></source>', '<source mount="/high"/>'),
    );
    expect(stats?.low).toEqual({ connected: true, listeners: 0, listenerPeak: 0, title: null });
    expect(stats?.high).toEqual({ connected: true, listeners: 0, listenerPeak: 0, title: null });
  });

  it("has no server start when the response does not carry a usable one", () => {
    expect(parseIcecastStats('<icestats><listeners>0</listeners></icestats>')?.serverStart).toBeNull();
    expect(
      parseIcecastStats("<icestats><server_start_iso8601>never</server_start_iso8601></icestats>")?.serverStart,
    ).toBeNull();
  });

  it("returns null for malformed XML", () => {
    expect(parseIcecastStats(`${head}<source mount="/high"><listeners>1</listeners>`)).toBeNull();
    expect(parseIcecastStats("<icestats><listeners>1</icestats>")).toBeNull();
    expect(parseIcecastStats("not xml at all")).toBeNull();
    expect(parseIcecastStats("")).toBeNull();
  });

  it("returns null for XML that is not Icecast stats", () => {
    expect(parseIcecastStats("<html><body>Authentication Required</body></html>")).toBeNull();
  });

  it("refuses a response that declares entities", () => {
    const bomb = '<?xml version="1.0"?><!DOCTYPE icestats [<!ENTITY a "aaaa">]><icestats>&a;</icestats>';
    expect(parseIcecastStats(bomb)).toBeNull();
  });

  it("reads a mount's title (Icecast 2.5 metadata) with its character references decoded", () => {
    const withTitle = (mount: string, title: string) =>
      `<source mount="${mount}"><listeners>1</listeners><playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList>` +
      `<track><title>${title}</title></track></trackList></playlist><metadata><x_icy_title>${title}</x_icy_title></metadata></source>`;
    const stats = parseIcecastStats(
      doc(withTitle("/high", "Kerov&#xE1; &amp; Co - &#x17D;lu&#x165;ou&#x10D;k&#xFD; &quot;k&#x16F;&#x148;&quot; &#269;"), withTitle("/low", "x")),
    );
    expect(stats?.high.title).toBe('Kerová & Co - Žluťoučký "kůň" č');
    expect(stats?.low.title).toBe("x");
  });

  it("has no title for a fresh source: empty metadata, or an empty title", () => {
    expect(parseIcecastStats(doc(source("/high", "1", "1")))?.high.title).toBeNull();
    expect(parseIcecastStats(doc('<source mount="/low"><title>  </title></source>'))?.low.title).toBeNull();
  });

  it("falls back to a plain <title> (Icecast 2.4) and to the playlist track", () => {
    expect(parseIcecastStats(doc('<source mount="/low"><title>Old</title></source>'))?.low.title).toBe("Old");
    expect(
      parseIcecastStats(doc('<source mount="/low"><playlist><trackList><track><title>Trk</title></track></trackList></playlist></source>'))?.low.title,
    ).toBe("Trk");
  });
});
