import type { PMDoc, PMMark, PMNode } from '../types';

/**
 * ProseMirror document -> Markdown.
 *
 * Written by hand rather than via an HTML round-trip so that:
 *  - Front Matter is re-emitted byte-for-byte,
 *  - code fences keep their language tag,
 *  - relative image paths are untouched,
 *  - raw blocks (unsupported syntax) are written back verbatim.
 */

export interface SerializeOptions {
  frontMatter?: string | null;
  /** Trailing newline at end of file. Defaults to true. */
  trailingNewline?: boolean;
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

/** Locked GFM alert markers. The attribute stores the lowercase kind. */
const CALLOUT_TOKEN: Record<string, string> = {
  note: 'NOTE',
  tip: 'TIP',
  warning: 'WARNING',
  important: 'IMPORTANT',
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Joins sibling blocks the same way the document body does. */
function joinSerializedChildren(nodes: PMNode[]): string {
  const parts: { kind: string; text: string }[] = [];
  for (const child of nodes) {
    if (child.type === 'detailsSummary') continue;
    const text = serializeBlock(child, '');
    if (text === null || text === '') continue;
    parts.push({ kind: child.type, text });
  }

  let body = '';
  parts.forEach((part, index) => {
    if (index === 0) {
      body = part.text;
      return;
    }
    const prev = parts[index - 1].kind;
    const sameList =
      (prev === 'bulletList' && part.kind === 'bulletList') ||
      (prev === 'taskList' && part.kind === 'taskList') ||
      (prev === 'orderedList' && part.kind === 'orderedList');
    body += sameList ? `\n${part.text}` : `\n\n${part.text}`;
  });
  return body;
}

function quoteLines(text: string, indent: string): string {
  if (!text) return `${indent}>`;
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? `${indent}> ${line}` : `${indent}>`))
    .join('\n');
}

export function serializeMarkdown(doc: PMDoc, options: SerializeOptions = {}): string {
  const blocks: string[] = [];
  const kinds: string[] = [];

  for (const node of doc.content ?? []) {
    const rendered = serializeBlock(node, '');
    if (rendered !== null && rendered !== '') {
      blocks.push(rendered);
      kinds.push(node.type);
    }
  }

  // Adjacent lists of the same kind are separated by a single newline so the
  // output stays stable when re-parsed (a blank line would split them).
  let body = '';
  blocks.forEach((block, index) => {
    if (index === 0) {
      body = block;
      return;
    }
    const prev = kinds[index - 1];
    const current = kinds[index];
    const sameList =
      (prev === 'bulletList' && current === 'bulletList') ||
      (prev === 'taskList' && current === 'taskList') ||
      (prev === 'orderedList' && current === 'orderedList');
    body += sameList ? `\n${block}` : `\n\n${block}`;
  });

  // Empty blocks are already dropped above, so no blank-line collapsing is
  // needed here. Collapsing would also eat the blank lines inside code blocks,
  // which are part of the code.
  body = body.trim();

  const parts: string[] = [];
  if (options.frontMatter != null && options.frontMatter.trim() !== '') {
    parts.push(`---\n${options.frontMatter.replace(/\s+$/, '')}\n---`);
  }
  if (body) parts.push(body);

  let out = parts.join('\n\n');
  if (options.trailingNewline !== false && out.length > 0) out += '\n';
  return out;
}


// Blocks


function serializeBlock(node: PMNode, indent: string): string | null {
  switch (node.type) {
    case 'paragraph': {
      const text = serializeInline(node.content ?? []);
      return text ? indent + text : '';
    }

    case 'heading': {
      const level = Number(node.attrs?.level ?? 1);
      const text = serializeInline(node.content ?? []);
      return `${indent}${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text}`;
    }

    case 'blockquote':
      return quoteLines(joinSerializedChildren(node.content ?? []), indent);

    case 'callout': {
      const kind = String(node.attrs?.kind ?? 'note').toLowerCase();
      const token = CALLOUT_TOKEN[kind] ?? 'NOTE';
      const inner = joinSerializedChildren(node.content ?? []);
      const marker = `${indent}> [!${token}]`;
      if (!inner) return marker;
      return `${marker}\n${quoteLines(inner, indent)}`;
    }

    case 'details': {
      const children = node.content ?? [];
      const summary = children.find((child) => child.type === 'detailsSummary');
      const summaryText = escapeHtml(
        serializeInline(summary?.content ?? []).replace(/\n/g, ' ').trim(),
      );
      const inner = joinSerializedChildren(children);
      const body = inner ? `\n${inner}\n` : '\n';
      const raw = `<details><summary>${summaryText}</summary>${body}</details>`;
      return raw
        .split('\n')
        .map((line) => indent + line)
        .join('\n');
    }

    case 'bulletList':
      return serializeList(node, indent, false);

    case 'taskList':
      return serializeList(node, indent, false);

    case 'orderedList':
      return serializeList(node, indent, true);

    case 'codeBlock': {
      const language = (node.attrs?.language as string | null) ?? '';
      const meta = (node.attrs?.meta as string | null) ?? '';
      const info = [language, meta].filter(Boolean).join(' ');
      const code = (node.content ?? []).map((c) => c.text ?? '').join('');
      const fence = pickFence(code);
      return `${indent}${fence}${info}\n${code}\n${indent}${fence}`;
    }

    case 'horizontalRule':
      return `${indent}---`;

    case 'table':
      return serializeTable(node, indent);

    case 'rawBlock': {
      const value = String(node.attrs?.value ?? '');
      if (!value) return null;
      return value
        .split('\n')
        .map((line) => indent + line)
        .join('\n');
    }

    case 'mathBlock': {
      const value = String(node.attrs?.value ?? '');
      return `${indent}$$\n${value}\n${indent}$$`;
    }

    case 'image': {
      // A top-level image is legal Markdown; emit it as its own paragraph.
      return indent + serializeInline([node]);
    }

    default: {
      // Unknown block: fall back to inline serialization so text is not lost.
      const text = serializeInline(node.content ?? []);
      return text ? indent + text : null;
    }
  }
}

