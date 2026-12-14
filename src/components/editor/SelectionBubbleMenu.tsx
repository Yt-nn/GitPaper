import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { NodeSelection } from '@tiptap/pm/state';
import {
  ArrowDownToLine,
  Bold,
  ChevronDown,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Languages,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  Pilcrow,
  Quote,
  RefreshCw,
  RemoveFormatting,
  Sparkles,
  Strikethrough,
} from 'lucide-react';
import type { AiScene } from '../../types';
import { toggleOrderedListContinue } from '../../editor/list-commands';

interface SelectionBubbleMenuProps {
  editor: Editor | null;
  onOpenLink: () => void;
  /** Runs a selection action; omitted when AI is unavailable. */
  onAiAction?: (scene: AiScene) => void;
  /** True while a generation is running. */
  aiBusy?: boolean;
}

const AI_ACTIONS: { scene: AiScene; label: string; icon: typeof Sparkles }[] = [
  { scene: 'polish', label: '润色', icon: Sparkles },
  { scene: 'rewrite', label: '改写', icon: RefreshCw },
  { scene: 'continue', label: '续写', icon: ArrowDownToLine },
  { scene: 'translate', label: '翻译', icon: Languages },
  { scene: 'summarize', label: '摘要', icon: ListChecks },
];

interface BubbleState {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  highlight: boolean;
  heading: 0 | 1 | 2 | 3;
  bulletList: boolean;
  orderedList: boolean;
  blockquote: boolean;
}

const INACTIVE: BubbleState = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: false,
  highlight: false,
  heading: 0,
  bulletList: false,
  orderedList: false,
  blockquote: false,
};

const HEADINGS: { level: 0 | 1 | 2 | 3; label: string; icon: typeof Pilcrow }[] = [
  { level: 0, label: '正文', icon: Pilcrow },
  { level: 1, label: '标题 1', icon: Heading1 },
  { level: 2, label: '标题 2', icon: Heading2 },
  { level: 3, label: '标题 3', icon: Heading3 },
];

/**
 * Floating format bar shown above a text selection.
 *
 * It is appended to `document.body` with a fixed strategy so the editor's
 * scroll container can never clip it, and every button prevents mousedown
 * default so the selection survives the click.
 */
