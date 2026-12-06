/**
 * Persistent Multi-Zone Custom Font File Loader (IndexedDB + WE `file:///` support).
 *
 * Supports 3 independent typographic zones:
 *  - `sans`: Track title, artist, album & UI labels (`--font-sans`)
 *  - `mono`: Telemetry numbers, DR/LUFS/BPM, file specs & rulers (`--font-mono`)
 *  - `lyrics`: Bottom synced lyrics capsule (`--font-lyrics`, falls back to `--font-sans`)
 */

export type FontSlot = "sans" | "mono" | "lyrics";

const DB_NAME = "immersive_hud_font_db";
const STORE_NAME = "fonts";

const SLOT_DB_KEYS: Record<FontSlot, string> = {
  sans: "custom_ui_font", // backward-compatible key
  mono: "custom_mono_font",
  lyrics: "custom_lyrics_font",
};

export const CUSTOM_FONT_FAMILIES: Record<FontSlot, string> = {
  sans: "HudCustomSansFont",
  mono: "HudCustomMonoFont",
  lyrics: "HudCustomLyricsFont",
};

export interface StoredFontRecord {
  name: string;
  buffer: ArrayBuffer;
}

function openFontDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveUploadedFontToDb(
  name: string,
  buffer: ArrayBuffer,
  slot: FontSlot = "sans"
): Promise<void> {
  try {
    const db = await openFontDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ name, buffer } as StoredFontRecord, SLOT_DB_KEYS[slot]);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore storage errors
  }
}

export async function loadUploadedFontFromDb(slot: FontSlot = "sans"): Promise<StoredFontRecord | null> {
  try {
    const db = await openFontDb();
    const rec = await new Promise<StoredFontRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(SLOT_DB_KEYS[slot]);
      req.onsuccess = () => resolve((req.result as StoredFontRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rec;
  } catch {
    return null;
  }
}

export async function clearUploadedFontFromDb(slot?: FontSlot): Promise<void> {
  try {
    const db = await openFontDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (slot) {
        store.delete(SLOT_DB_KEYS[slot]);
      } else {
        store.delete(SLOT_DB_KEYS.sans);
        store.delete(SLOT_DB_KEYS.mono);
        store.delete(SLOT_DB_KEYS.lyrics);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

function removeExistingCustomFaces(slot: FontSlot): void {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  const family = CUSTOM_FONT_FAMILIES[slot];
  for (const face of [...document.fonts]) {
    if (face.family === family || face.family === `"${family}"`) {
      document.fonts.delete(face);
    }
  }
}

function localPathToFileUrl(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (/^(?:file|https?|blob|data):/i.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, "/");
  const encoded = normalized
    .split("/")
    .map((seg, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  return `file:///${encoded.replace(/^\/+/, "")}`;
}

export function extractFileBasename(rawPath: string): string {
  const clean = rawPath.trim().replace(/\\/g, "/");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Load a custom font for a specific zone (`sans` / `mono` / `lyrics`) from a local file path or ArrayBuffer.
 */
export async function applyCustomFontSource(
  slot: FontSlot,
  source: { kind: "none" } | { kind: "path"; path: string } | { kind: "buffer"; buffer: ArrayBuffer }
): Promise<boolean> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") return false;

  removeExistingCustomFaces(slot);
  if (source.kind === "none") return false;

  const family = CUSTOM_FONT_FAMILIES[slot];
  try {
    let face: FontFace;
    if (source.kind === "buffer") {
      face = new FontFace(family, source.buffer.slice(0));
    } else {
      const url = localPathToFileUrl(source.path);
      if (!url) return false;
      face = new FontFace(family, `url("${url}")`);
    }
    const loaded = await face.load();
    document.fonts.add(loaded);
    return true;
  } catch {
    return false;
  }
}
