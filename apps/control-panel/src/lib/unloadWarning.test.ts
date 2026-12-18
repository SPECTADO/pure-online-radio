import { expect, it } from "vitest";
import { warnBeforeUnload } from "./unloadWarning";

it("asks before the tab goes away, until it is stopped", () => {
  const target = new EventTarget();
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const stop = warnBeforeUnload(target as unknown as Window);
  expect(leave()).toBe(true);
  stop();
  expect(leave()).toBe(false);
});
