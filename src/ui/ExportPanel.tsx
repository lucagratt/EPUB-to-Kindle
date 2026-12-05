import { useMemo, useState } from 'react';
import { parseBook, type Book } from '../epub/book';
import { FIX_ORDER, MB, runChecks, type CheckLevel, type CheckResult, type FixId } from '../epub/checks';
import { readMetadata, setCover } from '../epub/metadata';
import { fixDuplicateIds, fixEncoding, generateToc, removeBrokenReferences, removeScripts, repairXhtml, setLanguage } from '../epub/repair';
import { writeEpub, type FileMap } from '../epub/zip';
import { useI18n, type MessageKey } from '../i18n';
import { generateCover } from './cover';
import {
  convertMathml,
  convertSvg,
  flattenFootnotes,
  makeReflowable,
  removeFonts,
  removeInteractive,
  removeInvalidImages,
  removeMedia,
  removeRemote,
  renameOddFiles,
  shrinkImages,
  simplifyCss,
} from '../epub/kindle';
import { rasterizeSvg, resizeImage } from './raster';
import { saveFile } from './host';

const SEND_TO_KINDLE = 'https://www.amazon.com/sendtokindle';

const ICON: Record<CheckLevel, string> = { ok: '✓', warning: '!', error: '✕' };

export function fileNameFor(book: Book): string {
  const title = readMetadata(book).title || 'book';
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `${slug || 'book'}.epub`;
}

/** Apply one fix to a book. */
async function applyFix(book: Book, fix: FixId, check: CheckResult): Promise<FileMap> {
  switch (fix) {
    case 'encoding':
      return fixEncoding(book);
    case 'repair-xhtml':
      return repairXhtml(book).files;
    case 'broken':
      return removeBrokenReferences(book);
    case 'scripts':
      return removeScripts(book);
    case 'toc':
      return generateToc(book);
    case 'duplicate-ids':
      return fixDuplicateIds(book);
    case 'filenames':
      return renameOddFiles(book);
    case 'invalid-images':
      return removeInvalidImages(book);
    case 'interactive':
      return removeInteractive(book);
    case 'remote':
      return removeRemote(book);
    case 'media':
      return removeMedia(book);
    case 'fonts':
      return removeFonts(book);
    case 'svg':
      return convertSvg(book, rasterizeSvg);
    case 'mathml':
      return convertMathml(book);
    case 'footnotes':
      return flattenFootnotes(book);
    case 'css':
      return simplifyCss(book);
    case 'layout':
      return makeReflowable(book);
    case 'images':
      return shrinkImages(book, resizeImage);
    case 'language':
      return setLanguage(book, String(check.params?.lang ?? ''));
    case 'cover': {
      const meta = readMetadata(book);
      const { bytes, mediaType } = await generateCover(meta.title, meta.authors.join(', '));
      return setCover(book, bytes, mediaType);
    }
  }
}

interface Props {
  book: Book;
  /** Save pending edits and return the latest files. */
  prepare(): FileMap;
  onCommit(files: FileMap, key: string): void;
}

export function ExportPanel({ book, prepare, onCommit }: Props) {
  const { t } = useI18n();
  const data = useMemo(() => writeEpub(book.files), [book]);
  const checks = useMemo(() => runChecks(book, data.length), [book, data]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = checks.filter((c) => c.level === 'error').length;
  const fixable = checks.filter((c) => c.fix);
  const name = fileNameFor(book);
  const makeFile = (bytes: Uint8Array) => new File([bytes as BlobPart], name, { type: 'application/epub+zip' });
  const [canShare] = useState(
    () => typeof navigator !== 'undefined' && !!navigator.canShare?.({ files: [makeFile(new Uint8Array(1))] }),
  );
  const latestFile = () => makeFile(writeEpub(prepare()));

  const download = async () => {
    setStatus(null);
    const outcome = await saveFile(name, writeEpub(prepare()), 'application/epub+zip');
    if (outcome === 'declined') setStatus(t('export.declined'));
    if (outcome === 'failed') setStatus(t('export.failed'));
  };

  const fixOne = async (check: CheckResult) => {
    if (!check.fix) return;
    setBusy(true);
    try {
      const latest = parseBook(prepare());
      onCommit(await applyFix(latest, check.fix, check), `fix-${check.fix}-${Date.now()}`);
      setStatus(t('fix.done', { what: t(`fix.${check.fix}` as MessageKey, check.params) }));
    } catch {
      setStatus(t('fix.failed'));
    } finally {
      setBusy(false);
    }
  };

  // Each fix can reveal new problems (a repaired chapter may contain broken
  // links), so checks are re-run after every step, in a fixed order.
  const fixAll = async () => {
    setBusy(true);
    try {
      let current = parseBook(prepare());
      const done = new Set<FixId>();
      for (let round = 0; round < FIX_ORDER.length * 2; round++) {
        const pending = runChecks(current).filter((c) => c.fix && !done.has(c.fix));
        const next = FIX_ORDER.map((f) => pending.find((c) => c.fix === f)).find(Boolean);
        if (!next) break;
        done.add(next.fix!);
        current = parseBook(await applyFix(current, next.fix!, next));
      }
      onCommit(current.files, `fix-all-${Date.now()}`);
      setStatus(t('fix.allDone', { count: done.size }));
    } catch {
      setStatus(t('fix.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel-body">
      {fixable.length > 1 && (
        <button type="button" className="button" disabled={busy} onClick={fixAll}>
          {t('fix.all', { count: fixable.length })}
        </button>
      )}
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id} className={`check ${c.level}`}>
            <span className="icon" aria-hidden>
              {ICON[c.level]}
            </span>
            <span className="check-text">
              {t(c.key as MessageKey, c.params)}
              {c.fix && (
                <button type="button" className="fix-button" disabled={busy} onClick={() => fixOne(c)}>
                  {t(`fix.${c.fix}` as MessageKey, c.params)}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {status && <p className="small ok-text">{status}</p>}
      {errors > 0 && <p className="error small">{t('export.hasErrors')}</p>}
      <p className="small muted">{t('fix.note')}</p>
      <button type="button" className="button" onClick={download}>
        {t('export.download')}
      </button>
      <p className="muted small">{t('export.size', { mb: (data.length / MB).toFixed(2) })}</p>
      <h3>{t('export.sendTitle')}</h3>
      <p className="small">{t('export.sendSteps')}</p>
      <a className="button secondary" href={SEND_TO_KINDLE} target="_blank" rel="noopener noreferrer">
        {t('export.openSend')} ↗
      </a>
      {canShare && (
        <button
          type="button"
          className="button secondary"
          onClick={async () => {
            try {
              await navigator.share({ files: [latestFile()] });
            } catch {
              // the user closed the share sheet
            }
          }}
        >
          {t('export.share')}
        </button>
      )}
      <p className="muted small">{t('export.limits')}</p>
    </div>
  );
}
