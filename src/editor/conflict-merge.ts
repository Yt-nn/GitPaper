/**
 * Heading-aware three-way merge for Markdown documents.
 *
 * Splits each side into sections keyed by heading title, then classifies every
 * section as auto-resolved or a user-facing conflict. Non-markdown files fall
 * back to a single whole-file conflict block.
 */

export type ConflictChoice = 'ours' | 'theirs' | 'both' | 'base';

export interface MdSection {
  /** Normalized heading text, or empty string for the preamble. */
  key: string;
  /** Display label (heading line or 「文首」). */
  label: string;
  level: number;
  /** Full section text including the heading line. */
  raw: string;
}

export type MergeBlockStatus = 'auto' | 'conflict';

export interface MergeBlock {
  id: string;
  status: MergeBlockStatus;
  key: string;
  label: string;
  /** Auto-resolved content, or the default suggestion for conflicts. */
  content: string;
  ours: string;
  theirs: string;
  base: string;
  /** Why this block was auto-resolved / flagged. */
  reason: string;
  choice: ConflictChoice | null;
}

export interface MergePlan {
  blocks: MergeBlock[];
  conflictCount: number;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;

/** Split Markdown into preamble + heading sections. */
export function splitMarkdownSections(text: string): MdSection[] {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const sections: MdSection[] = [];
  let current: { key: string; label: string; level: number; lines: string[] } | null = null;
  let inFence = false;

  const flush = () => {
    if (!current) return;
    const raw = current.lines.join('\n').replace(/\n+$/, '');
    if (raw.length === 0 && current.key === '') return;
    sections.push({
      key: current.key,
      label: current.label,
      level: current.level,
      raw: raw.length > 0 ? `${raw}\n` : '',
    });
  };

  for (const line of lines) {
    const trimmed = line.trimStart();
    // Track fenced code so a `#` comment inside a shell block is not mistaken
    // for a heading. Getting this wrong would split a code block in two and
    // make the merge and the publish review disagree about section boundaries.
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
    }

    const match = !inFence ? line.match(HEADING_RE) : null;
    if (match) {
      flush();
      const level = match[1].length;
      const title = match[2].trim();
      current = {
        key: normalizeKey(title),
        label: line.trim(),
        level,
        lines: [line],
      };
      continue;
    }
    if (!current) {
      current = { key: '', label: '文首', level: 0, lines: [] };
    }
    current.lines.push(line);
  }
  flush();
  return sections;
}

function normalizeKey(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[：:]+$/g, '');
}

function sectionMap(sections: MdSection[]): Map<string, MdSection[]> {
  const map = new Map<string, MdSection[]>();
  for (const section of sections) {
    const list = map.get(section.key) ?? [];
    list.push(section);
    map.set(section.key, list);
  }
  return map;
}

function takeNext(map: Map<string, MdSection[]>, key: string): MdSection | null {
  const list = map.get(key);
  if (!list || list.length === 0) return null;
  const next = list.shift()!;
  if (list.length === 0) map.delete(key);
  return next;
}

/**
 * Build a merge plan from the three sides. Order follows ours, then appends
 * any remaining theirs-only sections.
 */
