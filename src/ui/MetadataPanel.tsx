import { useEffect, useMemo, useState } from 'react';
import type { Book } from '../epub/book';
import { readMetadata, setCover, writeMetadata, type Metadata } from '../epub/metadata';
import type { FileMap } from '../epub/zip';
import { useI18n } from '../i18n';
import { prepareCover } from './image';

interface Props {
  book: Book;
  onCommit(files: FileMap, mergeKey: string): void;
}

interface Form {
  title: string;
  authors: string;
  language: string;
  description: string;
  publisher: string;
  date: string;
  identifier: string;
  subjects: string;
}

const toForm = (m: Metadata): Form => ({
  ...m,
  authors: m.authors.join('; '),
  subjects: m.subjects.join('; '),
});

const split = (s: string) => s.split(';').map((x) => x.trim()).filter(Boolean);

const LANGS = ['it', 'en', 'fr', 'de', 'es', 'pt', 'nl', 'la'];

export function MetadataPanel({ book, onCommit }: Props) {
  const { t } = useI18n();
  const stored = useMemo(() => toForm(readMetadata(book)), [book]);
  const [form, setForm] = useState<Form>(stored);
  const [saved, setSaved] = useState(false);
  useEffect(() => setForm(stored), [stored]);

  const dirty = (Object.keys(form) as (keyof Form)[]).some((k) => form[k] !== stored[k]);

  const coverUrl = useMemo(() => {
    const bytes = book.coverPath ? book.files.get(book.coverPath) : undefined;
    if (!bytes) return undefined;
    const type = book.manifest.find((m) => m.path === book.coverPath)?.mediaType ?? 'image/*';
    return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  }, [book]);
  useEffect(() => () => {
    if (coverUrl) URL.revokeObjectURL(coverUrl);
  }, [coverUrl]);

  const save = () => {
    onCommit(
      writeMetadata(book, {
        ...form,
        authors: split(form.authors),
        subjects: split(form.subjects),
      }),
      'metadata',
    );
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  };

  const field = (key: keyof Form, label: string, hint?: string, multiline = false) => (
    <label className="field">
      <span>
        {label}
        {hint && <small> · {hint}</small>}
      </span>
      {multiline ? (
        <textarea rows={4} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      ) : (
        <input
          value={form[key]}
          list={key === 'language' ? 'ek-langs' : undefined}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      )}
    </label>
  );

  return (
    <div className="panel-body">
      <div className="cover-row">
        {coverUrl ? <img src={coverUrl} alt={t('meta.cover')} className="cover-thumb" /> : <div className="cover-thumb empty">{t('meta.noCover')}</div>}
        <label className="button secondary">
          {coverUrl ? t('meta.changeCover') : t('meta.addCover')}
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              const { bytes, mediaType } = await prepareCover(file);
              onCommit(setCover(book, bytes, mediaType), 'cover');
            }}
          />
        </label>
      </div>
      {field('title', t('meta.title'))}
      {field('authors', t('meta.authors'), t('meta.authorsHint'))}
      {field('language', t('meta.language'), t('meta.languageHint'))}
      <datalist id="ek-langs">
        {LANGS.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      {field('description', t('meta.description'), undefined, true)}
      {field('publisher', t('meta.publisher'))}
      {field('date', t('meta.date'), t('meta.dateHint'))}
      {field('identifier', t('meta.identifier'))}
      {field('subjects', t('meta.subjects'), t('meta.authorsHint'))}
      <button type="button" className="button" disabled={!dirty} onClick={save}>
        {saved && !dirty ? t('meta.saved') : t('meta.save')}
      </button>
    </div>
  );
}