export function SelectionBubbleMenu({
  editor,
  onOpenLink,
  onAiAction,
  aiBusy,
}: SelectionBubbleMenuProps) {
  const [headingOpen, setHeadingOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const state = useEditorState({
    editor,
    selector: ({ editor: instance }): BubbleState => {
      if (!instance) return INACTIVE;
      const heading =
        ([1, 2, 3] as const).find((level) => instance.isActive('heading', { level })) ?? 0;
      return {
        bold: instance.isActive('bold'),
        italic: instance.isActive('italic'),
        strike: instance.isActive('strike'),
        code: instance.isActive('code'),
        link: instance.isActive('link'),
        highlight: instance.isActive('highlight'),
        heading,
        bulletList: instance.isActive('bulletList'),
        orderedList: instance.isActive('orderedList'),
        blockquote: instance.isActive('blockquote'),
      };
    },
  });
  const active = state ?? INACTIVE;

  // Close the heading popover on any outside click.
  useEffect(() => {
    if (!headingOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setHeadingOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [headingOpen]);

  // Same for the AI popover.
  useEffect(() => {
    if (!aiOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setAiOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [aiOpen]);

  if (!editor) return null;

  const headingLabel = active.heading === 0 ? '正文' : `标题 ${active.heading}`;

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="gp-selection-menu"
      updateDelay={60}
      appendTo={() => document.body}
      shouldShow={({ editor: instance, from, to, state: editorState }) => {
        if (!instance.isEditable) return false;
        // Empty selections (a plain caret) get no menu.
        if (from === to) return false;
        // Node selections (images, tables) have their own affordances.
        if (editorState.selection instanceof NodeSelection) return false;
        // Code blocks are literal text; formatting marks do not apply.
        if (instance.isActive('codeBlock')) return false;
        return true;
      }}
      options={{
        strategy: 'fixed',
        placement: 'top',
        offset: 10,
        flip: true,
        shift: { padding: 8 },
      }}
      className="gp-bubble"
      onMouseDown={(event) => event.preventDefault()}
    >
      <div ref={menuRef} className="flex items-center gap-0.5">
        <div className="relative">
          <button
            type="button"
            className="gp-bubble-btn flex items-center gap-1 px-2 text-xs font-medium"
            style={{ color: 'var(--gp-text)' }}
            title="段落样式"
            onClick={() => setHeadingOpen((open) => !open)}
          >
            {headingLabel}
            <ChevronDown size={11} style={{ color: 'var(--gp-text-muted)' }} />
          </button>

          {headingOpen && (
            <div className="gp-bubble-submenu absolute bottom-full left-0 mb-1.5 w-32 rounded-lg border p-1">
              {HEADINGS.map(({ level, label, icon: Icon }) => {
                const isActive = active.heading === level;
                return (
                  <button
                    key={level}
                    type="button"
                    className="gp-bubble-item flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs"
                    style={{
                      background: isActive ? 'var(--gp-accent-soft)' : 'transparent',
                      color: isActive ? 'var(--gp-accent)' : 'var(--gp-text)',
                    }}
                    onClick={() => {
                      const chain = editor.chain().focus();
                      if (level === 0) chain.setParagraph().run();
                      else chain.toggleHeading({ level }).run();
                      setHeadingOpen(false);
                    }}
                  >
                    <Icon size={13} />
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <Divider />

        <BubbleButton
          title="粗体 (Ctrl+B)"
          active={active.bold}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={14} />
        </BubbleButton>
        <BubbleButton
          title="斜体 (Ctrl+I)"
          active={active.italic}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={14} />
        </BubbleButton>
        <BubbleButton
          title="删除线"
          active={active.strike}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough size={14} />
        </BubbleButton>
        <BubbleButton
          title="行内代码"
          active={active.code}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          <Code size={14} />
        </BubbleButton>
        <BubbleButton
          title="高亮 (Ctrl+Shift+H)"
          active={active.highlight}
          onClick={() => editor.chain().focus().toggleMark('highlight').run()}
        >
          <Highlighter size={14} />
        </BubbleButton>
        <BubbleButton title="链接 (Ctrl+K)" active={active.link} onClick={onOpenLink}>
          <Link2 size={14} />
        </BubbleButton>

        <Divider />

        <BubbleButton
          title="无序列表"
          active={active.bulletList}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={14} />
        </BubbleButton>
        <BubbleButton
          title="有序列表"
          active={active.orderedList}
          onClick={() => toggleOrderedListContinue(editor)}
        >
          <ListOrdered size={14} />
        </BubbleButton>
        <BubbleButton
          title="引用"
          active={active.blockquote}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={14} />
        </BubbleButton>

        <Divider />

        <BubbleButton
          title="清除格式"
          onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
        >
          <RemoveFormatting size={14} />
        </BubbleButton>

        {onAiAction && (
          <>
            <Divider />
            <div className="relative">
              <button
                type="button"
                className="gp-bubble-btn flex h-7 items-center gap-1 rounded px-2 text-xs font-medium"
                style={{
                  background: aiOpen ? 'var(--gp-accent-soft)' : 'transparent',
                  color: 'var(--gp-accent)',
                }}
                title="AI 写作助手"
                disabled={aiBusy}
                onClick={() => setAiOpen((open) => !open)}
              >
                {aiBusy ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                AI
                <ChevronDown size={10} style={{ opacity: 0.7 }} />
              </button>

              {aiOpen && (
                <div className="gp-bubble-submenu absolute bottom-full right-0 mb-1.5 w-32 rounded-lg border p-1">
                  {AI_ACTIONS.map(({ scene, label, icon: Icon }) => (
                    <button
                      key={scene}
                      type="button"
                      className="gp-bubble-item flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs"
                      style={{ color: 'var(--gp-text)' }}
                      onClick={() => {
                        setAiOpen(false);
                        onAiAction(scene);
                      }}
                    >
                      <Icon size={13} style={{ color: 'var(--gp-text-muted)' }} />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </BubbleMenu>
  );
}

function Divider() {
  return <div className="mx-0.5 h-4 w-px" style={{ background: 'var(--gp-border)' }} />;
}

function BubbleButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="gp-bubble-btn flex h-7 w-7 items-center justify-center rounded"
      style={{
        background: active ? 'var(--gp-accent-soft)' : 'transparent',
        color: active ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
      }}
    >
      {children}
    </button>
  );
}
