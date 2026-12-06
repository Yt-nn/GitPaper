import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { formatRelativeTime } from '../../utils/reminder-time';

export interface ReminderOptions {
  /** Called when the user clicks a reminder chip. */
  onEdit: (from: number, to: number, value: string) => void;
}

export const reminderPluginKey = new PluginKey('gp-reminder');

/**
 * `@提醒(2026-12-05 09:00)` / `@remind(2026-12-05T09:00)`.
 *
 * Full-width `＠`, `（`, `）` and `：` are accepted because a Chinese IME
 * produces them easily. Kept in sync with the Rust parser in
 * `services/index.rs`.
 */
const REMINDER_PATTERN =
  /[@＠](?:提醒|remind)\s*[（(]\s*(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{1,2}[:：]\d{2}))?\s*[）)]/gi;

const CALENDAR_ICON =
  '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/></svg>';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function normalizeTime(value?: string): string {
  if (!value) return '09:00';
  const [hour, minute] = value.replace('：', ':').split(':');
  return `${hour.trim().padStart(2, '0')}:${minute.trim()}`;
}

function parseDue(date: string, time: string): Date | null {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if ([year, month, day, hour, minute].some((part) => Number.isNaN(part))) return null;

  const due = new Date(year, month - 1, day, hour, minute, 0, 0);
  // Reject rolled-over dates such as 2026-02-31 instead of silently editing.
  if (
    due.getFullYear() !== year ||
    due.getMonth() !== month - 1 ||
    due.getDate() !== day ||
    due.getHours() !== hour ||
    due.getMinutes() !== minute
  ) {
    return null;
  }
  return due;
}

function labelFor(due: Date): string {
  const now = new Date();
  const year = due.getFullYear() !== now.getFullYear() ? `${due.getFullYear()}年` : '';
  return `${year}${due.getMonth() + 1}月${due.getDate()}日 ${pad(due.getHours())}:${pad(
    due.getMinutes(),
  )}`;
}

function createChip(
  due: Date,
  value: string,
  rawLength: number,
  getPos: () => number | undefined,
  options: ReminderOptions,
): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'gp-reminder-chip';
  if (due.getTime() < Date.now()) chip.classList.add('is-overdue');
  chip.contentEditable = 'false';
  chip.title = `提醒时间：${value}（${formatRelativeTime(due.getTime() / 1000)}）· 点击修改`;

  const icon = document.createElement('span');
  icon.className = 'gp-reminder-chip-icon';
  icon.innerHTML = CALENDAR_ICON;

  const label = document.createElement('span');
  label.textContent = labelFor(due);

  chip.append(icon, label);

  // Prevent ProseMirror from moving the caret into the hidden marker when the
  // chip is pressed; a plain click still opens the editor dialog.
  chip.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  chip.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const pos = getPos();
    if (typeof pos === 'number') options.onEdit(pos, pos + rawLength, value);
  });

  return chip;
}

function buildDecorations(doc: PMNode, options: ReminderOptions): DecorationSet | null {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos, parent) => {
    if (!node.isText || !node.text) return;
    if (node.marks.some((mark) => mark.type.name === 'code')) return;
    if (parent && (parent.type.name === 'codeBlock' || parent.type.name === 'rawBlock')) return;

    REMINDER_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = REMINDER_PATTERN.exec(node.text)) !== null) {
      const time = normalizeTime(match[2]);
      const due = parseDue(match[1], time);
      if (!due) continue;

      const from = pos + match.index;
      const to = from + match[0].length;
      const rawLength = match[0].length;
      const value = `${match[1]} ${time}`;

      // The source stays in the document (and in the Markdown file); only the
      // rendered chip is visible while editing.
      decorations.push(Decoration.inline(from, to, { class: 'gp-reminder-source' }));
      decorations.push(
        Decoration.widget(from, (_view, getPos) => createChip(due, value, rawLength, getPos, options), {
          side: -1,
        }),
      );
    }
  });

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : null;
}

/**
 * Renders `@提醒(...)` as a clickable chip without changing the document
 * schema. Decorations keep the Markdown source untouched, so serialization and
 * round-trips stay exactly as they were.
 */
export const ReminderExtension = Extension.create<ReminderOptions>({
  name: 'gpReminder',

  addOptions() {
    return { onEdit: () => undefined };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin({
        key: reminderPluginKey,
        props: {
          decorations: (state) => buildDecorations(state.doc, options),
        },
      }),
    ];
  },
});
