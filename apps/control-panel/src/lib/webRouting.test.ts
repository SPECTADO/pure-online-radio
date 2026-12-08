// The System Status routing diagram (lib/webRouting.ts) is a hand-kept mirror of the Caddyfile: this fails when a
// `handle`/`handle_path`/`redir` of the main site block is missing from WEB_ROUTES, or WEB_ROUTES lists one the
// Caddyfile no longer has. The Caddyfile is the real file from the repo (Vite `?raw` import: the panel's tsconfig
// has no Node types, and Vite reads it from disk the same way `fs` would).
import { describe, expect, it } from "vitest";
import caddyfile from "../../../webserver/Caddyfile?raw";
import { caddyfileSiteRoutes, ROUTING_TARGETS, WEB_ROUTES } from "./webRouting";

const tableKeys = WEB_ROUTES.map((r) => `${r.directive} ${r.matcher}`.trim());

describe("web routing table vs apps/webserver/Caddyfile", () => {
  const caddyKeys = caddyfileSiteRoutes(caddyfile);

  it("reads the site block's routes", () => {
    expect(caddyKeys.length).toBeGreaterThan(10);
    expect(caddyKeys).toContain("handle /api/*");
    expect(caddyKeys).toContain("handle");
    // Nested handlers are not routes of the site block.
    expect(caddyKeys.some((k) => k.startsWith("handle_response"))).toBe(false);
  });

  it("every Caddyfile route is in WEB_ROUTES", () => {
    expect(caddyKeys.filter((k) => !tableKeys.includes(k))).toEqual([]);
  });

  it("every WEB_ROUTES entry is in the Caddyfile", () => {
    expect(tableKeys.filter((k) => !caddyKeys.includes(k))).toEqual([]);
  });

  it("lists each route once and only targets drawn in the diagram", () => {
    expect(new Set(tableKeys).size).toBe(tableKeys.length);
    const targets = new Set(ROUTING_TARGETS.map((t) => t.key));
    expect(WEB_ROUTES.filter((r) => !targets.has(r.target))).toEqual([]);
  });

  it("named matchers in the table exist in the Caddyfile", () => {
    for (const route of WEB_ROUTES.filter((r) => r.matcher.startsWith("@"))) {
      expect(caddyfile, route.matcher).toMatch(new RegExp(`^\\s*${route.matcher}\\s`, "m"));
    }
  });
});

// The Icecast route is a security allowlist (README "Icecast output"): only the two mounts may reach Icecast, or
// its admin and stats pages and a source PUT become public. The route-key checks above cannot see inside the
// `handle /stream/*` block, so the shape that matters is pinned here.
describe("Icecast allowlist in the Caddyfile", () => {
  const lines = caddyfile.split("\n").map((l) => l.replace(/(^|\s)#.*$/, "").trim());
  const start = lines.indexOf("handle /stream/* {");
  // The block's own lines: from its opening line to the brace that closes it.
  const block: string[] = [];
  let depth = 0;
  for (const line of start < 0 ? [] : lines.slice(start)) {
    block.push(line);
    for (const ch of line) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
    if (depth === 0) break;
  }

  it("proxies to Icecast from one place only, inside the /stream block", () => {
    expect(start).toBeGreaterThan(0);
    expect(lines.filter((l) => /\bicecast:8000\b/.test(l))).toEqual(["reverse_proxy icecast:8000 {"]);
    expect(block).toContain("reverse_proxy icecast:8000 {");
  });

  it("matches GET/HEAD on exactly the two mounts and rebuilds the upstream path from the capture", () => {
    expect(block).toContain("method GET HEAD");
    expect(block).toContain("path_regexp icecastMount ^/stream/(low|high)$");
    expect(block).toContain("handle @icecastMount {");
    expect(block).toContain("rewrite * /{re.icecastMount.1}");
    // Nothing in the block forwards the client's own path.
    expect(block.some((l) => /strip_prefix|handle_path/.test(l))).toBe(false);
  });

  it("answers 404 for everything else under /stream/", () => {
    const fallback = block.indexOf("handle {");
    expect(fallback).toBeGreaterThan(block.indexOf("handle @icecastMount {"));
    expect(block[fallback + 1]).toBe("respond 404");
  });
});

describe("caddyfileSiteRoutes", () => {
  it("ignores comments, the global block, other sites and nested blocks", () => {
    const sample = [
      "{",
      "  email x",
      "}",
      "http://127.0.0.1:9991 {",
      "  handle /nope {",
      "  }",
      "}",
      "{$SITE_ADDRESS:http://:80} {",
      "  # handle /commented {",
      "  handle /a/* {",
      "    reverse_proxy x {",
      "      handle_response @s {",
      "        respond 503",
      "      }",
      "    }",
      "  }",
      "  redir /b {http.request.scheme}://{http.request.hostport}/b/ 301",
      "  handle_path /c/* {",
      "  }",
      "  handle {",
      "  }",
      "}",
    ].join("\n");
    expect(caddyfileSiteRoutes(sample)).toEqual(["handle /a/*", "redir /b", "handle_path /c/*", "handle"]);
  });
});
