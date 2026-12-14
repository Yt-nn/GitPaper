import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkMath from 'remark-math';
import type { Root, RootContent, PhrasingContent, ListItem, Table, Parent } from 'mdast';

import type { PMMark, PMNode, ParsedMarkdown } from '../types';

/**
 * Markdown -> ProseMirror document.
 *
 * The mdast tree is the semantic standard; this module maps it onto the editor
 * model without going through HTML. Constructs we cannot edit yet are preserved
 * verbatim in `rawBlock` / `rawInline` nodes so nothing is ever silently lost.
 */

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ['yaml'])
  .use(remarkMath);

interface DefinitionMap {
  [identifier: string]: { url: string; title?: string | null };
}

export function parseMarkdown(source: string): ParsedMarkdown {
  const tree = processor.parse(source) as Root;

  let frontMatter: string | null = null;
  const definitions: DefinitionMap = {};
  const body: RootContent[] = [];

  for (const node of tree.children) {
    if (node.type === 'yaml') {
      // Preserve the raw YAML body exactly, including ordering and comments.
      frontMatter = node.value;
      continue;
    }
    if (node.type === 'definition') {
      definitions[normalizeIdentifier(node.identifier)] = {
        url: node.url,
        title: node.title ?? null,
      };
      // Keep the definition itself so reference-style links stay intact.
      body.push(node);
      continue;
    }
    body.push(node);
  }

  const ctx: ConvertContext = { definitions, hasUnsupported: false };
  const content = convertSequence(body, ctx);

  if (content.length === 0) {
    content.push({ type: 'paragraph' });
  }

  return {
    doc: { type: 'doc', content },
    frontMatter,
    hasUnsupportedContent: ctx.hasUnsupported,
  };
}

interface ConvertContext {
  definitions: DefinitionMap;
  hasUnsupported: boolean;
}

function normalizeIdentifier(id: string): string {
  return id.trim().toLowerCase();
}

/**
 * GFM alerts are ordinary blockquotes whose first paragraph starts with
 * `[!NOTE]` / `[!TIP]` / `[!WARNING]` / `[!IMPORTANT]`. remark-gfm 4 does not
 * tag them, so the marker is peeled off here.
 */
const CALLOUT_RE = /^\[!(NOTE|TIP|WARNING|IMPORTANT)\](?=$|\s)[ \t]*(?:\r?\n)?/i;

const DETAILS_FULL =
  /^<details\b[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*)<\/details>\s*$/i;

function unescapeHtml(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}


// Block level


/** Converts a sibling list, stitching `<details>` that a blank line split apart. */
function convertSequence(nodes: RootContent[], ctx: ConvertContext): PMNode[] {
  const out: PMNode[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const stitched = tryStitchDetails(nodes, index, ctx);
    if (stitched) {
      out.push(stitched.node);
      index = stitched.next - 1;
      continue;
    }
    const converted = convertBlock(nodes[index], ctx);
    if (converted) out.push(...converted);
  }
  return out;
}

/** Parses a fragment with the same rules as a document body, without front matter. */
function parseBlocks(source: string, ctx: ConvertContext): PMNode[] {
  const tree = processor.parse(source) as Root;
  return convertSequence(tree.children as RootContent[], ctx);
}

function summaryInlines(source: string, ctx: ConvertContext): PMNode[] | undefined {
  const text = unescapeHtml(source).replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const blocks = parseBlocks(text, ctx);
  const first = blocks[0];
  if (first?.type === 'paragraph' && first.content && first.content.length > 0) {
    return first.content;
  }
  return [{ type: 'text', text }];
}

function detailsNode(summaryRaw: string, body: PMNode[], ctx: ConvertContext): PMNode {
  const content = body.filter(
    (node) => node.type !== 'paragraph' || (node.content && node.content.length > 0),
  );
  if (content.length === 0) content.push({ type: 'paragraph' });
  return {
    type: 'details',
    content: [{ type: 'detailsSummary', content: summaryInlines(summaryRaw, ctx) }, ...content],
  };
}

