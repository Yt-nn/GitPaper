/**
 * ProseMirror document model used by the editor.
 *
 * The Markdown AST (mdast) is the semantic source of truth for the file format;
 * this model is only the editing state. Conversion happens exclusively through
 * `markdown-parser` and `markdown-serializer`.
 */

export interface PMMark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'highlight';
  attrs?: { href?: string; title?: string | null };
}

export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  marks?: PMMark[];
  text?: string;
}

export interface PMDoc {
  type: 'doc';
  content: PMNode[];
}

/** Result of parsing a Markdown file into editor state. */
export interface ParsedMarkdown {
  doc: PMDoc;
  /** Raw YAML front matter body (without `---` fences), or null. */
  frontMatter: string | null;
  /** True when the source contained constructs we can only preserve verbatim. */
  hasUnsupportedContent: boolean;
}

export const emptyDoc = (): PMDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph' }],
});
