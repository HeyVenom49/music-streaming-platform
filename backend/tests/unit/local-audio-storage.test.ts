import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalAudioStorage } from "../../src/modules/audio/storage/local-audio-storage.js";

describe("LocalAudioStorage", () => {
  let root: string;
  let storage: LocalAudioStorage;

  const key = () => `originals/${randomUUID()}/${randomUUID()}`;

  async function tempFile(content = "audio-bytes") {
    const filePath = path.join(storage.tempDir(), randomUUID());
    await writeFile(filePath, content);
    return filePath;
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-audio-"));
    storage = new LocalAudioStorage(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("creates the temp directory under the storage root", () => {
    const dir = storage.tempDir();
    expect(dir).toBe(path.join(root, "tmp"));
    expect(existsSync(dir)).toBe(true);
  });

  it("moves a temp file to its permanent key", async () => {
    const temp = await tempFile();
    const storageKey = key();

    await storage.save(temp, storageKey);

    const stored = storage.resolve(storageKey);
    expect(stored).toBe(path.join(root, storageKey));
    expect(await readFile(stored, "utf8")).toBe("audio-bytes");
    expect(existsSync(temp)).toBe(false);
  });

  it("deletes a stored file and ignores a missing key", async () => {
    const storageKey = key();
    await storage.save(await tempFile(), storageKey);

    await storage.delete(storageKey);
    expect(existsSync(storage.resolve(storageKey))).toBe(false);

    await expect(storage.delete(storageKey)).resolves.toBeUndefined();
  });

  it.each(["../escape", "/etc/passwd", "", "."])(
    "rejects the unsafe storage key %j",
    async (storageKey) => {
      const temp = await tempFile();

      await expect(storage.save(temp, storageKey)).rejects.toThrow(
        "Invalid audio storage key",
      );
      await expect(storage.delete(storageKey)).rejects.toThrow(
        "Invalid audio storage key",
      );
      expect(existsSync(temp)).toBe(true);
    },
  );

  it("reports exists and mtime for a saved key", async () => {
    const storageKey = key();
    expect(await storage.exists(storageKey)).toBe(false);
    expect(await storage.mtimeMs(storageKey)).toBeNull();

    await storage.save(await tempFile(), storageKey);

    expect(await storage.exists(storageKey)).toBe(true);
    expect(await storage.mtimeMs(storageKey)).toBeGreaterThan(0);
    expect(await storage.listPermanentKeys()).toEqual([storageKey]);
  });

  it("lists permanent keys under originals and variants", async () => {
    const originalKey = key();
    const variantKey = `variants/${randomUUID()}/mp3-192`;

    await storage.save(await tempFile(), originalKey);
    await storage.save(await tempFile("variant-bytes"), variantKey);

    expect((await storage.listPermanentKeys()).sort()).toEqual(
      [originalKey, variantKey].sort(),
    );
  });

  it("lists and deletes a temp file inside tmp only", async () => {
    const temp = await tempFile();
    const listed = await storage.listTempFiles();
    expect(listed.map((file) => file.path)).toContain(temp);
    expect(listed[0]?.mtimeMs).toBeGreaterThan(0);

    await storage.deleteTempFile(temp);
    expect(existsSync(temp)).toBe(false);
    await expect(storage.deleteTempFile(temp)).resolves.toBeUndefined();
  });

  it.each(["../escape", "/etc/passwd", "", "."])(
    "rejects unsafe keys for exists and mtime %j",
    async (storageKey) => {
      await expect(storage.exists(storageKey)).rejects.toThrow(
        "Invalid audio storage key",
      );
      await expect(storage.mtimeMs(storageKey)).rejects.toThrow(
        "Invalid audio storage key",
      );
    },
  );

  it("rejects deleteTempFile outside tmp", async () => {
    const outside = path.join(root, "originals", "nope");
    await expect(storage.deleteTempFile(outside)).rejects.toThrow(
      "Invalid audio storage key",
    );
  });
});
