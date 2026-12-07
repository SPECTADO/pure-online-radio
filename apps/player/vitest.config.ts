// Unit tests for the player's browser-independent helpers. Kept separate from vite.config.ts so the app's Vite plugins
// (React, Tailwind) are not loaded for plain Node tests.
export default {
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
};
