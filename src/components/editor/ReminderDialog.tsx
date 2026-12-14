import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Trash2 } from 'lucide-react';
import {
  formatRelativeTime,
  formatReminderValue,
  parseNaturalReminder,
  reminderPresets,
  toReminderValue,
} from '../../utils/reminder-time';

export type ReminderDialogMode = 'create' | 'edit';

interface ReminderDialogProps {
  mode: ReminderDialogMode;
  /** Existing `YYYY-MM-DD HH:mm` value when editing. */
  initialValue?: string;
  /** Viewport coordinates for the caret / chip. */
  anchor: { top: number; left: number };
  onCancel: () => void;
  /** Receives `YYYY-MM-DD HH:mm`. */
  onConfirm: (value: string) => void;
  onRemove?: () => void;
}

function toInputValue(date: Date): string {
  return formatReminderValue(date).replace(' ', 'T');
}

function defaultInputValue(): string {
  const presets = reminderPresets();
  return toInputValue(presets[0]?.date ?? new Date(Date.now() + 60 * 60 * 1000));
}

function toInputValueFromText(value?: string): string {
  if (!value) return defaultInputValue();
  return value.trim().replace(' ', 'T');
}

/**
 * Caret-anchored reminder picker — natural language + presets, no modal.
 */
export function ReminderDialog({
  mode,
  initialValue,
  anchor,
  onCancel,
  onConfirm,
  onRemove,
}: ReminderDialogProps) {
  const [value, setValue] = useState(() => toInputValueFromText(initialValue));
  const [phrase, setPhrase] = useState('');
  const [phraseError, setPhraseError] = useState<string | null>(null);
  const phraseRef = useRef<HTMLInputElement>(null);
  const presets = useMemo(() => reminderPresets(), []);

  useEffect(() => {
    phraseRef.current?.focus();
    phraseRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const due = value ? new Date(value) : null;
  const valid = due !== null && !Number.isNaN(due.getTime());
  const relative = valid ? formatRelativeTime(due.getTime() / 1000) : null;
  const isPast = valid && due.getTime() < Date.now();

  const applyPhrase = (): Date | null => {
    const parsed = parseNaturalReminder(phrase);
    if (!parsed) {
      setPhraseError('没看懂，试试「明天 9:00」「1小时后」「下周五」');
      return null;
    }
    setPhraseError(null);
    setValue(toInputValue(parsed));
    setPhrase(formatReminderValue(parsed));
    return parsed;
  };

  const top = Math.min(anchor.top + 10, window.innerHeight - 280);
  const left = Math.min(Math.max(8, anchor.left), window.innerWidth - 360);

  return (
    <>
      <div className="fixed inset-x-0 bottom-0 top-12 z-[79]" onMouseDown={onCancel} />
      <div
        className="gp-dialog fixed z-[80] w-[340px] rounded-lg border p-3 shadow-xl"
        style={{
          top,
          left,
          background: 'var(--gp-bg)',
          borderColor: 'var(--gp-border)',
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2">
          <CalendarClock size={14} style={{ color: 'var(--gp-accent)' }} />
          <div className="text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
            {mode === 'edit' ? '修改提醒' : '设置提醒'}
          </div>
        </div>

        <input
          ref={phraseRef}
          className="w-full rounded border px-2.5 py-1.5 text-sm outline-none"
          style={{
            background: 'var(--gp-bg-muted)',
            borderColor: phraseError ? 'var(--gp-danger)' : 'var(--gp-border)',
            color: 'var(--gp-text)',
          }}
          placeholder="明天 9:00 / 1小时后 / 下周五下午"
          value={phrase}
          onChange={(event) => {
            setPhrase(event.target.value);
            setPhraseError(null);
            const parsed = parseNaturalReminder(event.target.value);
            if (parsed) setValue(toInputValue(parsed));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              // Never close on an unparseable phrase: that silently saved the
              // previous/default time even though the input said otherwise.
              if (phrase.trim()) {
                const parsed = applyPhrase();
                if (!parsed) return;
                onConfirm(formatReminderValue(parsed));
                return;
              }
              if (value) onConfirm(toReminderValue(value));
            }
          }}
        />

        {phraseError && (
          <div className="mt-1 text-[11px]" style={{ color: 'var(--gp-danger)' }}>
            {phraseError}
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1">
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="rounded px-2 py-1 text-[11px]"
              style={{
                background: 'var(--gp-bg-muted)',
                color: 'var(--gp-text)',
                border: '1px solid var(--gp-border)',
              }}
              onClick={() => {
                setValue(toInputValue(preset.date));
                setPhrase(formatReminderValue(preset.date));
                setPhraseError(null);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <input
          type="datetime-local"
          className="mt-2 w-full rounded border px-2.5 py-1.5 text-xs outline-none"
          style={{
            background: 'var(--gp-bg-muted)',
            borderColor: 'var(--gp-border)',
            color: 'var(--gp-text)',
          }}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setPhrase(toReminderValue(event.target.value));
          }}
        />

        {valid && relative && (
          <div
            className="mt-1.5 text-[11px]"
            style={{ color: isPast ? 'var(--gp-danger)' : 'var(--gp-text-muted)' }}
          >
            {isPast
              ? `该时间已过去（${relative}），保存后会立即提醒`
              : relative}
          </div>
        )}

        <div className="mt-3 flex items-center justify-end gap-2">
          {mode === 'edit' && onRemove && (
            <button
              type="button"
              className="mr-auto flex items-center gap-1 rounded px-2 py-1 text-xs"
              style={{ color: 'var(--gp-danger)' }}
              onClick={onRemove}
            >
              <Trash2 size={12} />
              移除
            </button>
          )}
          <button
            type="button"
            className="rounded px-2.5 py-1 text-xs"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="rounded px-2.5 py-1 text-xs text-white disabled:opacity-40"
            style={{ background: 'var(--gp-accent)' }}
            disabled={!value}
            onClick={() => value && onConfirm(toReminderValue(value))}
          >
            确定
          </button>
        </div>
      </div>
    </>
  );
}
