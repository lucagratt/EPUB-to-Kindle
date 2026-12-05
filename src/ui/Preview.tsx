// Chapter preview in an iframe: paginated like an e-reader in "read" mode,
// scrolling with editable paragraphs in "edit" mode.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { Book } from '../epub/book';
import { editableBlocks, loadChapter, ResourceUrls, rewriteResources, saveChapterBody } from '../epub/chapter';
import { dirname, isExternal, resolvePath } from '../epub/paths';
import type { FileMap } from '../epub/zip';
import { useI18n } from '../i18n';

export type Mode = 'read' | 'edit';
export type Theme = 'light' | 'sepia' | 'dark';
export const DEVICES = {
  ereader6: { w: 380, h: 507 },
  ereader7: { w: 420, h: 560 },
  phone: { w: 360, h: 720 },
  tablet: { w: 600, h: 800 },
} as const;
export type DeviceId = keyof typeof DEVICES;

const PAD = 24;

export interface PreviewHandle {
  /** Save pending text edits now. */
  flush(): void;
}

interface Props {
  book: Book;
  path: string;
  mode: Mode;
  device: DeviceId;
  fontScale: number;
  theme: Theme;
  startAtEnd: boolean;
  onCommit(files: FileMap, mergeKey: string): void;
  onNavigate(path: string): void;
  onEdge(direction: -1 | 1): void;
  /** Scroll to and highlight a block (from the text check). */
  target?: { path: string; block: number; key: number };
}

function styles(mode: Mode, w: number, h: number, fontScale: number, theme: Theme): string {
  const base = `html { font-size: ${Math.round(fontScale * 100)}% !important; }`;
  const themeCss = {
    light: 'html { background: #fff; }',
    sepia: 'html, body { background: #f4ecd8 !important; }',
    dark: 'html { background: #fff; filter: invert(1) hue-rotate(180deg); } img, svg, video { filter: invert(1) hue-rotate(180deg); }',
  }[theme];
  if (mode === 'read') {
    return `${base} ${themeCss}
html { overflow: hidden !important; height: ${h}px !important; }
body { margin: 0 !important; padding: ${PAD}px !important; height: ${h}px !important; box-sizing: border-box !important;
  column-width: ${w - 2 * PAD}px !important; column-gap: ${2 * PAD}px !important; column-fill: auto !important;
  width: auto !important; max-width: none !important; overflow: visible !important; }
img, svg, video { max-width: 100% !important; max-height: ${h - 2 * PAD}px !important; object-fit: contain; }`;
  }
  return `${base} ${themeCss}
body { margin: 0 !important; padding: ${PAD}px !important; }
img, svg, video { max-width: 100% !important; height: auto; }
[data-ek-block] { outline: 1px dashed rgba(100, 116, 139, 0.35); outline-offset: 2px; border-radius: 2px; cursor: text; }
[data-ek-block]:hover { outline-color: rgba(37, 99, 235, 0.5); }
[data-ek-block][data-ek-changed] { outline: 1px solid #d97706; }
[data-ek-block]:focus { outline: 2px solid #2563eb; background: rgba(37, 99, 235, 0.06); }
[data-ek-target] { background: rgba(217, 119, 6, 0.22) !important; outline: 2px solid #d97706 !important; transition: background 0.4s; }`;
}

