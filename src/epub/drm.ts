// Detect DRM-protected EPUBs. The app never removes protection: it only
// recognises it, so it can stop with a clear message.

import { decodeText, NS, parseXml } from './xml';
import type { FileMap } from './zip';

// Font obfuscation is not DRM: it only scrambles embedded fonts and is
// allowed (and common) in normal EPUBs.
const FONT_OBFUSCATION = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);

export function detectDrm(files: FileMap): boolean {
  // Adobe ADEPT, Apple FairPlay, Barnes & Noble markers.
  if (files.has('META-INF/rights.xml') || files.has('META-INF/sinf.xml')) return true;

  const enc = files.get('META-INF/encryption.xml');
  if (!enc) return false;
  try {
    const doc = parseXml(decodeText(enc));
    const methods = Array.from(doc.getElementsByTagNameNS(NS.enc, 'EncryptionMethod'));
    if (!methods.length) return false;
    return methods.some((m) => !FONT_OBFUSCATION.has(m.getAttribute('Algorithm') ?? ''));
  } catch {
    // An unreadable encryption.xml is suspicious: treat it as protected.
    return true;
  }
}
