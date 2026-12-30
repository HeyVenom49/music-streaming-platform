import { mkdirSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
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

  public async exists(storageKey: string): Promise<boolean> {
    return (await this.mtimeMs(storageKey)) !== null;
  }

  public async mtimeMs(storageKey: string): Promise<number | null> {
    try {
      const info = await stat(this.resolve(storageKey));
      return info.isFile() ? info.mtimeMs : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  public async listPermanentKeys(): Promise<string[]> {
    const originals = await this.collectFiles(
      path.join(this.rootDir, "originals"),
      "originals",
    );
    const variants = await this.collectFiles(
      path.join(this.rootDir, "variants"),
      "variants",
    );
    return [...originals, ...variants];
  }

  public async listTempFiles(): Promise<
    Array<{ path: string; mtimeMs: number }>
  > {
    const dir = this.tempDir();
    let names: string[];

    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const files: Array<{ path: string; mtimeMs: number }> = [];
    for (const name of names) {
      const filePath = path.join(dir, name);
      const info = await lstat(filePath);
      if (!info.isFile()) continue;
      files.push({ path: filePath, mtimeMs: info.mtimeMs });
    }
    return files;
  }

  public async deleteTempFile(tempPath: string): Promise<void> {
    const tempRoot = this.tempDir();
    const target = path.resolve(tempPath);
    if (
      path.dirname(target) !== tempRoot ||
      !target.startsWith(tempRoot + path.sep)
    ) {
      throw new Error("Invalid audio storage key");
    }
    await rm(target, { force: true });
  }

  /** Collects regular files under `dir` as storages keys. Skips symlinks. */
  private async collectFiles(
    dir: string,
    keyPrefix: string,
  ): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const keys: string[] = [];
    for (const entry of entries) {
      const childPath = path.join(dir, entry.name);
      const childKey = `${keyPrefix}/${entry.name}`;
      const resolved = path.resolve(childPath);
      if (!resolved.startsWith(this.rootDir + path.sep)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        keys.push(...(await this.collectFiles(childPath, childKey)));
        continue;
      }
      if (entry.isFile()) keys.push(childKey);
    }
    return keys;
  }
}
