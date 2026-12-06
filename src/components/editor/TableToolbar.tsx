import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Columns3,
  Rows3,
  TableProperties,
  Trash2,
} from 'lucide-react';

interface TableToolbarProps {
  editor: Editor | null;
}

interface Position {
  top: number;
  left: number;
}

/**
 * Floating toolbar shown while the caret is inside a table.
 *
 * Clicking a table puts the caret in a cell, so there is no way to "select the
 * whole table" with the mouse alone — Backspace then just edits text. This
 * toolbar gives an explicit delete action plus the usual row/column operations.
 */
export function TableToolbar({ editor }: TableToolbarProps) {
  const [position, setPosition] = useState<Position | null>(null);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const update = () => {
      if (!editor.isEditable || !editor.isActive('table')) {
        setPosition(null);
        return;
      }
      // `domAtPos` may return a text node, so walk up to the enclosing element
      // before looking for the table.
      const { from } = editor.state.selection;
      const dom = editor.view.domAtPos(from).node;
      const element =
        dom instanceof HTMLElement ? dom : (dom.parentElement ?? null);
      const table = element?.closest('table');
      if (!table) {
        setPosition(null);
        return;
      }
      const rect = table.getBoundingClientRect();
      const host = editor.view.dom.getBoundingClientRect();
      const next = {
        top: rect.top - host.top - 38,
        left: Math.max(0, rect.left - host.left),
      };
      // A transaction fires on every keystroke; storing a fresh object each time
      // would re-render the editor on every character typed inside a table.
      setPosition((previous) =>
        previous && previous.top === next.top && previous.left === next.left ? previous : next,
      );
    };

    update();
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('focus', update);
    editor.on('blur', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('focus', update);
      editor.off('blur', update);
    };
  }, [editor]);

  if (!editor || !position) return null;

  const run = (action: () => void) => {
    action();
    // Keep the caret in the table so the toolbar stays visible.
    editor.commands.focus();
  };

  return (
    <div
      className="gp-table-toolbar absolute z-20 flex items-center gap-0.5 rounded-md border px-1 py-0.5 shadow-md"
      style={{
        top: position.top,
        left: position.left,
        background: 'var(--gp-bg)',
        borderColor: 'var(--gp-border)',
      }}
      // Prevent the editor from losing its selection when the toolbar is used.
      onMouseDown={(event) => event.preventDefault()}
    >
      <TableButton title="上方插入行" onClick={() => run(() => editor.chain().addRowBefore().run())}>
        <ArrowUpToLine size={13} />
      </TableButton>
      <TableButton title="下方插入行" onClick={() => run(() => editor.chain().addRowAfter().run())}>
        <ArrowDownToLine size={13} />
      </TableButton>
      <TableButton title="左侧插入列" onClick={() => run(() => editor.chain().addColumnBefore().run())}>
        <ArrowLeftToLine size={13} />
      </TableButton>
      <TableButton title="右侧插入列" onClick={() => run(() => editor.chain().addColumnAfter().run())}>
        <ArrowRightToLine size={13} />
      </TableButton>

      <div className="mx-0.5 h-4 w-px" style={{ background: 'var(--gp-border)' }} />

      <TableButton title="删除当前行" onClick={() => run(() => editor.chain().deleteRow().run())}>
        <Rows3 size={13} />
      </TableButton>
      <TableButton title="删除当前列" onClick={() => run(() => editor.chain().deleteColumn().run())}>
        <Columns3 size={13} />
      </TableButton>
      <TableButton
        title="切换表头行"
        onClick={() => run(() => editor.chain().toggleHeaderRow().run())}
      >
        <TableProperties size={13} />
      </TableButton>

      <div className="mx-0.5 h-4 w-px" style={{ background: 'var(--gp-border)' }} />

      <TableButton
        title="删除整个表格"
        danger
        onClick={() => {
          editor.chain().focus().deleteTable().run();
          setPosition(null);
        }}
      >
        <Trash2 size={13} />
        删除表格
      </TableButton>
    </div>
  );
}

function TableButton({
  title,
  danger,
  onClick,
  children,
}: {
  title: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] transition-colors"
      style={{ color: danger ? 'var(--gp-danger)' : 'var(--gp-text-muted)' }}
      onMouseEnter={(event) => {
        event.currentTarget.style.background = 'var(--gp-bg-sunken)';
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = 'transparent';
      }}
    >
      {children}
    </button>
  );
}