export const Preview = forwardRef<PreviewHandle, Props>(function Preview(props, ref) {
  const { book, path, mode, device, fontScale, theme } = props;
  const { t } = useI18n();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [error, setError] = useState(false);
  const [scale, setScale] = useState(1);
  const { w, h } = DEVICES[device];

  // Latest props for event handlers attached to the iframe document.
  const latest = useRef(props);
  latest.current = props;
  const commitRef = useRef<() => void>(() => {});
  const lastCommitted = useRef<Uint8Array | null>(null);

  // Rebuild the iframe when the chapter bytes change from outside (undo,
  // metadata, cover), but not after our own text commits.
  const bytes = book.files.get(path);
  const lastSeen = useRef(bytes);
  const [buildKey, setBuildKey] = useState(0);
  useEffect(() => {
    if (bytes !== lastSeen.current && bytes !== lastCommitted.current) setBuildKey((k) => k + 1);
    lastSeen.current = bytes;
  }, [bytes]);

  useImperativeHandle(ref, () => ({ flush: () => commitRef.current() }), []);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, (el.clientWidth - 8) / w)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [w]);

  const goTo = useCallback(
    (p: number) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.scrollTo(p * w, 0);
      setPage(p);
    },
    [w],
  );

  useEffect(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    const win = iframe?.contentWindow;
    if (!iframe || !doc || !win) return;
    const urls = new ResourceUrls(latest.current.book.files);
    let timer: number | undefined;
    const pending = new Set<HTMLElement>();
    const originalText = new WeakMap<HTMLElement, string>();
    lastCommitted.current = null;
    setError(false);

    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();

    try {
      const src = loadChapter(latest.current.book.files, path);
      const root = src.documentElement;
      for (const attr of Array.from(root.attributes)) {
        if (['lang', 'xml:lang', 'dir'].includes(attr.name)) doc.documentElement.setAttribute(attr.name, attr.value);
      }
      rewriteResources(root, path, urls);
      const head = src.getElementsByTagName('head')[0];
      if (head) {
        for (const el of Array.from(head.children)) {
          const isSheet = el.localName === 'link' && /stylesheet/i.test(el.getAttribute('rel') ?? '');
          if (isSheet || el.localName === 'style') doc.head.appendChild(doc.importNode(el, true));
        }
      }
      const body = src.getElementsByTagName('body')[0];
      if (body) {
        for (const attr of Array.from(body.attributes)) doc.body.setAttribute(attr.name, attr.value);
        for (const child of Array.from(body.childNodes)) doc.body.appendChild(doc.importNode(child, true));
      }
    } catch {
      setError(true);
    }
    const style = doc.createElement('style');
    style.textContent = styles(mode, w, h, fontScale, theme);
    doc.head.appendChild(style);

    const measure = () => {
      if (mode !== 'read') return;
      const total = Math.max(1, Math.ceil((doc.documentElement.scrollWidth - 2) / w));
      setPages(total);
      const target = latest.current.startAtEnd ? total - 1 : 0;
      win.scrollTo(target * w, 0);
      setPage(target);
    };
    const remeasure = () => {
      if (mode !== 'read') return;
      const total = Math.max(1, Math.ceil((doc.documentElement.scrollWidth - 2) / w));
      setPages(total);
    };
    measure();
    doc.querySelectorAll('img').forEach((img) => img.addEventListener('load', remeasure));
    doc.fonts?.ready.then(remeasure).catch(() => {});
    const late = window.setTimeout(remeasure, 400);

    const commit = () => {
      window.clearTimeout(timer);
      if (!pending.size) return;
      const blocks = editableBlocks(doc.body);
      const first = [...pending][0];
      for (const el of pending) {
        // Browsers type U+00A0 for some spaces; undo that unless it was there before.
        if (!(originalText.get(el) ?? '').includes(' ')) {
          const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (n.nodeValue?.includes(' ')) n.nodeValue = n.nodeValue.replace(/ /g, ' ');
          }
        }
      }
      pending.clear();
      const current = latest.current.book;
      const files = saveChapterBody(current, path, doc.body);
      lastCommitted.current = files.get(path)!;
      latest.current.onCommit(files, `${path}#${blocks.indexOf(first)}`);
    };
    commitRef.current = commit;

    const listeners: [string, EventListener][] = [];
    const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void) => {
      doc.addEventListener(type, fn as EventListener);
      listeners.push([type, fn as EventListener]);
    };

    on('click', (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!a) return;
      e.preventDefault();
      if (mode === 'edit') return;
      const href = a.getAttribute('href') ?? '';
      if (isExternal(href)) {
        window.open(href, '_blank', 'noopener');
        return;
      }
      if (href.startsWith('#')) return;
      const target = resolvePath(dirname(path), href);
      if (latest.current.book.spine.some((s) => s.path === target)) latest.current.onNavigate(target);
    });

    if (mode === 'read') {
      on('keydown', (e) => {
        if (e.key === 'ArrowRight') nav(1);
        if (e.key === 'ArrowLeft') nav(-1);
      });
    } else {
      for (const el of editableBlocks(doc.body)) {
        el.setAttribute('contenteditable', 'true');
        el.setAttribute('spellcheck', 'true');
        el.setAttribute('data-ek-block', '');
        originalText.set(el, el.textContent ?? '');
      }
      on('beforeinput', (e) => {
        // Text only: no new paragraphs, line breaks or formatting.
        if (/^(insertParagraph|insertLineBreak|format|insertFromDrop)/.test(e.inputType)) e.preventDefault();
      });
      on('keydown', (e) => {
        if (e.key === 'Enter') e.preventDefault();
        if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) e.preventDefault();
      });
      on('paste', (e) => {
        e.preventDefault();
        const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\s*\n\s*/g, ' ');
        doc.execCommand('insertText', false, text);
      });
      on('drop', (e) => e.preventDefault());
      on('input', (e) => {
        const block = (e.target as Element | null)?.closest?.('[data-ek-block]') as HTMLElement | null;
        if (!block) return;
        block.setAttribute('data-ek-changed', '');
        pending.add(block);
        window.clearTimeout(timer);
        timer = window.setTimeout(commit, 800);
      });
      on('focusout', () => commit());
    }

    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(late);
      listeners.forEach(([type, fn]) => doc.removeEventListener(type, fn));
      commitRef.current = () => {};
      urls.revoke();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, mode, w, h, fontScale, theme, buildKey]);

  // Reveal the requested block once, after the chapter has been built.
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    const target = props.target;
    if (!target || target.path !== path || revealed.current === target.key) return;
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    const el = editableBlocks(doc.body)[target.block];
    if (!el) return;
    revealed.current = target.key;
    el.scrollIntoView({ block: 'center' });
    el.setAttribute('data-ek-target', '');
    const id = window.setTimeout(() => el.removeAttribute('data-ek-target'), 2500);
    return () => window.clearTimeout(id);
  }, [props.target, path, mode, w, h, fontScale, theme, buildKey]);

  const nav = (dir: -1 | 1) => {
    const next = latest.current.mode === 'read' ? pageRef.current + dir : -1;
    if (next < 0 || next >= pagesRef.current) {
      latest.current.onEdge(dir);
      return;
    }
    goTo(next);
  };
  const pageRef = useRef(page);
  pageRef.current = page;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    if (mode !== 'read') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight') nav(1);
      if (e.key === 'ArrowLeft') nav(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="preview">
      {mode === 'edit' && <p className="hint">{t('preview.editHint')}</p>}
      {error && <p className="error">{t('preview.error')}</p>}
      <div className="device-wrap" ref={wrapRef}>
        <div className="device" style={{ width: w * scale, height: h * scale }}>
          <iframe
            ref={iframeRef}
            title="preview"
            style={{ width: w, height: h, transform: `scale(${scale})`, transformOrigin: '0 0' }}
          />
        </div>
      </div>
      {mode === 'read' && (
        <div className="pager">
          <button type="button" onClick={() => nav(-1)} aria-label={t('preview.prev')}>
            ‹
          </button>
          <span>{t('preview.page', { page: page + 1, pages })}</span>
          <button type="button" onClick={() => nav(1)} aria-label={t('preview.next')}>
            ›
          </button>
        </div>
      )}
    </div>
  );
});
