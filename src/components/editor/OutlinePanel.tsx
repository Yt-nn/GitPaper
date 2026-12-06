import { useMemo } from 'react';
import { ListTree } from 'lucide-react';
import type { PMDoc, PMNode } from '../../editor/types';

export interface OutlineItem {
  /** ProseMirror document position of the heading node. */
  pos: number;
  level: number;
  text: string;
}

interface OutlinePanelProps {
  doc: PMDoc;
  /** Scrolls the editor to the heading at `pos`. */
  onJump: (pos: number) => void;
  activePos: number | null;
}

/**
 * ProseMirror node size: text nodes count their characters, leaf nodes count 1,
 * and container nodes add one token on each side.
 */
function nodeSize(node: PMNode): number {
  if (node.text !== undefined) return node.text.length;
  if (!node.content) return 1;
  return 1 + node.content.reduce((sum, child) => sum + nodeSize(child), 0) + 1;
}

/** Extracts headings from the editor document, in document order. */
export function extractOutline(doc: PMDoc): OutlineItem[] {
  const items: OutlineItem[] = [];
  let pos = 0;

  for (const node of doc.content ?? []) {
    if (node.type === 'heading') {
      const level = Number(node.attrs?.level ?? 1);
      const text = (node.content ?? [])
        .map((child) => child.text ?? '')
        .join('')
        .trim();
      items.push({ pos, level, text: text || '(空标题)' });
    }
    pos += nodeSize(node);
  }

  return items;
}

/**
 * Document outline shown beside the editor. Headings are indented by level so
 * the structure of a long document is visible at a glance.
 */
export function OutlinePanel({ doc, onJump, activePos }: OutlinePanelProps) {
  const items = useMemo(() => extractOutline(doc), [doc]);

  if (items.length === 0) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-[11px]"
        style={{ color: 'var(--gp-text-muted)' }}
      >
        <ListTree size={20} strokeWidth={1.4} />
        <span>用 # 创建标题后，这里会显示章节导航</span>
      </div>
    );
  }

  const minLevel = Math.min(...items.map((item) => item.level));

  return (
    <div className="h-full overflow-auto py-2">
      <div
        className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-wide"
        style={{ color: 'var(--gp-text-muted)' }}
      >
        大纲
      </div>
      {items.map((item, index) => {
        const isActive = activePos !== null && Math.abs(activePos - item.pos) < 2;
        return (
          <button
            key={`${item.pos}-${index}`}
            type="button"
            className="block w-full truncate rounded px-2 py-[3px] text-left text-[12px]"
            style={{
              paddingLeft: 12 + (item.level - minLevel) * 12,
              color: isActive ? 'var(--gp-accent)' : 'var(--gp-text)',
              background: isActive ? 'var(--gp-accent-soft)' : 'transparent',
              fontWeight: item.level <= minLevel + 1 ? 500 : 400,
            }}
            title={item.text}
            onClick={() => onJump(item.pos)}
          >
            {item.text}
          </button>
        );
      })}
    </div>
  );
}