/** A single HTML node that already contains both the summary and `</details>`. */
function detailsFromHtml(value: string, ctx: ConvertContext): PMNode | null {
  const match = DETAILS_FULL.exec(value.trim());
  if (!match) return null;
  const bodyRaw = match[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const body = bodyRaw.trim() ? parseBlocks(bodyRaw, ctx) : [];
  return detailsNode(match[1], body, ctx);
}

/**
 * `<details>` is an HTML block that ends at the first blank line, so a toggle
 * with two paragraphs arrives as html + blocks + `</details>`. Stitch those
 * back into one editable node. Returns null when this node is not a details
 * open tag, in which case the caller keeps the raw HTML.
 */
function tryStitchDetails(
  nodes: RootContent[],
  index: number,
  ctx: ConvertContext,
): { node: PMNode; next: number } | null {
  const current = nodes[index];
  if (current.type !== 'html') return null;
  const value = current.value;

  const complete = detailsFromHtml(value, ctx);
  if (complete) return { node: complete, next: index + 1 };

  if (!/^<details\b/i.test(value.trim()) || /<\/details>/i.test(value)) return null;

  const summaryMatch = /<summary>([\s\S]*?)<\/summary>/i.exec(value);
  let summaryRaw = '';
  let leftover = value;
  if (summaryMatch && summaryMatch.index !== undefined) {
    summaryRaw = summaryMatch[1];
    leftover = value.slice(summaryMatch.index + summaryMatch[0].length);
  } else {
    leftover = value.replace(/^<details\b[^>]*>/i, '');
  }
  leftover = leftover.replace(/^\r?\n/, '').replace(/\s+$/, '');

  const middle: RootContent[] = [];
  let cursor = index + 1;
  let closed = false;
  let tail = '';
  for (; cursor < nodes.length; cursor += 1) {
    const child = nodes[cursor];
    if (child.type === 'html' && /<\/details>/i.test(child.value)) {
      tail = (child.value.split(/<\/details>/i)[0] ?? '').replace(/^\r?\n/, '').replace(/\s+$/, '');
      closed = true;
      cursor += 1;
      break;
    }
    middle.push(child);
  }
  if (!closed) return null;

  const body: PMNode[] = [];
  if (leftover.trim()) body.push(...parseBlocks(leftover, ctx));
  body.push(...convertSequence(middle, ctx));
  if (tail.trim()) body.push(...parseBlocks(tail, ctx));
  return { node: detailsNode(summaryRaw, body, ctx), next: cursor };
}

function peelCallout(node: { children: RootContent[] }): { kind: string; children: RootContent[] } | null {
  const first = node.children[0];
  if (!first || first.type !== 'paragraph') return null;
  const head = first.children?.[0];
  if (!head || head.type !== 'text' || !head.value) return null;
  const match = CALLOUT_RE.exec(head.value);
  if (!match) return null;

  const rest = head.value.slice(match[0].length);
  const inlines = [...(first.children ?? [])];
  if (rest) inlines[0] = { ...head, value: rest };
  else inlines.shift();

  const kind = match[1].toLowerCase();
  const restBlocks = node.children.slice(1);
  if (inlines.length === 0) return { kind, children: restBlocks };
  return {
    kind,
    children: [{ ...first, children: inlines }, ...restBlocks],
  };
}

function convertBlock(node: RootContent, ctx: ConvertContext): PMNode[] | null {
  switch (node.type) {
    case 'paragraph': {
      const content = convertInline(node.children, ctx);
      return [{ type: 'paragraph', content: content.length ? content : undefined }];
    }

    case 'heading': {
      const content = convertInline(node.children, ctx);
      return [
        {
          type: 'heading',
          attrs: { level: clamp(node.depth, 1, 6) },
          content: content.length ? content : undefined,
        },
      ];
    }

    case 'blockquote': {
      const callout = peelCallout(node as { children: RootContent[] });
      if (callout) {
        const content = convertSequence(callout.children, ctx);
        return [
          {
            type: 'callout',
            attrs: { kind: callout.kind },
            content: content.length ? content : [{ type: 'paragraph' }],
          },
        ];
      }
      const content = convertSequence(node.children as RootContent[], ctx);
      return [{ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] }];
    }

    case 'list': {
      if (node.ordered) {
        const items: PMNode[] = node.children.map((item) => convertListItem(item, ctx));
        return [
          {
            type: 'orderedList',
            attrs: { start: node.start ?? 1, type: null },
            content: items,
          },
        ];
      }
      return convertUnorderedList(node.children, ctx);
    }

    case 'code': {
      return [
        {
          type: 'codeBlock',
          attrs: {
            language: node.lang ?? null,
            meta: node.meta ?? null,
          },
          content: node.value ? [{ type: 'text', text: node.value }] : undefined,
        },
      ];
    }

    case 'thematicBreak':
      return [{ type: 'horizontalRule' }];

    case 'table':
      return [convertTable(node, ctx)];

    case 'html': {
      // HTML made only of images is editable as a normal image paragraph, so a
      // resized image survives the round-trip instead of becoming raw HTML.
      const images = imagesFromHtmlBlock(node.value);
      if (images) return images;
      // Block-level HTML: keep verbatim, never drop.
      ctx.hasUnsupported = true;
      return [{ type: 'rawBlock', attrs: { value: node.value, format: 'html' } }];
    }

    case 'math':
      return [{ type: 'mathBlock', attrs: { value: node.value } }];

    case 'definition':
      ctx.hasUnsupported = true;
      return [
        {
          type: 'rawBlock',
          attrs: {
            value: formatDefinition(node.identifier, node.url, node.title),
            format: 'definition',
          },
        },
      ];

    case 'footnoteDefinition': {
      ctx.hasUnsupported = true;
      // Rebuild the definition so the `[^id]:` marker is not lost.
      const body = node.children
        .map((child) => stringifyRaw(child))
        .join('\n')
        .trim();
      const indented = body
        .split('\n')
        .map((line, i) => (i === 0 ? line : `    ${line}`))
        .join('\n');
      return [
        {
          type: 'rawBlock',
          attrs: { value: `[^${node.identifier}]: ${indented}`, format: 'footnote' },
        },
      ];
    }

    case 'yaml':
      // Handled by the caller; a stray yaml node is preserved verbatim.
      return [{ type: 'rawBlock', attrs: { value: `---\n${node.value}\n---`, format: 'yaml' } }];

    default: {
      // Unknown block: preserve the original source rather than dropping it.
      ctx.hasUnsupported = true;
      return [{ type: 'rawBlock', attrs: { value: stringifyRaw(node), format: 'unknown' } }];
    }
  }
}

