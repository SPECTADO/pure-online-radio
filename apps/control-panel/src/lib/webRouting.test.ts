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
