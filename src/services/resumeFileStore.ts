// IndexedDB store for preserving the exact byte-for-byte original uploaded resume file
// (avoids 5MB localStorage quota limits so PDFs with embedded links, fonts, and layout are never truncated or lost).

const DB_NAME = 'careerpulse_resume_store_v1';
const STORE_NAME = 'files';
const RESUME_KEY = 'original_resume';

export interface StoredOriginalResumeFile {
  fileName: string;
  mimeType: string;
  base64Data: string;
  sizeBytes: number;
  pdfLinks: string[];
  updatedAt: string;
}

function openResumeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveOriginalResumeFile(
  file: StoredOriginalResumeFile
): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(file, RESUME_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Could not persist original resume to IndexedDB:', err);
  }
}

export async function loadOriginalResumeFile(): Promise<StoredOriginalResumeFile | null> {
  try {
    const db = await openResumeDb();
    const record = await new Promise<StoredOriginalResumeFile | null>(
      (resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(RESUME_KEY);
        req.onsuccess = () =>
          resolve((req.result as StoredOriginalResumeFile) || null);
        req.onerror = () => reject(req.error);
      }
    );
    db.close();
    return record;
  } catch (err) {
    console.warn('Could not load original resume from IndexedDB:', err);
    return null;
  }
}

export async function clearOriginalResumeFile(): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RESUME_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Convert an ArrayBuffer directly to standard base64 without altering any PDF bytes.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Inspect raw PDF bytes for embedded /URI (...) hyperlink annotations so we can
 * verify and preserve all clickable links in the original PDF file without modifying it.
 */
export function extractLinksFromPdfBytes(buffer: ArrayBuffer): string[] {
  try {
    // Decode as latin1 so byte offsets and ASCII PDF dictionaries stay intact
    const decoder = new TextDecoder('latin1');
    const raw = decoder.decode(buffer);
    if (!raw.startsWith('%PDF-')) return [];

    const links = new Set<string>();

    // Match standard PDF URI annotations: /URI (https://...) or /URI(mailto:...)
    const uriParenRegex = /\/URI\s*\(((?:\\.|[^\\)])+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = uriParenRegex.exec(raw)) !== null) {
      const unescaped = match[1]
        .replace(/\\([()\\])/g, '$1')
        .trim();
      if (/^(?:https?:\/\/|mailto:|www\.)/i.test(unescaped)) {
        links.add(unescaped);
      }
    }

    // Match hex-encoded PDF URI annotations: /URI <68747470...>
    const uriHexRegex = /\/URI\s*<([0-9A-Fa-f\s]+)>/g;
    while ((match = uriHexRegex.exec(raw)) !== null) {
      const hex = match[1].replace(/\s+/g, '');
      if (hex.length >= 8 && hex.length % 2 === 0) {
        let decoded = '';
        for (let i = 0; i < hex.length; i += 2) {
          decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
        }
        const cleaned = decoded.replace(/\0/g, '').trim();
        if (/^(?:https?:\/\/|mailto:|www\.)/i.test(cleaned)) {
          links.add(cleaned);
        }
      }
    }

    return Array.from(links);
  } catch {
    return [];
  }
}