/**
 * Splits an unordered list into `bulletList` and `taskList` runs.
 *
 * TipTap's schema requires `taskList` to contain only `taskItem` children and
 * `bulletList` to contain only `listItem` children, so a mixed GFM list must be
 * emitted as several sibling lists.
 */
function convertUnorderedList(items: ListItem[], ctx: ConvertContext): PMNode[] {
  const groups: PMNode[] = [];
  let current: { isTask: boolean; items: PMNode[] } | null = null;

  for (const item of items) {
    const isTask = item.checked === true || item.checked === false;
    const converted = convertListItem(item, ctx);

    if (!current || current.isTask !== isTask) {
      if (current) {
        groups.push({
          type: current.isTask ? 'taskList' : 'bulletList',
          content: current.items,
        });
      }
      current = { isTask, items: [] };
    }
    current.items.push(converted);
  }

  if (current) {
    groups.push({
      type: current.isTask ? 'taskList' : 'bulletList',
      content: current.items,
    });
  }

  return groups;
}

function convertListItem(item: ListItem, ctx: ConvertContext): PMNode {
  const content: PMNode[] = [];

  content.push(...convertSequence(item.children as RootContent[], ctx));

  // TipTap list items require a leading paragraph.
  if (content.length === 0 || content[0].type !== 'paragraph') {
    content.unshift({ type: 'paragraph' });
  }

  if (item.checked === true || item.checked === false) {
    return {
      type: 'taskItem',
      attrs: { checked: item.checked },
      content,
    };
  }

  return { type: 'listItem', content };
}

function convertTable(node: Table, ctx: ConvertContext): PMNode {
  const rows: PMNode[] = node.children.map((row, rowIndex) => {
    const cells: PMNode[] = row.children.map((cell, cellIndex) => {
      const inline = convertInline(cell.children as PhrasingContent[], ctx);
      return {
        type: rowIndex === 0 ? 'tableHeader' : 'tableCell',
        attrs: {
          colspan: 1,
          rowspan: 1,
          colwidth: null,
          // GFM alignment is a column property; the cell attribute is where
          // TipTap stores it, so every cell in the column carries it.
          align: node.align?.[cellIndex] ?? null,
        },
        content: [{ type: 'paragraph', content: inline.length ? inline : undefined }],
      };
    });
    return { type: 'tableRow', content: cells };
  });

  return { type: 'table', content: rows };
}


// Inline level


/** `<img …>` tag as it appears in HTML the editor writes for resized images. */
const IMG_TAG_PATTERN = '<img\\b[^>]*\\/?>';

interface HtmlImageAttrs {
  src: string;
  alt: string | null;
  title: string | null;
  width: number | null;
  /** `<img width="50%">`: kept as raw HTML because it cannot map to pixels. */
  percentWidth: boolean;
}

