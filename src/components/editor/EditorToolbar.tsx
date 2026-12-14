import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Highlighter,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  ListChecks,
  CalendarClock,
  Quote,
  Minus,
  Link2,
  Image as ImageIcon,
  Table as TableIcon,
  Undo2,
  Redo2,
  Code2,
  Pilcrow,
  ListTree,
  Sparkles,
  Loader2,
  ChevronDown,
  ArrowDownToLine,
  Languages,
  RefreshCw,
  MessageSquarePlus,
  Sigma,
} from 'lucide-react';
import type { AiScene } from '../../types';
import { toggleOrderedListContinue } from '../../editor/list-commands';

interface EditorToolbarProps {
  editor: Editor | null;
  sourceMode: boolean;
  onToggleSource: () => void;
  onPickImage: () => void;
  onOpenLink: () => void;
  /** Opens the reminder dialog; omitted in source mode. */
  onInsertReminder?: () => void;
  /** Inserts a math node (opens the formula dialog). */
  onInsertMath?: (displayMode: boolean) => void;
  outlineVisible?: boolean;
  onToggleOutline?: () => void;
  /** Runs a selection action; omitted when AI is unavailable. */
  onAiAction?: (scene: AiScene) => void;
  /** Opens the free-form instruction box. */
  onOpenAi?: () => void;
  /** True while a generation is running, so the button can show progress. */
  aiBusy?: boolean;
  /** True when there is a non-empty selection to act on. */
  hasSelection?: boolean;
}

interface ToolButtonProps {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title: string;
  children: React.ReactNode;
}

interface ToolbarState {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  highlight: boolean;
  link: boolean;
  paragraph: boolean;
  h1: boolean;
  h2: boolean;
  h3: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  blockquote: boolean;
  codeBlock: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

const INACTIVE_STATE: ToolbarState = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  highlight: false,
  link: false,
  paragraph: false,
  h1: false,
  h2: false,
  h3: false,
  bulletList: false,
  orderedList: false,
  taskList: false,
  blockquote: false,
  codeBlock: false,
  canUndo: false,
  canRedo: false,
};

function ToolButton({ onClick, active, disabled, title, children }: ToolButtonProps) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded transition-colors disabled:opacity-35"
      style={{
        background: active ? 'var(--gp-accent-soft)' : 'transparent',
        color: active ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
      }}
      onMouseEnter={(event) => {
        if (!active && !disabled) {
          event.currentTarget.style.background = 'var(--gp-bg-sunken)';
        }
      }}
      onMouseLeave={(event) => {
        if (!active) event.currentTarget.style.background = 'transparent';
      }}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <div className="mx-1 h-4 w-px" style={{ background: 'var(--gp-border)' }} />;
}

const AI_ACTIONS: { scene: AiScene; label: string; icon: typeof Sparkles }[] = [
  { scene: 'polish', label: '润色', icon: Sparkles },
  { scene: 'rewrite', label: '改写', icon: RefreshCw },
  { scene: 'continue', label: '续写', icon: ArrowDownToLine },
  { scene: 'translate', label: '翻译', icon: Languages },
  { scene: 'summarize', label: '摘要', icon: ListChecks },
];

/**
 * AI entry point in the toolbar.
 *
 * The selection bubble only appears while text is selected, which made the
 * feature hard to discover and impossible to reach with a collapsed selection.
 * Living in the toolbar means it is always visible, and the dropdown exposes
 * the same actions the bubble offered.
 */
