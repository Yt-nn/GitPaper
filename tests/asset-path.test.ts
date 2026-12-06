import { describe, expect, it } from 'vitest';
import { toDocumentRelative, toRepoRelative } from '../src/editor/asset-path';

/**
 * Markdown resolves image paths against the document's own directory, while the
 * backend saves assets relative to the repository root. Getting this conversion
 * wrong is what made pasted images 404 on GitHub from any subdirectory.
 */
describe('toDocumentRelative', () => {
  it('keeps the plain path for a document at the repository root', () => {
    expect(toDocumentRelative('README.md', 'assets/images/a.png')).toBe(
      'assets/images/a.png',
    );
  });

  it('walks up one level for a document in a subdirectory', () => {
    expect(toDocumentRelative('2026-11/notes.md', 'assets/images/a.png')).toBe(
      '../assets/images/a.png',
    );
  });

  it('walks up once per directory level', () => {
    expect(toDocumentRelative('a/b/c.md', 'assets/images/a.png')).toBe(
      '../../assets/images/a.png',
    );
  });

  it('does not walk up when the asset is inside the document directory', () => {
    expect(toDocumentRelative('docs/guide.md', 'docs/images/a.png')).toBe('images/a.png');
  });

  it('handles a shared prefix correctly', () => {
    expect(toDocumentRelative('docs/api/ref.md', 'docs/images/a.png')).toBe(
      '../images/a.png',
    );
  });

  it('normalizes backslashes from Windows paths', () => {
    expect(toDocumentRelative('2026-11\\notes.md', 'assets\\images\\a.png')).toBe(
      '../assets/images/a.png',
    );
  });
});

describe('toRepoRelative', () => {
  it('resolves a document-relative path back to the repository root', () => {
    expect(toRepoRelative('2026-11/notes.md', '../assets/images/a.png')).toBe(
      'assets/images/a.png',
    );
  });

  it('leaves a root-level document path unchanged', () => {
    expect(toRepoRelative('README.md', 'assets/images/a.png')).toBe('assets/images/a.png');
  });

  it('passes remote URLs through untouched', () => {
    expect(toRepoRelative('docs/a.md', 'https://example.com/x.png')).toBe(
      'https://example.com/x.png',
    );
  });

  it('round-trips with toDocumentRelative', () => {
    const docPath = 'a/b/note.md';
    const asset = 'assets/images/x.png';
    const relative = toDocumentRelative(docPath, asset);
    expect(toRepoRelative(docPath, relative)).toBe(asset);
  });
});
