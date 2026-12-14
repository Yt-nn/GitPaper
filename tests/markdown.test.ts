import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMarkdown } from '../src/editor/markdown-parser';
import { serializeMarkdown } from '../src/editor/markdown-serializer';
import type { PMDoc, PMNode } from '../src/editor/types';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'markdown-fixtures');

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8');
}

function roundTrip(source: string): string {
  const parsed = parseMarkdown(source);
  return serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
}

/** Extracts all text content from a document, ignoring formatting. */
function collectText(doc: PMDoc): string {
  const parts: string[] = [];
  const walk = (node: PMNode) => {
    if (node.text) parts.push(node.text);
    if (node.type === 'codeBlock') {
      parts.push((node.content ?? []).map((c) => c.text ?? '').join(''));
    }
    if (node.type === 'rawBlock' || node.type === 'rawInline') {
      parts.push(String(node.attrs?.value ?? ''));
    }
    for (const child of node.content ?? []) walk(child);
  };
  for (const node of doc.content) walk(node);
  return parts.join('\n');
}

/** Collects every node type present in a document. */
function collectTypes(doc: PMDoc): Set<string> {
  const types = new Set<string>();
  const walk = (node: PMNode) => {
    types.add(node.type);
    for (const mark of node.marks ?? []) types.add(`mark:${mark.type}`);
    for (const child of node.content ?? []) walk(child);
  };
  for (const node of doc.content) walk(node);
  return types;
}

const fixtures = readdirSync(FIXTURE_DIR).filter((f: string) => f.endsWith('.md'));

describe('Markdown fixtures exist', () => {
  const required = [
    'basic.md',
    'headings.md',
    'lists.md',
    'tables.md',
    'images.md',
    'code.md',
    'frontmatter.md',
    'html.md',
    'links.md',
    'gfm.md',
    'nested-lists.md',
    'mixed-content.md',
    'callouts.md',
    'details.md',
  ];

  it.each(required)('has %s', (name: string) => {
    expect(fixtures).toContain(name);
  });
});

describe('Markdown round-trip', () => {
  it.each(fixtures)('%s survives parse -> serialize -> parse', (name: string) => {
    const source = loadFixture(name);

    const first = parseMarkdown(source);
    const serialized = serializeMarkdown(first.doc, { frontMatter: first.frontMatter });
    const second = parseMarkdown(serialized);

    // Semantic structure must be identical after a round trip.
    expect(collectTypes(second.doc)).toEqual(collectTypes(first.doc));

    // No text content may be lost.
    const originalText = collectText(first.doc).replace(/\s+/g, ' ').trim();
    const roundTrippedText = collectText(second.doc).replace(/\s+/g, ' ').trim();
    expect(roundTrippedText).toBe(originalText);

    // Front matter must be preserved byte-for-byte.
    expect(second.frontMatter).toBe(first.frontMatter);
  });

  it.each(fixtures)('%s is stable on a second round trip', (name: string) => {
    const source = loadFixture(name);
    const once = roundTrip(source);
    const twice = roundTrip(once);
    expect(twice).toBe(once);
  });
});

describe('Front matter preservation', () => {
  it('keeps key order and nested structures', () => {
    const source = loadFixture('frontmatter.md');
    const parsed = parseMarkdown(source);

    expect(parsed.frontMatter).toContain('title: GitPaper');
    expect(parsed.frontMatter).toContain('date: 2026-11-30');
    expect(parsed.frontMatter).toContain('  - markdown');
    expect(parsed.frontMatter).toContain('author:');

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output.startsWith('---\ntitle: GitPaper')).toBe(true);
    expect(output).toContain('  - github');
    expect(output).toContain('  name: GitPaper Team');
  });

  it('does not emit front matter when absent', () => {
    const parsed = parseMarkdown('# Title\n\nBody');
    expect(parsed.frontMatter).toBeNull();
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output.startsWith('---')).toBe(false);
  });

  it('preserves front matter when the body is edited', () => {
    const source = loadFixture('frontmatter.md');
    const parsed = parseMarkdown(source);

    // Simulate an edit: replace the body with new content.
    const edited: PMDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New body.' }] }],
    };
    const output = serializeMarkdown(edited, { frontMatter: parsed.frontMatter });

    expect(output).toContain('title: GitPaper');
    expect(output).toContain('New body.');
    expect(output).not.toContain('Document with Front Matter');
  });
});

describe('Code block language preservation', () => {
  it('keeps language tags', () => {
    const source = loadFixture('code.md');
    const parsed = parseMarkdown(source);

    const languages: (string | null)[] = [];
    const walk = (node: PMNode) => {
      if (node.type === 'codeBlock') {
        languages.push((node.attrs?.language as string | null) ?? null);
      }
      for (const child of node.content ?? []) walk(child);
    };
    for (const node of parsed.doc.content) walk(node);

    expect(languages).toContain('rust');
    expect(languages).toContain('typescript');
    expect(languages).toContain('python');
    expect(languages).toContain(null);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('```rust');
    expect(output).toContain('```typescript');
    expect(output).toContain('```python');
  });
});

