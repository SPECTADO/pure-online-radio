// The routing diagram's stream targets: coloured by health while their output runs, grey once it is switched off.
// Rendered with react-dom/server, like the other panel tests.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ComponentHealth, ComponentStatusDTO } from "@spectado/shared-types";
import { WebRoutingDiagram, type OutputsOff } from "./WebRoutingDiagram";

const component = (key: string, health: ComponentHealth): ComponentStatusDTO =>
  ({ key, label: key, health, message: null, uptimeSec: null, currentSegment: null }) as ComponentStatusDTO;

/** The markup of one target's box (up to the next target). */
function box(key: string, icecast: ComponentHealth, outputsOff?: OutputsOff): string {
  const html = renderToStaticMarkup(
    <WebRoutingDiagram components={[component("encoder", "ok"), component("icecast", icecast)]} outputsOff={outputsOff} />,
  );
  const from = html.indexOf(`data-testid="target-${key}"`);
  expect(from).toBeGreaterThan(-1);
  const next = html.indexOf('data-testid="target-', from + 1);
  return html.slice(from, next === -1 ? undefined : next);
}

describe("WebRoutingDiagram", () => {
  it("colours the stream targets by health while their outputs run", () => {
    const on = { hls: false, icecast: false };
    expect(box("hls", "ok", on)).toContain("bg-green-50");
    expect(box("icecast", "ok", on)).toContain("bg-green-50");
    // Without a heartbeat nothing is greyed out either.
    expect(box("hls", "ok")).toContain("bg-green-50");
  });

  it("greys out the target of an output that is switched off", () => {
    const off = { hls: true, icecast: true };
    for (const key of ["hls", "icecast"]) {
      const html = box(key, "idle", off);
      expect(html).toContain("bg-slate-100");
      expect(html).toContain(">Off<");
      expect(html).not.toContain("bg-green-50");
    }
    // The live-mic target shares the encoder's health and stays green.
    expect(box("encoder", "idle", off)).toContain("bg-green-50");
  });

  it("a fault still shows through on a switched-off output", () => {
    expect(box("icecast", "error", { hls: false, icecast: true })).toContain("bg-red-50");
  });
});
