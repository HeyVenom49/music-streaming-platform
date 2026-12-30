/**
 * Where source audio files live. Local disk implements this today; object
 * storage can replace it later without changing the upload API.
 */
export interface AudioStorage {
  /** Moves a finished temp file to its permanent key. */
  save(tempPath: string, storageKey: string): Promise<void>;
  /** Removes the stored file. A missing file is not an error. */
  delete(storageKey: string): Promise<void>;
  /** Local path for a key. Used only by storage code and tests. */
  resolve(storageKey: string): string;
  /** Directory that receives uploads before they are validated. */
  tempDir(): string;
  /** True when the permanent object is present. */
  exists(storageKey: string): Promise<boolean>;
  /** Permanent keys under originals/ and variants/, same shape as the DB. */
  listPermanentKeys(): Promise<string[]>;
  /** Permanent file mtime in ms, or null if missing. */
  mtimeMs(storageKey: string): Promise<number | null>;
  /** Regular files directly in tmp/. Paths stay inside storage and the job. */
  listTempFiles(): Promise<Array<{ path: string; mtimeMs: number }>>;
  /** Deletes one temp file. Missing file is not an error. */
  deleteTempFile(tempPath: string): Promise<void>;
}
