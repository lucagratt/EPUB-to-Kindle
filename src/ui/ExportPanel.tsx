import { useMemo, useState } from 'react';
import { type Book } from '../epub/book';
import { MB, runChecks, type CheckLevel } from '../epub/checks';
import { readMetadata } from '../epub/metadata';
import { writeEpub, type FileMap } from '../epub/zip';
import { useI18n, type MessageKey } from '../i18n';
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

interface Props {
  book: Book;
  /** Save pending edits and return the latest files. */
  prepare(): FileMap;
}

export function ExportPanel({ book, prepare }: Props) {
  const { t } = useI18n();
  const data = useMemo(() => writeEpub(book.files), [book]);
  const checks = useMemo(() => runChecks(book, data.length), [book, data]);
  const errors = checks.filter((c) => c.level === 'error').length;
  const name = fileNameFor(book);
  const makeFile = (bytes: Uint8Array) => new File([bytes as BlobPart], name, { type: 'application/epub+zip' });
  const [canShare] = useState(
    () => typeof navigator !== 'undefined' && !!navigator.canShare?.({ files: [makeFile(new Uint8Array(1))] }),
  );
  const latestFile = () => makeFile(writeEpub(prepare()));

  const [status, setStatus] = useState<MessageKey | null>(null);
  const download = async () => {
    setStatus(null);
    const outcome = await saveFile(name, writeEpub(prepare()), 'application/epub+zip');
    if (outcome === 'declined') setStatus('export.declined');
    if (outcome === 'failed') setStatus('export.failed');
  };


  return (
    <div className="panel-body">
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id} className={`check ${c.level}`}>
            <span className="icon" aria-hidden>
              {ICON[c.level]}
            </span>
            <span>{t(c.key as never, c.params)}</span>
          </li>
        ))}
      </ul>
      {errors > 0 && <p className="error small">{t('export.hasErrors')}</p>}
      <button type="button" className="button" onClick={download}>
        {t('export.download')}
      </button>
      {status && <p className="muted small">{t(status)}</p>}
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