describe('Image path preservation', () => {
  it('keeps relative paths untouched', () => {
    const source = loadFixture('images.md');
    const parsed = parseMarkdown(source);

    const srcs: string[] = [];
    const walk = (node: PMNode) => {
      if (node.type === 'image') srcs.push(String(node.attrs?.src ?? ''));
      for (const child of node.content ?? []) walk(child);
    };
    for (const node of parsed.doc.content) walk(node);

    expect(srcs).toContain('../assets/images/architecture.png');
    expect(srcs).toContain('../assets/images/screenshot.png');
    expect(srcs).toContain('assets/icon.svg');
    expect(srcs).toContain('https://example.com/image.png');

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('![Architecture](../assets/images/architecture.png)');
    expect(output).toContain('"Main window"');
  });

  it('round-trips a resized image as HTML img with width', () => {
    const source = '<img src="../assets/images/a.png" alt="Arch" width="420" />';

    const parsed = parseMarkdown(source);
    const paragraph = parsed.doc.content[0];
    expect(paragraph.type).toBe('paragraph');
    expect(paragraph.content?.[0].type).toBe('image');
    expect(paragraph.content?.[0].attrs?.width).toBe(420);

    const output = serializeMarkdown(parsed.doc);
    expect(output.trim()).toBe('<img src="../assets/images/a.png" alt="Arch" width="420" />');
  });

  it('decodes HTML entities in image attributes exactly once', () => {
    const source = '<img src="a.png" alt="Tom &amp; Jerry" title="A &lt; B" width="300" />';
    const parsed = parseMarkdown(source);
    const image = parsed.doc.content[0].content?.[0];
    expect(image?.attrs?.alt).toBe('Tom & Jerry');
    expect(image?.attrs?.title).toBe('A < B');

    const output = serializeMarkdown(parsed.doc);
    expect(output).toContain('alt="Tom &amp; Jerry"');
    expect(output).toContain('title="A &lt; B"');
    expect(output).toContain('width="300"');
  });

  it('keeps side-by-side images in one paragraph', () => {
    const source = '<p align="center">\n<img src="a.png" width="240" />\n<img src="b.png" width="240" />\n</p>';

    const parsed = parseMarkdown(source);
    const paragraph = parsed.doc.content[0];
    expect(paragraph.content?.map((node) => node.type)).toEqual(['image', 'image']);
    expect(paragraph.content?.map((node) => node.attrs?.width)).toEqual([240, 240]);

    const output = serializeMarkdown(parsed.doc);
    expect(output).toContain('<img src="a.png" width="240" /><img src="b.png" width="240" />');
  });

  it('keeps an image row stable when only one image is resized', () => {
    const doc: PMDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'image', attrs: { src: 'a.png', alt: null, title: null, width: 240 } },
            { type: 'image', attrs: { src: 'b.png', alt: null, title: null, width: null } },
          ],
        },
      ],
    };

    const once = serializeMarkdown(doc);
    // Mixing Markdown and HTML on one line would turn the whole line into an
    // HTML block, so both images must be HTML here.
    expect(once).toContain('<img src="a.png" width="240" /><img src="b.png" />');

    const parsed = parseMarkdown(once);
    const paragraph = parsed.doc.content[0];
    expect(paragraph.content?.length).toBe(2);
    expect(paragraph.content?.every((node) => node.type === 'image')).toBe(true);
    expect(serializeMarkdown(parsed.doc)).toBe(once);
  });

  it('keeps percentage-width HTML images untouched', () => {
    // A percentage cannot be turned into a pixel width, so the raw HTML must
    // survive verbatim instead of becoming a wrongly sized image node.
    const source = '<p align="center"><img src="a.png" width="50%"></p>';
    expect(serializeMarkdown(parseMarkdown(source).doc).trim()).toBe(source);

    const inlineSource = 'Logo: <img src="logo.png" width="40%"> here';
    expect(serializeMarkdown(parseMarkdown(inlineSource).doc).trim()).toBe(inlineSource);
  });

  it('percent-encodes local paths that would break the Markdown grammar', () => {
    const doc: PMDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'image',
              attrs: { src: 'assets/my photo #1.png', alt: 'a]b', title: null, width: null },
            },
          ],
        },
      ],
    };
    const output = serializeMarkdown(doc);
    expect(output).toBe('![a\\]b](assets/my%20photo%20%231.png)\n');

    // The encoded form is what a real parser sees, and a second serialization
    // must not double-encode the `%`.
    const parsed = parseMarkdown(output);
    expect(parsed.doc.content[0].content?.[0].attrs?.src).toBe(
      'assets/my%20photo%20%231.png',
    );
    expect(serializeMarkdown(parsed.doc)).toBe(output);
  });

  it('percent-encodes spaces in local link hrefs', () => {
    const doc: PMDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: '指南',
              marks: [{ type: 'link', attrs: { href: 'docs/my guide.md', title: null } }],
            },
          ],
        },
      ],
    };
    expect(serializeMarkdown(doc)).toBe('[指南](docs/my%20guide.md)\n');
  });
});

