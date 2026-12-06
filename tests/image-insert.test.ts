import { describe, expect, it } from 'vitest';
import { assetDirFor, pasteFileName } from '../src/editor/image-insert';

describe('assetDirFor', () => {
  it('uses the repo assets folder by default', () => {
    expect(assetDirFor('notes/a.md', 'repo')).toBe('assets/images');
  });

  it('places assets next to the document when asked', () => {
    expect(assetDirFor('notes/a.md', 'alongside')).toBe('notes/assets');
    expect(assetDirFor('README.md', 'alongside')).toBe('assets/images');
  });
});

describe('pasteFileName', () => {
  it('stamps generic clipboard names', () => {
    const name = pasteFileName(new File([], 'image.png', { type: 'image/png' }));
    expect(name.startsWith('paste-')).toBe(true);
    expect(name.endsWith('.png')).toBe(true);
  });

  it('keeps meaningful names', () => {
    expect(pasteFileName(new File([], 'diagram-v2.png', { type: 'image/png' }))).toBe(
      'diagram-v2.png',
    );
  });
});
