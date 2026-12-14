import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  Code2,
  FoldVertical,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Info,
  Lightbulb,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Sigma,
  Table as TableIcon,
  TriangleAlert,
  CircleAlert,
  CalendarClock,
} from 'lucide-react';
import { slashPluginKey } from '../../editor/extensions/slash-command';
import { insertCallout } from '../../editor/extensions/callout';
import { insertDetails } from '../../editor/extensions/details';
import { toggleOrderedListContinue } from '../../editor/list-commands';

interface SlashMenuProps {
  editor: Editor | null;
  onInsertReminder?: () => void;
  onInsertMath?: (displayMode: boolean) => void;
  onInsertImage?: () => void;
}

interface SlashItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: typeof Heading1;
  run: (editor: Editor) => void;
}

/**
 * Floating `/` command palette. Items run after deleting the `/query` range so
 * the trigger never ends up in the document.
 */
export function SlashMenu({ editor, onInsertReminder, onInsertMath, onInsertImage }: SlashMenuProps) {
  const [, setTick] = useState(0);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const sync = () => setTick((value) => value + 1);
    editor.on('transaction', sync);
    editor.on('selectionUpdate', sync);
    return () => {
      editor.off('transaction', sync);
      editor.off('selectionUpdate', sync);
    };
  }, [editor]);

  const state = editor ? slashPluginKey.getState(editor.state) : null;

  const items = useMemo<SlashItem[]>(() => {
    const list: SlashItem[] = [
      {
        id: 'h1',
        label: '标题 1',
        hint: '大标题',
        keywords: 'h1 heading 标题',
        icon: Heading1,
        run: (instance) => instance.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        label: '标题 2',
        hint: '章节',
        keywords: 'h2 heading 标题',
        icon: Heading2,
        run: (instance) => instance.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        label: '标题 3',
        hint: '小节',
        keywords: 'h3 heading 标题',
        icon: Heading3,
        run: (instance) => instance.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: 'bullet',
        label: '无序列表',
        hint: '• 列表',
        keywords: 'bullet list ul 列表',
        icon: List,
        run: (instance) => instance.chain().focus().toggleBulletList().run(),
      },
      {
        id: 'ordered',
        label: '有序列表',
        hint: '1. 列表',
        keywords: 'ordered list ol 数字',
        icon: ListOrdered,
        run: (instance) => toggleOrderedListContinue(instance),
      },
      {
        id: 'task',
        label: '任务列表',
        hint: '待办',
        keywords: 'task todo checkbox 任务',
        icon: ListChecks,
        run: (instance) => instance.chain().focus().toggleTaskList().run(),
      },
      {
        id: 'quote',
        label: '引用',
        hint: '引用块',
        keywords: 'quote blockquote 引用',
        icon: Quote,
        run: (instance) => instance.chain().focus().toggleBlockquote().run(),
      },
      {
        id: 'callout-note',
        label: '提示块',
        hint: 'NOTE',
        keywords: 'note callout alert 提示块 注意',
        icon: Info,
        run: (instance) =>
          instance.chain().focus().command(({ state, dispatch }) => insertCallout(state, dispatch, 'note')).run(),
      },
      {
        id: 'callout-tip',
        label: '提示',
        hint: 'TIP',
        keywords: 'tip callout 提示',
        icon: Lightbulb,
        run: (instance) =>
          instance.chain().focus().command(({ state, dispatch }) => insertCallout(state, dispatch, 'tip')).run(),
      },
      {
        id: 'callout-warning',
        label: '警告',
        hint: 'WARNING',
        keywords: 'warning alert 警告',
        icon: TriangleAlert,
        run: (instance) =>
          instance
            .chain()
            .focus()
            .command(({ state, dispatch }) => insertCallout(state, dispatch, 'warning'))
            .run(),
      },
      {
        id: 'callout-important',
        label: '重要',
        hint: 'IMPORTANT',
        keywords: 'important alert 重要',
        icon: CircleAlert,
        run: (instance) =>
          instance
            .chain()
            .focus()
            .command(({ state, dispatch }) => insertCallout(state, dispatch, 'important'))
            .run(),
      },
      {
        id: 'toggle',
        label: '折叠',
        hint: 'details',
        keywords: 'toggle details fold 折叠 折叠块',
        icon: FoldVertical,
        run: (instance) =>
          instance.chain().focus().command(({ state, dispatch }) => insertDetails(state, dispatch)).run(),
      },
      {
        id: 'code',
        label: '代码块',
        hint: '```',
        keywords: 'code fence 代码',
        icon: Code2,
        run: (instance) => instance.chain().focus().toggleCodeBlock().run(),
      },
      {
        id: 'table',
        label: '表格',
        hint: '3×3',
        keywords: 'table 表格',
        icon: TableIcon,
        run: (instance) =>
          instance.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        id: 'hr',
        label: '分割线',
        hint: '---',
        keywords: 'hr rule 分割线',
        icon: Minus,
        run: (instance) => instance.chain().focus().setHorizontalRule().run(),
      },
    ];

    if (onInsertMath) {
      list.push(
        {
          id: 'math-inline',
          label: '行内公式',
          hint: '$...$',
          keywords: 'math latex tex 公式',
          icon: Sigma,
          run: () => onInsertMath(false),
        },
        {
          id: 'math-block',
          label: '块级公式',
          hint: '$$...$$',
          keywords: 'math latex tex 公式',
          icon: Sigma,
          run: () => onInsertMath(true),
        },
      );
    }

    if (onInsertImage) {
      const at = list.findIndex((item) => item.id === 'callout-note');
      list.splice(at === -1 ? list.length : at, 0, {
        id: 'image',
        label: '图片',
        hint: '插入图片',
        keywords: 'image img picture 图片 图像',
        icon: ImageIcon,
        run: () => onInsertImage(),
      });
    }

    if (onInsertReminder) {
      list.push({
        id: 'reminder',
        label: '提醒',
        hint: '任务 + 时间',
        keywords: 'remind 提醒 日历',
        icon: CalendarClock,
        run: () => onInsertReminder(),
      });
    }

    return list;
  }, [onInsertImage, onInsertMath, onInsertReminder]);

  const filtered = useMemo(() => {
    const query = (state?.query ?? '').toLowerCase();
    if (!query) return items;
    return items.filter(
      (item) =>
        item.label.includes(query) ||
        item.hint.includes(query) ||
        item.keywords.includes(query) ||
        item.id.includes(query),
    );
  }, [items, state?.query]);

  useEffect(() => {
    setIndex(0);
  }, [state?.query, state?.active]);

  const apply = useCallback(
    (item: SlashItem) => {
      if (!editor) return;
      const current = slashPluginKey.getState(editor.state);
      if (!current?.active) return;
      editor.chain().focus().deleteRange({ from: current.from, to: current.to }).run();
      item.run(editor);
    },
    [editor],
  );

  useEffect(() => {
    if (!editor || !state?.active || filtered.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setIndex((value) => (value + 1) % filtered.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setIndex((value) => (value - 1 + filtered.length) % filtered.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        apply(filtered[Math.min(index, filtered.length - 1)]);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editor, state?.active, filtered, index, apply]);

  if (!editor || !state?.active) return null;

  let top = 0;
  let left = 0;
  try {
    const coords = editor.view.coordsAtPos(state.to);
    const host = editor.view.dom.getBoundingClientRect();
    top = coords.bottom - host.top + 6;
    left = Math.max(0, coords.left - host.left);
  } catch {
    return null;
  }

  return (
    <div
      className="gp-slash-menu absolute z-30 w-56 overflow-hidden rounded-lg border py-1 shadow-lg"
      style={{
        top,
        left,
        background: 'var(--gp-bg)',
        borderColor: 'var(--gp-border)',
      }}
    >
      {filtered.length === 0 ? (
        <div className="px-2.5 py-2 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
          无匹配
        </div>
      ) : null}
      {filtered.map((item, itemIndex) => {
        const Icon = item.icon;
        const active = itemIndex === index;
        return (
          <button
            key={item.id}
            type="button"
            className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs"
            style={{
              background: active ? 'var(--gp-accent-soft)' : 'transparent',
              color: active ? 'var(--gp-accent)' : 'var(--gp-text)',
            }}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setIndex(itemIndex)}
            onClick={() => apply(item)}
          >
            <Icon size={13} style={{ color: 'var(--gp-text-muted)' }} />
            <span className="flex-1">{item.label}</span>
            <span style={{ color: 'var(--gp-text-muted)' }}>{item.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