describe('Link preservation', () => {
  it('keeps hrefs and titles', () => {
    const source = loadFixture('links.md');
    const parsed = parseMarkdown(source);

    const hrefs: string[] = [];
    const walk = (node: PMNode) => {
      for (const mark of node.marks ?? []) {
        if (mark.type === 'link') hrefs.push(String(mark.attrs?.href ?? ''));
      }
      for (const child of node.content ?? []) walk(child);
    };
    for (const node of parsed.doc.content) walk(node);

    expect(hrefs).toContain('https://example.com');
    expect(hrefs).toContain('./docs/guide.md');
    expect(hrefs).toContain('#section-one');
    expect(hrefs).toContain('https://example.com/reference');

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('(./docs/guide.md)');
    expect(output).toContain('"Example Title"');
  });
});

describe('Unsupported syntax is never dropped', () => {
  it('preserves raw HTML blocks', () => {
    const source = loadFixture('html.md');
    const parsed = parseMarkdown(source);

    expect(parsed.hasUnsupportedContent).toBe(true);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('<div class="callout">');
    expect(output).toContain('<strong>Note:</strong>');
    expect(output).toContain('<details>');
    expect(output).toContain('</details>');
    expect(output).toContain('<kbd>Ctrl</kbd>');
  });

  it('preserves footnote definitions', () => {
    const source = loadFixture('gfm.md');
    const parsed = parseMarkdown(source);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });

    expect(output).toContain('[^1]');
    expect(output).toContain('This is the footnote content.');
  });
});

describe('GFM features', () => {
  it('parses task lists with checked state', () => {
    const source = loadFixture('gfm.md');
    const parsed = parseMarkdown(source);

    const states: boolean[] = [];
    const walk = (node: PMNode) => {
      if (node.type === 'taskItem') states.push(Boolean(node.attrs?.checked));
      for (const child of node.content ?? []) walk(child);
    };
    for (const node of parsed.doc.content) walk(node);

    expect(states).toEqual([true, false, false]);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('- [x] Completed task');
    expect(output).toContain('- [ ] Pending task');
  });

  it('parses tables with header rows', () => {
    const source = loadFixture('tables.md');
    const parsed = parseMarkdown(source);

    const types = collectTypes(parsed.doc);
    expect(types.has('table')).toBe(true);
    expect(types.has('tableRow')).toBe(true);
    expect(types.has('tableHeader')).toBe(true);
    expect(types.has('tableCell')).toBe(true);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('| Name | Type | Description |');
    expect(output).toContain('| --- | --- | --- |');
  });
});

describe('Nested lists', () => {
  it('preserves nesting depth', () => {
    const source = loadFixture('nested-lists.md');
    const parsed = parseMarkdown(source);

    let maxDepth = 0;
    const walk = (node: PMNode, depth: number) => {
      if (node.type === 'bulletList' || node.type === 'orderedList') {
        maxDepth = Math.max(maxDepth, depth);
        for (const child of node.content ?? []) walk(child, depth + 1);
      } else {
        for (const child of node.content ?? []) walk(child, depth);
      }
    };
    for (const node of parsed.doc.content) walk(node, 1);

    expect(maxDepth).toBeGreaterThanOrEqual(3);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('  - Level 2 item');
    expect(output).toContain('    - Level 3 item');
  });

  it('keeps nested task items nested after a round trip', () => {
    const source = `- [ ] 舆情平台功能优化
  - [ ] AI摘要功能开发以及相关工作流搭建
  - [ ] 二三次预警的字段确认
- [ ] 信息化月刊整理
  - [ ] 输出一稿
`;
    const parsed = parseMarkdown(source);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    const again = parseMarkdown(output);

    const list = again.doc.content[0];
    expect(list.type).toBe('taskList');
    expect(list.content).toHaveLength(2);
    // Each parent keeps its own sub-list instead of absorbing the children as
    // paragraph text (which is what a 6-space indent produced).
    expect(list.content?.[0].content?.map((c) => c.type)).toEqual(['paragraph', 'taskList']);
    expect(list.content?.[1].content?.map((c) => c.type)).toEqual(['paragraph', 'taskList']);
  });

  it('keeps a second paragraph inside a list item', () => {
    const source = '- 第一段\n\n  第二段\n- 下一项\n';
    const parsed = parseMarkdown(source);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    const again = parseMarkdown(output);

    const item = again.doc.content[0].content?.[0];
    expect(item?.content?.map((c) => c.type)).toEqual(['paragraph', 'paragraph']);
  });
});

