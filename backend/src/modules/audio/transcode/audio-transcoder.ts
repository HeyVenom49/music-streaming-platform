export interface AudioProbe {
  durationMs: number;
  codec: string;
  sampleRateHz: number;
  channels: number;
  hasAudio: boolean;
}

/** Probes and transcodes audio. Host FFmpeg or Docker can implement this. */
export interface AudioTranscoder {
  binariesAvailable(): Promise<boolean>;
  probe(filePath: string): Promise<AudioProbe>;
  transcodeMp3(
    inputPath: string,
    outputPath: string,
    channels: 1 | 2,
  ): Promise<void>;
}
