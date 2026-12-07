// Unit tests for the browser-independent parts of the panel (live-mic link and audio engine, limiter worklet, monitor)
// and server-rendered (react-dom/server) component tests of the permission gating (*.test.tsx). Kept
// separate from vite.config.ts so the app's Vite plugins (React, Tailwind) are not loaded for plain Node tests.
export default {
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
  },
};
