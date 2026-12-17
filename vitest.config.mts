import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    // Several tests start real processes (git, node, PowerShell); on a busy machine those take seconds.
    expect: { poll: { timeout: 20_000 } },
  },
});
