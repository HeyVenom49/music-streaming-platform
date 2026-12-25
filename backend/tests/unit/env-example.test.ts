import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "dotenv";
import { describe, expect, it } from "vitest";

const backendRoot = process.cwd();
const tsx = path.resolve(backendRoot, "../node_modules/.bin/tsx");
const examplePath = path.join(backendRoot, ".env.example");
const example = parse(readFileSync(examplePath));

/**
 * Loads src/config/env.ts in a clean child process whose environment is
 * exactly `vars`. The module validates on import and exits on failure, so it
 * cannot be imported in-process.
 */
function loadConfig(vars: Record<string, string>) {
  const result = spawnSync(
    tsx,
    [
      "-e",
      `import("./src/config/env.ts").then((m) => console.log(JSON.stringify(Object.keys(m.env))))`,
    ],
    {
      cwd: backendRoot,
      encoding: "utf8",
      // A bare environment: no real .env, no variables leaking from the shell.
      env: {
        PATH: process.env.PATH ?? "",
        DOTENV_CONFIG_PATH: "/nonexistent",
        ...vars,
      },
    },
  );
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr,
  };
}

describe(".env.example", () => {
  it("loads as a valid development configuration", () => {
    const result = loadConfig(example);

    expect(result.stderr).not.toContain("Invalid environment configuration");
    expect(result.status).toBe(0);
  });

  it("lists exactly the variables the app reads", () => {
    const result = loadConfig(example);
    const known = (JSON.parse(result.stdout) as string[]).sort();
    const documented = Object.keys(example).sort();

    expect(documented).toEqual(known);
  });

  it("cannot be used unchanged in production", () => {
    const result = loadConfig({ ...example, NODE_ENV: "production" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Invalid environment configuration");
  });
});
