export type AudioAssetStatus = "uploaded" | "processing" | "ready" | "failed";

export type DetectedAudioMimeType = "audio/wav" | "audio/flac" | "audio/mpeg";

export interface DetectedAudio {
  mimeType: DetectedAudioMimeType;
}

/** Admin metadata for one stored source file. Omits storageKey and paths. */
export interface AudioAssetView {
  id: string;
  trackId: string;
  sourceFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  status: AudioAssetStatus;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Internal lookup result that includes where the file is stored. */
export interface StoredAudioAsset extends AudioAssetView {
  storageKey: string;
}

export interface StaleUploadedAsset {
  id: string;
  storageKey: string;
}

export type DeleteAssetResult =
  | { kind: "deleted"; storageKeys: string[] }
  | { kind: "missing" }
  | { kind: "processing" }
  | { kind: "published-ready" };

export interface InsertAudioAssetInput {
  id: string;
  trackId: string;
  sourceFileName: string;
  mimeType: DetectedAudioMimeType;
  fileSizeBytes: number;
  checksumSha256: string;
  storageProvider: string;
  storageKey: string;
}

export interface AudioAdminRepository {
  trackExists(trackId: string): Promise<boolean>;
  /** True when the track has an `uploaded`, `processing`, or `ready` asset. */
  hasBlockingAsset(trackId: string): Promise<boolean>;
  /** Inserts only if the track exists and has no blocking asset. */
  insertUploaded(input: InsertAudioAssetInput): Promise<AudioAssetView>;
  listByTrackId(trackId: string): Promise<AudioAssetView[]>;
  findByTrackAndId(
    trackId: string,
    assetId: string,
  ): Promise<StoredAudioAsset | null>;
  deleteAssetForTrack(
    trackId: string,
    assetId: string,
  ): Promise<DeleteAssetResult>;
  deleteById(assetId: string): Promise<boolean>;
  listStaleUploaded(createBefore: Date): Promise<StaleUploadedAsset[]>;
  listStorageKeys(): Promise<string[]>;
}