export function buildMergePlan(base: string, ours: string, theirs: string): MergePlan {
  const baseSections = splitMarkdownSections(base);
  const oursSections = splitMarkdownSections(ours);
  const theirsSections = splitMarkdownSections(theirs);

  // Whole-file fallback when none of the sides have headings and content differs.
  const hasHeadings =
    baseSections.some((s) => s.key) ||
    oursSections.some((s) => s.key) ||
    theirsSections.some((s) => s.key);

  if (!hasHeadings) {
    return wholeFilePlan(base, ours, theirs);
  }

  const baseMap = sectionMap(baseSections);
  const theirsMap = sectionMap(theirsSections);
  const blocks: MergeBlock[] = [];
  let seq = 0;

  for (const ourSec of oursSections) {
    const baseSec = takeNext(baseMap, ourSec.key);
    const theirSec = takeNext(theirsMap, ourSec.key);

    const ourRaw = ourSec.raw;
    const theirRaw = theirSec?.raw ?? '';
    const baseRaw = baseSec?.raw ?? '';

    seq += 1;
    const id = `b${seq}`;
    const label = ourSec.label || theirSec?.label || '文首';

    if (ourRaw === theirRaw) {
      blocks.push({
        id,
        status: 'auto',
        key: ourSec.key,
        label,
        content: ourRaw,
        ours: ourRaw,
        theirs: theirRaw,
        base: baseRaw,
        reason: '双方相同',
        choice: null,
      });
      continue;
    }
    if (ourRaw === baseRaw && theirRaw !== baseRaw) {
      blocks.push({
        id,
        status: 'auto',
        key: ourSec.key,
        label,
        content: theirRaw,
        ours: ourRaw,
        theirs: theirRaw,
        base: baseRaw,
        reason: '仅远程修改',
        choice: null,
      });
      continue;
    }
    if (theirRaw === baseRaw && ourRaw !== baseRaw) {
      blocks.push({
        id,
        status: 'auto',
        key: ourSec.key,
        label,
        content: ourRaw,
        ours: ourRaw,
        theirs: theirRaw,
        base: baseRaw,
        reason: '仅本地修改',
        choice: null,
      });
      continue;
    }
    if (!theirSec) {
      // Deleted on remote (or never existed there) while we still have it.
      if (!baseSec) {
        blocks.push({
          id,
          status: 'auto',
          key: ourSec.key,
          label,
          content: ourRaw,
          ours: ourRaw,
          theirs: '',
          base: '',
          reason: '本地新增',
          choice: null,
        });
      } else {
        blocks.push({
          id,
          status: 'conflict',
          key: ourSec.key,
          label,
          content: ourRaw,
          ours: ourRaw,
          theirs: '',
          base: baseRaw,
          reason: '远程删除了此节，本地仍有修改',
          choice: null,
        });
      }
      continue;
    }

    blocks.push({
      id,
      status: 'conflict',
      key: ourSec.key,
      label,
      content: ourRaw,
      ours: ourRaw,
      theirs: theirRaw,
      base: baseRaw,
      reason: '双方都改了此节',
      choice: null,
    });
  }

  // Theirs-only sections (added remotely or deleted locally).
  for (const theirSec of [...theirsMap.values()].flat()) {
    const baseSec = takeNext(baseMap, theirSec.key);
    seq += 1;
    const id = `b${seq}`;
    if (!baseSec) {
      blocks.push({
        id,
        status: 'auto',
        key: theirSec.key,
        label: theirSec.label,
        content: theirSec.raw,
        ours: '',
        theirs: theirSec.raw,
        base: '',
        reason: '远程新增',
        choice: null,
      });
    } else {
      blocks.push({
        id,
        status: 'conflict',
        key: theirSec.key,
        label: theirSec.label,
        content: '',
        ours: '',
        theirs: theirSec.raw,
        base: baseSec.raw,
        reason: '本地删除了此节，远程仍有修改',
        choice: null,
      });
    }
  }

  return {
    blocks,
    conflictCount: blocks.filter((b) => b.status === 'conflict').length,
  };
}

function wholeFilePlan(base: string, ours: string, theirs: string): MergePlan {
  if (ours === theirs) {
    return {
      blocks: [
        {
          id: 'b1',
          status: 'auto',
          key: '',
          label: '整文件',
          content: ours,
          ours,
          theirs,
          base,
          reason: '双方相同',
          choice: null,
        },
      ],
      conflictCount: 0,
    };
  }
  if (ours === base) {
    return {
      blocks: [
        {
          id: 'b1',
          status: 'auto',
          key: '',
          label: '整文件',
          content: theirs,
          ours,
          theirs,
          base,
          reason: '仅远程修改',
          choice: null,
        },
      ],
      conflictCount: 0,
    };
  }
  if (theirs === base) {
    return {
      blocks: [
        {
          id: 'b1',
          status: 'auto',
          key: '',
          label: '整文件',
          content: ours,
          ours,
          theirs,
          base,
          reason: '仅本地修改',
          choice: null,
        },
      ],
      conflictCount: 0,
    };
  }
  return {
    blocks: [
      {
        id: 'b1',
        status: 'conflict',
        key: '',
        label: '整文件',
        content: ours,
        ours,
        theirs,
        base,
        reason: '双方都改了此文件',
        choice: null,
      },
    ],
    conflictCount: 1,
  };
}

export function applyChoice(block: MergeBlock, choice: ConflictChoice): MergeBlock {
  let content = block.content;
  switch (choice) {
    case 'ours':
      content = block.ours;
      break;
    case 'theirs':
      content = block.theirs;
      break;
    case 'both':
      content = [block.ours, block.theirs].filter(Boolean).join(block.ours && block.theirs ? '\n' : '');
      break;
    case 'base':
      content = block.base;
      break;
  }
  return {
    ...block,
    status: 'auto',
    choice,
    content,
    reason:
      choice === 'ours'
        ? '保留本地'
        : choice === 'theirs'
          ? '采用远程'
          : choice === 'both'
            ? '两边都保留'
            : '回退到共同祖先',
  };
}

/** Join resolved blocks back into a document. */
export function composeMerged(blocks: MergeBlock[]): string {
  const parts = blocks.map((b) => b.content).filter((c) => c.length > 0);
  if (parts.length === 0) return '';
  let result = parts.join('');
  if (!result.endsWith('\n')) result += '\n';
  return result;
}

export function allConflictsResolved(blocks: MergeBlock[]): boolean {
  return blocks.every((b) => b.status === 'auto');
}
