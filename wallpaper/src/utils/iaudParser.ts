import type { RealtimeAudioFrame } from "../providers/types";

const IAUD_MAGIC = 0x44554149; // "IAUD" little-endian
const HEADER_SIZE_V1 = 36;
const HEADER_SIZE_V2 = 40;

let seqCounter = 0;

/**
 * Decode an `IAUD v2` (or backward-compatible v1) binary WebSocket audio frame
 * emitted by the native Win32 C micro-engine (`hud-media-keys.exe`, `WS /ws`).
 */
export function parseBinaryAudioFrame(buf: ArrayBuffer): RealtimeAudioFrame | null {
  if (buf.byteLength < HEADER_SIZE_V1) return null;
  const dv = new DataView(buf);
  const magic = dv.getUint32(0, true);
  if (magic !== IAUD_MAGIC) return null;
  const version = dv.getUint16(4, true);

  if (version >= 2 && buf.byteLength >= HEADER_SIZE_V2) {
    const numBins = dv.getUint16(6, true);
    const numTerrain = dv.getUint16(8, true);
    const numScope = dv.getUint16(10, true);
    const flags = dv.getUint16(12, true);
    const expected = HEADER_SIZE_V2 + (numBins + numTerrain + numScope * 2) * 4;
    if (buf.byteLength < expected) return null;

    const sampleRate = dv.getFloat32(16, true);
    const correlation = dv.getFloat32(20, true);
    const width = dv.getFloat32(24, true);
    const balanceDb = dv.getFloat32(28, true);
    const momentaryLufs = dv.getFloat32(32, true);
    const shortTermLufs = dv.getFloat32(36, true);

    let offset = HEADER_SIZE_V2;
    const spectrumDb = new Float32Array(buf, offset, numBins);
    offset += numBins * 4;
    const terrainRow = new Float32Array(buf, offset, numTerrain);
    offset += numTerrain * 4;
    const scopeL = new Float32Array(buf, offset, numScope);
    offset += numScope * 4;
    const scopeR = new Float32Array(buf, offset, numScope);

    return {
      sampleRate,
      active: (flags & 1) !== 0,
      isApprox: false,
      frameSeq: ++seqCounter,
      correlation,
      width,
      balanceDb,
      momentaryLufs,
      shortTermLufs,
      spectrumDb,
      terrainRow,
      scopeL,
      scopeR,
    };
  }

  // Backward-compatible v1 fallback
  const numBins = dv.getUint16(6, true);
  const numScope = dv.getUint16(8, true);
  const flags = dv.getUint16(10, true);
  const expected = HEADER_SIZE_V1 + (numBins + numScope * 2) * 4;
  if (buf.byteLength < expected) return null;

  const sampleRate = dv.getFloat32(12, true);
  const correlation = dv.getFloat32(16, true);
  const width = dv.getFloat32(20, true);
  const balanceDb = dv.getFloat32(24, true);
  const momentaryLufs = dv.getFloat32(28, true);
  const shortTermLufs = dv.getFloat32(32, true);

  let offset = HEADER_SIZE_V1;
  const spectrumDb = new Float32Array(buf, offset, numBins);
  offset += numBins * 4;
  const scopeL = new Float32Array(buf, offset, numScope);
  offset += numScope * 4;
  const scopeR = new Float32Array(buf, offset, numScope);

  const terrainRow = new Float32Array(160);
  for (let i = 0; i < 160; i++) {
    const src = Math.min(numBins - 1, Math.floor((i / 159) * (numBins - 1)));
    terrainRow[i] = Math.max(0, Math.min(1, ((spectrumDb[src] ?? -60) + 60) / 60));
  }

  return {
    sampleRate,
    active: (flags & 1) !== 0,
    isApprox: false,
    frameSeq: ++seqCounter,
    correlation,
    width,
    balanceDb,
    momentaryLufs,
    shortTermLufs,
    spectrumDb,
    terrainRow,
    scopeL,
    scopeR,
  };
}