function serializeList(node: PMNode, indent: string, ordered: boolean): string {
  const items = node.content ?? [];
  const start = Number(node.attrs?.start ?? 1);
  const lines: string[] = [];

  items.forEach((item, index) => {
    const marker = ordered ? `${start + index}. ` : '- ';
    const isTask = item.type === 'taskItem';
    const checked = Boolean(item.attrs?.checked);
    const prefix = isTask ? `${marker}[${checked ? 'x' : ' '}] ` : marker;

    const childBlocks = item.content ?? [];
    // Continuation lines align with the list marker, not with the task
    // checkbox: `- [ ] ` is content, so indenting by its full width would push
    // nested items past the code-block threshold and flatten the tree on
    // re-parse.
    const childIndent = ' '.repeat(marker.length);

    const rendered: { node: PMNode; text: string }[] = [];
    childBlocks.forEach((child, childIndex) => {
      const block = serializeBlock(child, '');
      if (block === null) return;
      if (childIndex === 0 && child.type === 'paragraph') {
        rendered.push({ node: child, text: block });
      } else if (block !== '') {
        rendered.push({ node: child, text: block });
      }
    });

    if (rendered.length === 0) {
      lines.push(`${indent}${prefix.trimEnd()}`);
      return;
    }

    const [first, ...rest] = rendered;
    const firstLines = first.text.split('\n');
    lines.push(`${indent}${prefix}${firstLines[0]}`);
    for (const line of firstLines.slice(1)) {
      lines.push(line ? `${indent}${childIndent}${line}` : '');
    }
    // A second block inside an item needs a blank line before it, otherwise it
    // is read as a lazy continuation of the first paragraph. Nested lists are
    // the exception: a blank line there would turn the list loose.
    for (const block of rest) {
      if (!LIST_TYPES.has(block.node.type)) lines.push('');
      for (const line of block.text.split('\n')) {
        lines.push(line ? `${indent}${childIndent}${line}` : '');
      }
    }
  });

  return lines.join('\n');
}

function serializeTable(node: PMNode, indent: string): string {
  const rows = node.content ?? [];
  if (rows.length === 0) return '';

  const matrix: string[][] = rows.map((row) =>
    (row.content ?? []).map((cell) => {
      const text = (cell.content ?? [])
        .map((child) => serializeBlock(child, ''))
        .filter((s): s is string => s !== null)
        .join(' ')
        .replace(/\n+/g, ' ')
        .trim();
      // Pipes inside cells must be escaped.
      return text.replace(/\|/g, '\\|');
    }),
  );

  const columnCount = Math.max(...matrix.map((r) => r.length), 1);
  const normalized = matrix.map((row) => {
    const copy = [...row];
    while (copy.length < columnCount) copy.push('');
    return copy;
  });

  const header = normalized[0];
  const body = normalized.slice(1);

  // GFM alignment lives in the separator row. It is read from the header cells,
  // which is where the parser puts the column's alignment.
  const aligns = (rows[0]?.content ?? []).map((cell) => {
    const align = cell.attrs?.align;
    return align === 'left' || align === 'center' || align === 'right' ? align : null;
  });
  const separator = header.map((_, index) => {
    switch (aligns[index]) {
      case 'left':
        return ':---';
      case 'center':
        return ':---:';
      case 'right':
        return '---:';
      default:
        return '---';
    }
  });

  const formatRow = (cells: string[]) => `${indent}| ${cells.join(' | ')} |`;
  const lines = [formatRow(header), formatRow(separator), ...body.map(formatRow)];
  return lines.join('\n');
}