function imgTagRegex(): RegExp {
  return new RegExp(IMG_TAG_PATTERN, 'gi');
}

/** HTML attribute values are entity-encoded; the editor stores raw text. */
function decodeHtmlAttribute(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function parseImageTag(tag: string): HtmlImageAttrs | null {
  const match = /^<img\b([\s\S]*?)\/?>$/i.exec(tag.trim());
  if (!match) return null;

  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let item: RegExpExecArray | null;
  while ((item = attrRe.exec(match[1])) !== null) {
    attrs[item[1].toLowerCase()] = decodeHtmlAttribute(item[2] ?? item[3] ?? item[4] ?? '');
  }

  const src = attrs.src?.trim();
  if (!src) return null;
  // A percentage width cannot be turned into pixels without the content width,
  // so such images are kept as raw HTML instead of rendering at a wrong size.
  const widthRaw = (attrs.width ?? '').trim();
  const percentWidth = /%$/.test(widthRaw);
  const width =
    !widthRaw || percentWidth
      ? Number.NaN
      : Number.parseInt(widthRaw.replace(/px$/i, ''), 10);
  return {
    src,
    alt: attrs.alt ?? null,
    title: attrs.title ?? null,
    width: Number.isFinite(width) && width > 0 ? width : null,
    percentWidth,
  };
}

function imageNode(image: HtmlImageAttrs): PMNode {
  return {
    type: 'image',
    attrs: { src: image.src, alt: image.alt, title: image.title, width: image.width },
  };
}

/**
 * Parses an HTML block that contains nothing but `<img>` tags (optionally
 * wrapped in `<p align="…">`). This is how the editor persists side-by-side
 * images, and it is also the common GitHub README pattern for image rows.
 * Returns null for any other HTML so the block stays verbatim.
 */
function imagesFromHtmlBlock(value: string): PMNode[] | null {
  const trimmed = value.trim();
  const inner = trimmed.replace(/^<p\b[^>]*>/i, '').replace(/<\/p>$/i, '');

  const tags = inner.match(imgTagRegex());
  if (!tags || tags.length === 0) return null;
  if (inner.replace(imgTagRegex(), '').trim() !== '') return null;

  const parsed = tags
    .map(parseImageTag)
    .filter((image): image is HtmlImageAttrs => image !== null);
  // Percentage widths are expression of layout we cannot represent in pixels;
  // keeping the block verbatim is the only lossless option.
  if (parsed.length === 0 || parsed.some((image) => image.percentWidth)) return null;
  return [{ type: 'paragraph', content: parsed.map(imageNode) }];
}


function convertInline(nodes: PhrasingContent[], ctx: ConvertContext): PMNode[] {
  const out: PMNode[] = [];
  // mdast emits `<mark>` and `</mark>` as separate html nodes with no children,
  // so the open/close pair has to be tracked while walking the siblings.
  // Unbalanced tags fall back to verbatim raw nodes so no source is lost.
  const markBalanced = hasBalancedMarkTags(nodes);
  const highlightStarts: number[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        if (node.value) out.push({ type: 'text', text: node.value });
        break;

      case 'strong':
        out.push(...applyMark(convertInline(node.children, ctx), { type: 'bold' }));
        break;

      case 'emphasis':
        out.push(...applyMark(convertInline(node.children, ctx), { type: 'italic' }));
        break;

      case 'delete':
        out.push(...applyMark(convertInline(node.children, ctx), { type: 'strike' }));
        break;

      case 'inlineCode':
        out.push({ type: 'text', text: node.value, marks: [{ type: 'code' }] });
        break;

      case 'link': {
        const mark: PMMark = {
          type: 'link',
          attrs: { href: node.url, title: node.title ?? null },
        };
        const children = convertInline(node.children, ctx);
        out.push(...applyMark(children, mark));
        break;
      }

      case 'linkReference': {
        const def = ctx.definitions[normalizeIdentifier(node.identifier)];
        if (def) {
          const mark: PMMark = {
            type: 'link',
            attrs: { href: def.url, title: def.title ?? null },
          };
          out.push(...applyMark(convertInline(node.children, ctx), mark));
        } else {
          ctx.hasUnsupported = true;
          out.push({
            type: 'rawInline',
            attrs: { value: `[${plainText(node.children)}][${node.label ?? node.identifier}]` },
          });
        }
        break;
      }

      case 'image': {
        out.push({
          type: 'image',
          attrs: {
            src: node.url,
            alt: node.alt ?? null,
            title: node.title ?? null,
          },
        });
        break;
      }

      case 'imageReference': {
        const def = ctx.definitions[normalizeIdentifier(node.identifier)];
        if (def) {
          out.push({
            type: 'image',
            attrs: { src: def.url, alt: node.alt ?? null, title: def.title ?? null },
          });
        } else {
          ctx.hasUnsupported = true;
          out.push({
            type: 'rawInline',
            attrs: { value: `![${node.alt ?? ''}][${node.label ?? node.identifier}]` },
          });
        }
        break;
      }

      case 'break':
        out.push({ type: 'hardBreak' });
        break;

      case 'inlineMath':
        out.push({ type: 'inlineMath', attrs: { value: node.value } });
        break;

      case 'html': {
        // A single `<img …>` tag becomes a real image node so width survives.
        // Percentage widths stay raw inline HTML to avoid losing the ratio.
        const image = parseImageTag(node.value);
        if (image && !image.percentWidth) {
          out.push(imageNode(image));
          break;
        }
        // `<mark>` is the one inline HTML tag we round-trip as a real mark, so
        // highlighting stays editable instead of becoming a read-only blob.
        const tag = node.value.trim().toLowerCase();
        if (markBalanced && tag === '<mark>') {
          highlightStarts.push(out.length);
          break;
        }
        if (markBalanced && tag === '</mark>') {
          const start = highlightStarts.pop();
          if (start !== undefined) {
            for (let index = start; index < out.length; index += 1) {
              out[index] = withMark(out[index], { type: 'highlight' });
            }
            break;
          }
        }
        ctx.hasUnsupported = true;
        out.push({ type: 'rawInline', attrs: { value: node.value } });
        break;
      }

      case 'footnoteReference':
        ctx.hasUnsupported = true;
        out.push({ type: 'rawInline', attrs: { value: `[^${node.identifier}]` } });
        break;

      default: {
        ctx.hasUnsupported = true;
        out.push({ type: 'rawInline', attrs: { value: stringifyRaw(node) } });
        break;
      }
    }
  }

  // An unclosed `<mark>` would otherwise silently swallow the rest of the
  // paragraph, so the mark is only applied when the pair is balanced.
  if (highlightStarts.length > 0) {
    ctx.hasUnsupported = true;
  }

  return out;
}

