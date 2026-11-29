import type { AudioArtifact } from "../providers/contracts";
import { ContentValidationError } from "./schema";

/** Structural Layer III validation. Content and pronunciation need a listening gate. */
export function inspectMp3(bytes: Uint8Array): { durationSeconds: number; frames: number } {
  if (bytes.length < 100 || bytes.length > 4 * 1024 * 1024) throw new ContentValidationError("audio_size", "audio");
  let offset = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    if (bytes.length < 10 || [6, 7, 8, 9].some((index) => (bytes[index]! & 0x80) !== 0)) {
      throw new ContentValidationError("audio_header", "audio");
    }
    offset = 10 + (bytes[6]! << 21) + (bytes[7]! << 14) + (bytes[8]! << 7) + bytes[9]!;
    if ((bytes[5]! & 0x10) !== 0) offset += 10;
  }
  let durationSeconds = 0;
  let frames = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset === 128 && String.fromCharCode(...bytes.slice(offset, offset + 3)) === "TAG") break;
    const a = bytes[offset], b = bytes[offset + 1], c = bytes[offset + 2];
    if (a !== 0xff || b === undefined || c === undefined || (b & 0xe0) !== 0xe0) {
      throw new ContentValidationError("audio_frame", "audio");
    }
    const version = (b >> 3) & 3;
    const layer = (b >> 1) & 3;
    const rateIndex = (c >> 2) & 3;
    const bitrateIndex = c >> 4;
    if (version === 1 || layer !== 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) {
      throw new ContentValidationError("audio_format", "audio");
    }
    const bitrates = version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const sampleRate = [44_100, 48_000, 32_000][rateIndex]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const frameSize = Math.floor((version === 3 ? 144_000 : 72_000) * bitrates[bitrateIndex]! / sampleRate) + ((c >> 1) & 1);
    if (offset + frameSize > bytes.length) throw new ContentValidationError("truncated_audio", "audio");
    durationSeconds += (version === 3 ? 1_152 : 576) / sampleRate;
    frames += 1;
    offset += frameSize;
  }
  if (!frames || durationSeconds < 45 || durationSeconds > 90) throw new ContentValidationError("audio_duration", "audio");
  return { durationSeconds, frames };
}

export function validateAudioArtifact(artifact: AudioArtifact, allowSynthetic = false): AudioArtifact {
  if (artifact.contentType !== "audio/mpeg" || (!allowSynthetic && artifact.provenance !== "provider")) {
    throw new ContentValidationError("audio_provenance", "audio");
  }
  const { durationSeconds } = inspectMp3(artifact.bytes);
  if (!Number.isFinite(artifact.durationSeconds) || Math.abs(durationSeconds - artifact.durationSeconds) > 0.2) {
    throw new ContentValidationError("audio_duration_mismatch", "audio");
  }
  return { ...artifact, bytes: Uint8Array.from(artifact.bytes), durationSeconds };
}
