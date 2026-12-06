import { describe, expect, it } from 'vitest';
import {
  beginPendingImage,
  endPendingImage,
  hasPendingImages,
  hasTransientImageSrcs,
  waitForPendingImages,
} from '../src/editor/pending-images';
import { patchDocImageSrc, removeDocImageSrc } from '../src/editor/image-insert';

describe('pending image gate', () => {
  it('tracks begin/end counts per document', async () => {
    beginPendingImage('a.md');
    beginPendingImage('a.md');
    expect(hasPendingImages('a.md')).toBe(true);
    endPendingImage('a.md');
    expect(hasPendingImages('a.md')).toBe(true);
    const done = waitForPendingImages('a.md', 1000);
    endPendingImage('a.md');
    await expect(done).resolves.toBeUndefined();
    expect(hasPendingImages('a.md')).toBe(false);
  });

  it('detects transient image srcs', () => {
    expect(
      hasTransientImageSrcs({
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'image', attrs: { src: 'blob:http://local/1' } }],
          },
        ],
      }),
    ).toBe(true);
    expect(
      hasTransientImageSrcs({
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'image', attrs: { src: 'assets/a.png' } }],
          },
        ],
      }),
    ).toBe(false);
  });

  it('patches and removes blob previews in stored docs', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'image', attrs: { src: 'blob:x', alt: 'a' } }],
        },
      ],
    };
    const patched = patchDocImageSrc(doc, 'blob:x', '../assets/a.png');
    expect(patched.content[0].content?.[0].attrs?.src).toBe('../assets/a.png');
    const removed = removeDocImageSrc(doc, 'blob:x');
    expect(removed.content[0].content).toEqual([]);
  });
});
