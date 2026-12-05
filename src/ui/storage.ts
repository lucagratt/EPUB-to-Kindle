// Autosave in IndexedDB. Some browsers (private mode, sandboxed frames)
// refuse storage: every call is wrapped so the app keeps working without it.

import { del, get, set } from 'idb-keyval';
import type { FileMap } from '../epub/zip';

const KEY = 'ek-session';

export interface Session {
  fileName: string;
  files: [string, Uint8Array][];
  original: [string, Uint8Array][];
  savedAt: number;
}

export async function loadSession(): Promise<Session | undefined> {
  try {
    return await get<Session>(KEY);
  } catch {
    return undefined;
  }
}

export async function saveSession(fileName: string, files: FileMap, original: FileMap): Promise<boolean> {
  try {
    await set(KEY, { fileName, files: [...files], original: [...original], savedAt: Date.now() } satisfies Session);
    return true;
  } catch {
    return false;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await del(KEY);
  } catch {
    // nothing to clear
  }
}
