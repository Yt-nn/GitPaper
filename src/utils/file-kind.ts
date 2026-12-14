/**
 * File kind detection shared by the file tree, tab bar and editor router.
 *
 * Three behaviours:
 *  - `markdown`  → WYSIWYG editor
 *  - `text`      → plain-text editor (txt/json/yaml/code/...)
 *  - `image` / `pdf` / `office` / `binary` → read-only preview
 */

export type FileKind = 'markdown' | 'text' | 'image' | 'pdf' | 'office' | 'binary';

// `.mdx` embeds JSX/ESM which the Markdown parser cannot model; opening it in
// the WYSIWYG editor would rewrite those constructs. It stays in the plain-text
// editor so the file is preserved byte-for-byte.
const MARKDOWN_EXTS = new Set(['md', 'markdown']);

const IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico',
]);

const PDF_EXTS = new Set(['pdf']);

const OFFICE_EXTS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
]);

/** Extensions edited as plain text. */
const TEXT_EXTS = new Set([
  'txt', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'log', 'csv', 'tsv', 'xml', 'html', 'htm', 'css', 'scss', 'less',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'rs', 'go', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs',
  'rb', 'php', 'swift', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'gitignore', 'editorconfig',
  'lock', 'properties', 'gradle', 'makefile', 'cmake', 'mdx',
]);

/** Files without an extension that are still plain text. */
const TEXT_FILENAMES = new Set([
  'dockerfile', 'makefile', 'license', 'readme', 'changelog', 'authors',
  '.gitignore', '.gitattributes', '.editorconfig', '.env', '.npmrc', '.prettierrc',
]);

export function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function fileNameOf(path: string): string {
  return path.split('/').pop() ?? path;
}

export function fileKind(path: string): FileKind {
  const name = fileNameOf(path).toLowerCase();
  const ext = extensionOf(path);

  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (OFFICE_EXTS.has(ext)) return 'office';
  if (TEXT_EXTS.has(ext)) return 'text';
  if (TEXT_FILENAMES.has(name)) return 'text';
  return 'binary';
}

/** True when the file can be edited (markdown or plain text). */
export function isEditable(path: string): boolean {
  const kind = fileKind(path);
  return kind === 'markdown' || kind === 'text';
}

/** True when the file is shown as a read-only preview. */
export function isPreviewOnly(path: string): boolean {
  return !isEditable(path);
}

/** Human-readable label for the preview header. */
export function kindLabel(kind: FileKind): string {
  switch (kind) {
    case 'markdown':
      return 'Markdown';
    case 'text':
      return '文本';
    case 'image':
      return '图片';
    case 'pdf':
      return 'PDF';
    case 'office':
      return 'Office 文档';
    default:
      return '二进制文件';
  }
}

/** Language hint for syntax highlighting in the plain-text editor. */
export function languageOf(path: string): string {
  const ext = extensionOf(path);
  const map: Record<string, string> = {
    json: 'json',
    jsonc: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    xml: 'xml',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    vue: 'vue',
    py: 'python',
    rs: 'rust',
    go: 'go',
    java: 'java',
    kt: 'kotlin',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    cs: 'csharp',
    rb: 'ruby',
    php: 'php',
    swift: 'swift',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    ps1: 'powershell',
    sql: 'sql',
    graphql: 'graphql',
    gql: 'graphql',
    ini: 'ini',
    cfg: 'ini',
    conf: 'ini',
    properties: 'ini',
    csv: 'csv',
    tsv: 'csv',
    md: 'markdown',
    markdown: 'markdown',
  };
  return map[ext] ?? 'text';
}
