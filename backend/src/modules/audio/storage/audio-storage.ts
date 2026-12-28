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
}
