import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["./vitest.setup.ts"],
    include: ["checks/**/*.test.tsx", "src/**/*.test.tsx"],
    exclude: ["checks/reference/**", "node_modules/**"],
    fileParallelism: false,
  },
});
