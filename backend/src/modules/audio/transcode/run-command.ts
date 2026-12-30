import { spawn } from "node:child_process";

/** Spawns a command with an argv array. Never uses a shell. */
export function runCommand(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Audio transcode timed out"));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(new Error(stderr.trim() || `Command failed with code ${code}`));
    });
  });
}

export async function commandSucceeds(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<boolean> {
  try {
    await runCommand(command, args, timeoutMs);
    return true;
  } catch {
    return false;
  }
}