function AiToolbarMenu({
  busy,
  hasSelection,
  onAction,
  onOpenPrompt,
}: {
  busy: boolean;
  hasSelection: boolean;
  onAction: (scene: AiScene) => void;
  onOpenPrompt?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors"
        style={{
          background: open ? 'var(--gp-accent-soft)' : 'transparent',
          color: 'var(--gp-accent)',
        }}
        title="AI 写作助手（Ctrl+J 打开指令框）"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
        AI
        <ChevronDown size={11} style={{ opacity: 0.7 }} />
      </button>

      {open && (
        <div
          className="gp-bubble-submenu absolute right-0 top-full z-50 mt-1 w-44 rounded-lg border p-1"
          style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        >
          {AI_ACTIONS.map(({ scene, label, icon: Icon }) => (
            <button
              key={scene}
              type="button"
              className="gp-bubble-item flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs disabled:opacity-40"
              style={{ color: 'var(--gp-text)' }}
              disabled={busy || (!hasSelection && scene !== 'continue')}
              title={
                !hasSelection && scene !== 'continue'
                  ? '请先选中一段文字'
                  : scene === 'continue' && !hasSelection
                    ? '从光标处续写'
                    : label
              }
              onClick={() => {
                setOpen(false);
                onAction(scene);
              }}
            >
              <Icon size={13} style={{ color: 'var(--gp-text-muted)' }} />
              {label}
            </button>
          ))}

          {onOpenPrompt && (
            <>
              <div className="my-1 h-px" style={{ background: 'var(--gp-border)' }} />
              <button
                type="button"
                className="gp-bubble-item flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs"
                style={{ color: 'var(--gp-text)' }}
                onClick={() => {
                  setOpen(false);
                  onOpenPrompt();
                }}
              >
                <MessageSquarePlus size={13} style={{ color: 'var(--gp-text-muted)' }} />
                自定义指令…
              </button>
            </>
          )}

          {!hasSelection && (
            <div
              className="px-2 pb-1 pt-1.5 text-[11px] leading-relaxed"
              style={{ color: 'var(--gp-text-muted)' }}
            >
              未选中文字时可以续写。幽灵字用 Tab 接受，Esc 取消
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function EditorToolbar({
  editor,
  sourceMode,
  onToggleSource,
  onPickImage,
  onOpenLink,
  onInsertReminder,
  onInsertMath,
  outlineVisible,
  onToggleOutline,
  onAiAction,
  onOpenAi,
  aiBusy,
  hasSelection,
}: EditorToolbarProps) {
  const disabled = !editor || sourceMode;
  // Persist expand preference so the full format row stays discoverable.
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem('gp-toolbar-expanded') === '1';
    } catch {
      return false;
    }
  });

  const toggleExpanded = () => {
    setExpanded((value) => {
      const next = !value;
      try {
        localStorage.setItem('gp-toolbar-expanded', next ? '1' : '0');
      } catch {
        // ignore quota / private mode
      }
      return next;
    });
  };

  // `useEditor` does not re-render on transactions by default, so active states
  // must be subscribed to explicitly or the toolbar would freeze on its first
  // render (bold never highlights, undo stays disabled, …).
  const state = useEditorState({
    editor,
    selector: ({ editor: instance }): ToolbarState => {
      if (!instance) return INACTIVE_STATE;
      return {
        bold: instance.isActive('bold'),
        italic: instance.isActive('italic'),
        strike: instance.isActive('strike'),
        code: instance.isActive('code'),
        highlight: instance.isActive('highlight'),
        link: instance.isActive('link'),
        paragraph: instance.isActive('paragraph'),
        h1: instance.isActive('heading', { level: 1 }),
        h2: instance.isActive('heading', { level: 2 }),
        h3: instance.isActive('heading', { level: 3 }),
        bulletList: instance.isActive('bulletList'),
        orderedList: instance.isActive('orderedList'),
        taskList: instance.isActive('taskList'),
        blockquote: instance.isActive('blockquote'),
        codeBlock: instance.isActive('codeBlock'),
        canUndo: instance.can().undo(),
        canRedo: instance.can().redo(),
      };
    },
  });
  const active = state ?? INACTIVE_STATE;

  return (
    <div
      className="flex flex-wrap items-center gap-0.5 border-b px-3 py-1"
      style={{
        borderColor: 'var(--gp-border)',
        background: 'color-mix(in srgb, var(--gp-paper) 85%, var(--gp-bg-muted))',
      }}
    >
      {onToggleOutline && (
        <button
          type="button"
          onClick={onToggleOutline}
          className="flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors"
          style={{
            background: outlineVisible ? 'var(--gp-accent-soft)' : 'transparent',
            color: outlineVisible ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
          }}
          title="显示 / 隐藏章节大纲"
        >
          <ListTree size={13} />
          大纲
        </button>
      )}

      <ToolButton
        title={expanded ? '收起格式工具' : '展开格式工具'}
        onClick={toggleExpanded}
      >
        <ChevronDown
          size={14}
          style={{
            transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)',
            transition: 'transform 120ms ease',
          }}
        />
      </ToolButton>

      {!expanded && (
        <>
          <ToolButton
            title="粗体 (Ctrl+B)"
            active={active.bold}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold size={15} />
          </ToolButton>
          <ToolButton
            title="斜体 (Ctrl+I)"
            active={active.italic}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic size={15} />
          </ToolButton>
          <ToolButton
            title="标题 2"
            active={active.h2}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 size={15} />
          </ToolButton>
          <ToolButton
            title="无序列表"
            active={active.bulletList}
            disabled={disabled}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <List size={15} />
          </ToolButton>
          {onInsertReminder && (
            <ToolButton title="插入提醒（任务项）" disabled={disabled} onClick={onInsertReminder}>
              <CalendarClock size={15} />
            </ToolButton>
          )}
          <Divider />
        </>
      )}

      {expanded && (
        <>
      <ToolButton
        title="撤销 (Ctrl+Z)"
        disabled={disabled || !active.canUndo}
        onClick={() => editor?.chain().focus().undo().run()}
      >
        <Undo2 size={15} />
      </ToolButton>
      <ToolButton
        title="重做 (Ctrl+Shift+Z)"
        disabled={disabled || !active.canRedo}
        onClick={() => editor?.chain().focus().redo().run()}
      >
        <Redo2 size={15} />
      </ToolButton>

      <Divider />

      <ToolButton
        title="正文"
        active={active.paragraph}
        disabled={disabled}
        onClick={() => editor?.chain().focus().setParagraph().run()}
      >
        <Pilcrow size={15} />
      </ToolButton>
      <ToolButton
        title="标题 1"
        active={active.h1}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
      >
        <Heading1 size={15} />
      </ToolButton>
      <ToolButton
        title="标题 2"
        active={active.h2}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 size={15} />
      </ToolButton>
      <ToolButton
        title="标题 3"
        active={active.h3}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 size={15} />
      </ToolButton>

      <Divider />

      <ToolButton
        title="粗体 (Ctrl+B)"
        active={active.bold}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <Bold size={15} />
      </ToolButton>
      <ToolButton
        title="斜体 (Ctrl+I)"
        active={active.italic}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <Italic size={15} />
      </ToolButton>
      <ToolButton
        title="删除线"
        active={active.strike}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleStrike().run()}
      >
        <Strikethrough size={15} />
      </ToolButton>
      <ToolButton
        title="行内代码"
        active={active.code}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCode().run()}
      >
        <Code size={15} />
      </ToolButton>
      <ToolButton
        title="高亮 (Ctrl+Shift+H)"
        active={active.highlight}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleMark('highlight').run()}
      >
        <Highlighter size={15} />
      </ToolButton>
      <ToolButton title="链接 (Ctrl+K)" active={active.link} disabled={disabled} onClick={onOpenLink}>
        <Link2 size={15} />
      </ToolButton>

      <Divider />

      <ToolButton
        title="无序列表"
        active={active.bulletList}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        <List size={15} />
      </ToolButton>
      <ToolButton
        title="有序列表"
        active={active.orderedList}
        disabled={disabled}
        onClick={() => {
          if (editor) toggleOrderedListContinue(editor);
        }}
      >
        <ListOrdered size={15} />
      </ToolButton>
      <ToolButton
        title="任务列表"
        active={active.taskList}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleTaskList().run()}
      >
        <ListChecks size={15} />
      </ToolButton>
      <ToolButton
        title="引用"
        active={active.blockquote}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleBlockquote().run()}
      >
        <Quote size={15} />
      </ToolButton>
      {onInsertReminder && (
        <ToolButton title="插入提醒（任务项）" disabled={disabled} onClick={onInsertReminder}>
          <CalendarClock size={15} />
        </ToolButton>
      )}
      <ToolButton
        title="代码块"
        active={active.codeBlock}
        disabled={disabled}
        onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
      >
        <Code2 size={15} />
      </ToolButton>

      <Divider />

      <ToolButton
        title="插入表格"
        disabled={disabled}
        onClick={() =>
          editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
      >
        <TableIcon size={15} />
      </ToolButton>
      <ToolButton title="插入图片" disabled={disabled} onClick={onPickImage}>
        <ImageIcon size={15} />
      </ToolButton>
      {onInsertMath && (
        <ToolButton title="插入公式" disabled={disabled} onClick={() => onInsertMath(true)}>
          <Sigma size={15} />
        </ToolButton>
      )}
      <ToolButton
        title="分割线"
        disabled={disabled}
        onClick={() => editor?.chain().focus().setHorizontalRule().run()}
      >
        <Minus size={15} />
      </ToolButton>
        </>
      )}

      <div className="ml-auto flex items-center gap-1">
        {onAiAction && (
          <AiToolbarMenu
            busy={!!aiBusy}
            hasSelection={!!hasSelection}
            onAction={onAiAction}
            onOpenPrompt={onOpenAi}
          />
        )}
        <button
          type="button"
          onClick={onToggleSource}
          className="rounded px-2 py-1 text-xs transition-colors"
          style={{
            background: sourceMode ? 'var(--gp-accent-soft)' : 'transparent',
            color: sourceMode ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
          }}
          title="切换 Markdown 源码模式"
        >
          {sourceMode ? '退出源码' : '源码'}
        </button>
      </div>
    </div>
  );
}
