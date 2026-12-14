/**
 * Path helpers for repository-relative Markdown assets.
 *
 * Markdown resolves image and link paths against the directory of the document
 * that contains them, while the backend saves assets relative to the repository
 * root. Converting between the two is the difference between an image that
 * renders on GitHub and one that 404s.
 */

/** Directory part of a repository path, without a trailing slash. */
function dirOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

/** Decodes `%20`-style escapes without throwing on malformed input. */
function decodePercent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Converts a repository-root-relative asset path into a path relative to the
 * document that will reference it.
 *
 * `toDocumentRelative('2026-11/notes.md', 'assets/images/a.png')`
 *   → `'../assets/images/a.png'`
 * `toDocumentRelative('README.md', 'assets/images/a.png')`
 *   → `'assets/images/a.png'`
 *
 * A document at the repository root keeps the plain path, which is what most
 * repositories expect and what the previous behaviour produced.
 */
export function toDocumentRelative(documentPath: string, assetPath: string): string {
  const docDir = dirOf(documentPath.replace(/\\/g, '/'));
  const asset = assetPath.replace(/\\/g, '/').replace(/^\.\//, '');

  if (!docDir) return asset;

  const docParts = docDir.split('/').filter(Boolean);
  const assetParts = asset.split('/').filter(Boolean);

  // Drop the shared prefix, then walk up once per remaining document segment.
  let shared = 0;
  while (
    shared < docParts.length &&
    shared < assetParts.length &&
    docParts[shared] === assetParts[shared]
  ) {
    shared += 1;
  }

  const up = docParts.length - shared;
  const rest = assetParts.slice(shared);
  if (rest.length === 0) return '.';

  return [...Array<string>(up).fill('..'), ...rest].join('/');
}

/**
 * Resolves a document-relative path back to a repository-root-relative path.
 *
 * Used when the editor needs to load an image: the stored `src` is relative to
 * the document, but the file lives at a known root-relative location.
 */
export function toRepoRelative(documentPath: string, src: string): string {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;

  const docDir = dirOf(documentPath.replace(/\\/g, '/'));
  const stack = docDir ? docDir.split('/').filter(Boolean) : [];

  // The Markdown destination may be percent-encoded (`my%20photo.png`); the
  // filesystem path is the decoded form.
  for (const segment of decodePercent(src.replace(/\\/g, '/')).split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  return stack.join('/');
}
