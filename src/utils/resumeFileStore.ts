const DB_NAME = 'careerpulse_binary_store_v1';
const STORE_NAME = 'resume_files';
const RESUME_RECORD_KEY = 'original_resume';

export interface StoredResumeBinary {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  base64Data: string;
  savedAt: string;
}

/**
 * Losslessly convert an ArrayBuffer (exact raw file bytes, preserving PDF
 * interactive /Annot hyperlinks, fonts, and layout) to standard Base64.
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
 * Decode standard Base64 back to a Blob for lossless preview/download verification.
 */
export function base64ToBlob(base64Data: string, mimeType: string): Blob {
  const stripped = base64Data.includes(',')
    ? base64Data.split(',')[1]
    : base64Data;
  const clean = stripped.replace(/[^A-Za-z0-9+/=]/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

/**
 * Verify that a base64 payload begins with the exact PDF header ("%PDF-").
 */
export function isValidPdfBase64(base64Data?: string): boolean {
  if (!base64Data) return false;
  const stripped = base64Data.includes(',')
    ? base64Data.split(',')[1]
    : base64Data;
  return stripped.trim().startsWith('JVBERi0');
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function openResumeDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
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

export async function saveOriginalResumeBinary(
  record: StoredResumeBinary
): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, RESUME_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    console.warn('Could not persist resume binary to IndexedDB:', err);
  }
}

export async function loadOriginalResumeBinary(): Promise<StoredResumeBinary | null> {
  try {
    const db = await openResumeDb();
    const record = await new Promise<StoredResumeBinary | null>(
      (resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(RESUME_RECORD_KEY);
        req.onsuccess = () =>
          resolve((req.result as StoredResumeBinary) || null);
        req.onerror = () => reject(req.error);
      }
    );
    db.close();
    return record;
  } catch (err) {
    console.warn('Could not load resume binary from IndexedDB:', err);
    return null;
  }
}

export async function clearOriginalResumeBinary(): Promise<void> {
  try {
    const db = await openResumeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RESUME_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}
