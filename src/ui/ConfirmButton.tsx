// A button that asks for confirmation in place, instead of window.confirm
// (which some embedding hosts block).

import { useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';

interface Props {
  label: ReactNode;
  question: string;
  disabled?: boolean;
  onConfirm(): void;
}

export function ConfirmButton({ label, question, disabled, onConfirm }: Props) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const id = window.setTimeout(() => setAsking(false), 8000);
    return () => window.clearTimeout(id);
  }, [asking]);

  if (!asking) {
    return (
      <button type="button" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={question}>
      <span className="confirm-q">{question}</span>
      <button
        type="button"
        className="danger"
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {t('confirm.yes')}
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        {t('confirm.no')}
      </button>
    </span>
  );
}
