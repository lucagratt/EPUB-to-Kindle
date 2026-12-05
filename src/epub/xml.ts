// XML / XHTML parsing and serialization helpers.

export const NS = {
  opf: 'http://www.idpf.org/2007/opf',
  dc: 'http://purl.org/dc/elements/1.1/',
  xhtml: 'http://www.w3.org/1999/xhtml',
  epub: 'http://www.idpf.org/2007/ops',
  ncx: 'http://www.daisy.org/z3986/2005/ncx/',
  container: 'urn:oasis:names:tc:opendocument:xmlns:container',
  enc: 'http://www.w3.org/2001/04/xmlenc#',
};

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

export const decodeText = (bytes: Uint8Array): string => decoder.decode(bytes).replace(/^﻿/, '');
export const encodeText = (text: string): Uint8Array => encoder.encode(text);

const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/**
 * Many EPUBs use HTML named entities (&nbsp;, &mdash;) that a strict XML
 * parser rejects because it does not load the DTD. Turn them into numeric
 * character references, which every XML parser understands.
 */
export function numericEntities(text: string): string {
  return text.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (match, name: string) => {
    if (XML_ENTITIES.has(name)) return match;
    const decoded = new DOMParser().parseFromString(`<!doctype html><body>&${name};`, 'text/html').body.textContent ?? '';
    if (!decoded || decoded === match) return match;
    return Array.from(decoded)
      .map((ch) => `&#${ch.codePointAt(0)};`)
      .join('');
  });
}

export class XmlParseError extends Error {}

/** Parse XML strictly; retry once after converting HTML named entities. */
export function parseXml(text: string, type: DOMParserSupportedType = 'application/xml'): Document {
  const attempt = (src: string) => {
    const doc = new DOMParser().parseFromString(src, type);
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  };
  const doc = attempt(text) ?? attempt(numericEntities(text));
  if (!doc) throw new XmlParseError('Invalid XML');
  return doc;
}

/** Serialize an XML document, keeping the XML declaration if the source had one. */
export function serializeXml(doc: Document, originalText?: string): string {
  const body = new XMLSerializer().serializeToString(doc);
  const hadDecl = originalText ? /^\s*<\?xml/.test(originalText) : true;
  return hadDecl && !body.startsWith('<?xml') ? `<?xml version="1.0" encoding="utf-8"?>\n${body}` : body;
}

/** Child elements of `parent` with the given namespace and local name. */
export function childrenNS(parent: Element, ns: string, local: string): Element[] {
  return Array.from(parent.children).filter((el) => el.namespaceURI === ns && el.localName === local);
}

export function firstNS(root: Document | Element, ns: string, local: string): Element | null {
  return root.getElementsByTagNameNS(ns, local)[0] ?? null;
}
