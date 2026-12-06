import type { TrackTechMeta } from "../providers/types";

export function formatTime(sec: number, padMinute = false): string {
  if (!Number.isFinite(sec) || sec < 0) return padMinute ? "00:00" : "0:00";
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  const mStr = padMinute ? String(mins).padStart(2, "0") : String(mins);
  return `${mStr}:${String(secs).padStart(2, "0")}`;
}

export function formatSampleRate(sr?: number | null): string {
  if (!sr || sr <= 0) return "—";
  const khz = sr / 1000;
  return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)} kHz`;
}

export function formatBitrate(kbps?: number | null): string {
  if (!kbps || kbps <= 0) return "—";
  return `${Math.round(kbps)} kbps`;
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function formatChannels(ch?: number | null): string {
  if (!ch || ch <= 0) return "—";
  if (ch === 1) return "Mono";
  if (ch === 2) return "Stereo";
  if (ch === 6) return "5.1";
  if (ch === 8) return "7.1";
  return `${ch} ch`;
}

export function formatQualityLine(tech: TrackTechMeta): string {
  const parts: string[] = [];
  if (tech.bitDepth && tech.bitDepth > 0) parts.push(`${tech.bitDepth}-bit`);
  if (tech.bitrate && tech.bitrate > 0) parts.push(`~${Math.round(tech.bitrate)}kbps`);
  if (tech.sampleRate && tech.sampleRate > 0) parts.push(formatSampleRate(tech.sampleRate).replace(" ", ""));
  const left = parts.join(" / ");
  const enc = tech.encoding?.trim();
  if (left && enc) return `${left} · ${enc}`;
  return left || enc || "—";
}

export function formatBalance(balanceDb: number): string {
  if (!Number.isFinite(balanceDb) || Math.abs(balanceDb) < 0.05) return "C 0.0 dB";
  const side = balanceDb < 0 ? "L" : "R";
  return `${side} ${Math.abs(balanceDb).toFixed(1)} dB`;
}
