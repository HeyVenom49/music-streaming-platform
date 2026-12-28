import { mkdirSync } from "node:fs";
import { copyFile, mkdir, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";

import type { AudioStorage } from "./audio-storage.js";

/** Stores source audio under one root directory on local disk. */
export class LocalAudioStorage implements AudioStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  public async save(tempPath: string, storageKey: string): Promise<void> {
    const target = this.resolve(storageKey);
    await mkdir(path.dirname(target), { recursive: true });

    try {
      await rename(tempPath, target);
    } catch (error) {
      // rename cannot cross filesystems, so fall back to copy and remove.
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      await copyFile(tempPath, target);
      await unlink(tempPath);
    }
  }

  public async delete(storageKey: string): Promise<void> {
    await rm(this.resolve(storageKey), { force: true });
  }

  public resolve(storageKey: string): string {
    const target = path.resolve(this.rootDir, storageKey);
    // A key must never point outside the storage root.
    if (!target.startsWith(this.rootDir + path.sep)) {
      throw new Error("Invalid audio storage key");
    }
    return target;
  }

  public tempDir(): string {
    const dir = path.join(this.rootDir, "tmp");
    mkdirSync(dir, { recursive: true });
    return dir;
  }
}
