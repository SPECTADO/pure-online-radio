// Unit tests for the browser-independent parts of the panel (live-mic link and audio engine, limiter worklet, monitor). Kept
// separate from vite.config.ts so the app's Vite plugins (React, Tailwind) are not loaded for plain Node tests.
export default {
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
};
