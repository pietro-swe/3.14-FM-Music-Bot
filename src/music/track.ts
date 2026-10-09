export interface Track {
  url: string;
  title: string;
  durationSec: number;
  requestedBy: string;
  /** YouTube offers an audio-only Opus format, so it can play without transcoding. */
  hasOpusAudio: boolean;
}
