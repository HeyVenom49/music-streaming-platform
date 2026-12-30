export interface ClaimedAudioAsset {
  id: string;
  trackId: string;
  storageKey: string;
}

export interface StaleProcessingAsset {
  id: string;
  storageKey: string;
}

export interface CompleteReadyInput {
  assetId: string;
  trackId: string;
  durationMs: number;
  variant: {
    sampleRateHz: number;
    channels: number;
    fileSizeBytes: number;
    storageKey: string;
  };
}

export interface AudioProcessingRepository {
  listStaleProcessing(updatedBefore: Date): Promise<StaleProcessingAsset[]>;
  resetStaleProcessing(assetId: string): Promise<boolean>;
  claimNextUploaded(): Promise<ClaimedAudioAsset | null>;
  markFailed(assetId: string): Promise<void>;
  completeReady(input: CompleteReadyInput): Promise<void>;
  listVariantStorageKeys(assetId: string): Promise<string[]>;
}