describe('Inline emphasis nesting', () => {
  it.each([
    '~~删除**粗体**~~',
    '**粗体~~删除~~粗体**',
    '*斜体**粗体**斜体*',
    '**粗体*斜体*粗体**',
    '[**粗体**链接](https://a.com)',
    '<mark>**粗体**高亮</mark>',
  ])('%s survives a round trip unchanged', (source: string) => {
    expect(roundTrip(`${source}\n`)).toBe(`${source}\n`);
  });
});

describe('Code block content', () => {
  it('keeps consecutive blank lines inside a fence', () => {
    const source = '```\na\n\n\n\nb\n```\n';
    expect(roundTrip(source)).toBe(source);
  });

  it('keeps blank lines inside a fenced block in a list item', () => {
    const source = '- 说明\n\n  ```\n  a\n\n\n  b\n  ```\n';
    expect(roundTrip(source)).toBe(source);
  });
});

describe('Table alignment', () => {
  it('keeps the alignment row', () => {
    const source = '| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| a | b | c |\n';
    expect(roundTrip(source)).toBe(source);
  });
});

describe('Callouts', () => {
  it('round-trips GFM alerts as callout nodes', () => {
    const source = loadFixture('callouts.md');
    const parsed = parseMarkdown(source);
    const kinds: string[] = [];
    const walk = (node: PMNode) => {
      if (node.type === 'callout') kinds.push(String(node.attrs?.kind));
      for (const child of node.content ?? []) walk(child);
    };
    for (const node of parsed.doc.content) walk(node);

    expect(kinds).toEqual(['note', 'tip', 'warning', 'important']);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('> [!NOTE]');
    expect(output).toContain('> [!TIP]');
    expect(output).toContain('> [!WARNING]');
    expect(output).toContain('> [!IMPORTANT]');
    expect(output).toContain('**粗体**');
  });
});

describe('Details toggles', () => {
  it('round-trips details blocks', () => {
    const source = loadFixture('details.md');
    const parsed = parseMarkdown(source);
    const types = collectTypes(parsed.doc);
    expect(types.has('details')).toBe(true);
    expect(types.has('detailsSummary')).toBe(true);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('<details><summary>展开查看</summary>');
    expect(output).toContain('<details><summary>分两段</summary>');
    expect(output).toContain('</details>');
    expect(output).toContain('这里是折叠正文。');
    expect(output).toContain('第一段');
    expect(output).toContain('第二段');
  });
});

describe('Math support', () => {
  it('parses inline and block math', () => {
    const source = loadFixture('mixed-content.md');
    const parsed = parseMarkdown(source);

    const types = collectTypes(parsed.doc);
    expect(types.has('inlineMath')).toBe(true);
    expect(types.has('mathBlock')).toBe(true);

    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('$E = mc^2$');
    expect(output).toContain('$$');
    expect(output).toContain('\\frac{\\sqrt{\\pi}}{2}');
  });
});

describe('Edge cases', () => {
  it('handles an empty document', () => {
    const parsed = parseMarkdown('');
    expect(parsed.doc.content.length).toBeGreaterThan(0);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output.trim()).toBe('');
  });

  it('handles a document with only front matter', () => {
    const parsed = parseMarkdown('---\ntitle: Only\n---\n');
    expect(parsed.frontMatter).toBe('title: Only');
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('title: Only');
  });

  it('escapes pipes inside table cells', () => {
    const doc: PMDoc = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'a|b' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const output = serializeMarkdown(doc);
    expect(output).toContain('a\\|b');
  });

  it('uses a longer fence when code contains backticks', () => {
    const doc: PMDoc = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'md' },
          content: [{ type: 'text', text: '```\ninner\n```' }],
        },
      ],
    };
    const output = serializeMarkdown(doc);
    expect(output.startsWith('````md')).toBe(true);
  });

  it('keeps Chinese text intact', () => {
    const source = '# 中文标题\n\n这是一个包含**粗体**和*斜体*的段落。\n';
    const parsed = parseMarkdown(source);
    const output = serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
    expect(output).toContain('# 中文标题');
    expect(output).toContain('**粗体**');
    expect(output).toContain('*斜体*');
  });
});

describe('ordered list numbering', () => {
  it('preserves a non-1 start after a paragraph interruption', () => {
    const source = '1. one\n2. two\n\nparagraph\n\n3. three\n4. four\n';
    expect(roundTrip(source)).toBe(source);
  });
});