function pickFence(code: string): string {
  // Use a longer fence when the code itself contains backtick fences.
  const matches = code.match(/`{3,}/g);
  if (!matches) return '```';
  const longest = Math.max(...matches.map((m) => m.length));
  return '`'.repeat(longest + 1);
}


// Inline


/**
 * Marks are emitted outermost-first. Which mark goes outermost is decided per
 * run: the one covering the widest span wins. A fixed order cannot work — with
 * bold outermost `*a**b**a*` becomes `*a****b****a*`, and with italic outermost
 * `**a*b*a**` becomes `**a*****b*****a**`; both re-parse as literal asterisks.
 */
const MARK_ORDER: PMMark['type'][] = ['highlight', 'link', 'strike', 'bold', 'italic'];

function serializeInline(nodes: PMNode[]): string {
  return renderInline(nodes, MARK_ORDER);
}

function renderInline(nodes: PMNode[], marks: PMMark['type'][]): string {
  if (marks.length === 0) return nodes.map(serializeInlineLeaf).join('');

  // Widest coverage goes outermost; MARK_ORDER only breaks ties.
  let outer = marks[0];
  let best = -1;
  for (const mark of marks) {
    const coverage = nodes.filter((node) => markKey(node, mark) !== null).length;
    if (coverage > best) {
      best = coverage;
      outer = mark;
    }
  }
  const rest = marks.filter((mark) => mark !== outer);
  if (best === 0) return renderInline(nodes, rest);

  let out = '';
  let index = 0;
  while (index < nodes.length) {
    const key = markKey(nodes[index], outer);
    // Consecutive nodes sharing the same mark state form one run. Nodes that
    // lack the mark are grouped too, so a deeper mark can still span them —
    // recursing per node would split `~~a**b**~~` into `~~a~~~~**b**~~`.
    let end = index + 1;
    while (end < nodes.length && markKey(nodes[end], outer) === key) end += 1;
    const inner = renderInline(nodes.slice(index, end), rest);
    out += key === null ? inner : wrapMark(inner, outer, nodes[index]);
    index = end;
  }
  return out;
}

/** Identity of a mark on a node, or null when the node does not carry it. */
function markKey(node: PMNode, type: PMMark['type']): string | null {
  if (node.type !== 'text') return null;
  const mark = (node.marks ?? []).find((m) => m.type === type);
  if (!mark) return null;
  return `${type}:${JSON.stringify(mark.attrs ?? {})}`;
}

function wrapMark(inner: string, type: PMMark['type'], node: PMNode): string {
  if (!inner) return inner;
  switch (type) {
    case 'bold':
      return wrap(inner, '**');
    case 'italic':
      return wrap(inner, '*');
    case 'strike':
      return wrap(inner, '~~');
    // Highlight is written as inline HTML because Markdown has no colour
    // syntax. It goes outermost so the tags never break emphasis delimiters.
    case 'highlight':
      return `<mark>${inner}</mark>`;
    case 'link': {
      const mark = (node.marks ?? []).find((m) => m.type === 'link');
      const href = String(mark?.attrs?.href ?? '');
      const title = mark?.attrs?.title ? ` "${String(mark.attrs.title)}"` : '';
      return `[${inner}](${href}${title})`;
    }
    default:
      return inner;
  }
}

function serializeInlineLeaf(node: PMNode): string {
  if (node.type === 'hardBreak') return '  \n';

  if (node.type === 'image') {
    const src = String(node.attrs?.src ?? '');
    // Optimistic paste uses blob:/data: URLs until disk write finishes — never
    // let those leak into the Markdown file.
    if (!src || /^(blob:|data:)/i.test(src)) return '';
    const alt = String(node.attrs?.alt ?? '');
    const title = node.attrs?.title ? ` "${String(node.attrs.title)}"` : '';
    return `![${alt}](${src}${title})`;
  }

  if (node.type === 'inlineMath') {
    return `$${String(node.attrs?.value ?? '')}$`;
  }

  if (node.type === 'rawInline') {
    return String(node.attrs?.value ?? '');
  }

  if (node.type !== 'text') {
    // Nested inline containers (rare) — serialize children.
    return serializeInline(node.content ?? []);
  }

  const text = node.text ?? '';
  if (!text) return '';

  // Code is exclusive: it cannot be combined with other marks in Markdown.
  const codeMark = (node.marks ?? []).find((m) => m.type === 'code');
  if (codeMark) {
    const ticks = text.includes('`') ? '``' : '`';
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${ticks}${pad}${text}${pad}${ticks}`;
  }

  return text;
}

function wrap(text: string, delimiter: string): string {
  if (!text.trim()) return text;
  // Keep leading/trailing whitespace outside the emphasis markers.
  const leading = text.match(/^\s*/)?.[0] ?? '';
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${delimiter}${core}${delimiter}${trailing}`;
}
