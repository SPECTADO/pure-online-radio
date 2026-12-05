// Unit tests for the browser-independent parts of the live-mic client (websocket link, capture worklet). Kept
// separate from vite.config.ts so the app's Vite plugins (React, Tailwind) are not loaded for plain Node tests.
export default {
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
};