/** True when every `<mark>` in this inline run has a matching `</mark>`. */
function hasBalancedMarkTags(nodes: PhrasingContent[]): boolean {
  let depth = 0;
  for (const node of nodes) {
    if (node.type !== 'html') continue;
    const tag = node.value.trim().toLowerCase();
    if (tag === '<mark>') depth += 1;
    else if (tag === '</mark>') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/** Adds a mark to a single node, leaving atom nodes untouched. */
function withMark(node: PMNode, mark: PMMark): PMNode {
  if (node.type !== 'text') return node;
  const marks = node.marks ? [...node.marks] : [];
  if (!marks.some((m) => m.type === mark.type)) marks.push(mark);
  return { ...node, marks };
}

function applyMark(nodes: PMNode[], mark: PMMark): PMNode[] {
  return nodes.map((node) => {
    if (node.type !== 'text') {
      // Marks cannot be applied to atom nodes (images, math); leave them as-is.
      return node;
    }
    const marks = node.marks ? [...node.marks] : [];
    const exists = marks.some(
      (m) => m.type === mark.type && JSON.stringify(m.attrs ?? {}) === JSON.stringify(mark.attrs ?? {}),
    );
    if (!exists) marks.push(mark);
    return { ...node, marks };
  });
}

function plainText(nodes: PhrasingContent[]): string {
  let out = '';
  for (const node of nodes) {
    if ('value' in node && typeof node.value === 'string') out += node.value;
    else if ('children' in node) out += plainText((node as Parent).children as PhrasingContent[]);
  }
  return out;
}

function formatDefinition(identifier: string, url: string, title?: string | null): string {
  const t = title ? ` "${title}"` : '';
  return `[${identifier}]: ${url}${t}`;
}

/**
 * Best-effort source reconstruction for nodes we do not model. Used only as a
 * last resort so content is never dropped.
 */
function stringifyRaw(node: unknown): string {
  const n = node as { type?: string; value?: string; children?: unknown[] };
  if (typeof n.value === 'string') return n.value;
  if (Array.isArray(n.children)) {
    return n.children.map((c) => stringifyRaw(c)).join('\n');
  }
  return '';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
