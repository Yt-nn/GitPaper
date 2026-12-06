import { describe, expect, it } from 'vitest';
import {
  applyChoice,
  allConflictsResolved,
  buildMergePlan,
  composeMerged,
  splitMarkdownSections,
} from '../src/editor/conflict-merge';

describe('splitMarkdownSections', () => {
  it('splits on AT headings and keeps preamble', () => {
    const sections = splitMarkdownSections(
      ['Intro line', '', '# One', 'body one', '## Two', 'body two'].join('\n'),
    );
    expect(sections.map((s) => s.key)).toEqual(['', 'one', 'two']);
    expect(sections[1].raw).toContain('# One');
    expect(sections[2].raw).toContain('## Two');
  });
});

describe('buildMergePlan', () => {
  it('auto-keeps identical sides', () => {
    const md = '# Title\n\nHello\n';
    const plan = buildMergePlan(md, md, md);
    expect(plan.conflictCount).toBe(0);
    expect(composeMerged(plan.blocks)).toBe(md);
  });

  it('takes theirs when only remote changed a section', () => {
    const base = '# A\n\nold\n\n# B\n\nsame\n';
    const ours = base;
    const theirs = '# A\n\nnew remote\n\n# B\n\nsame\n';
    const plan = buildMergePlan(base, ours, theirs);
    expect(plan.conflictCount).toBe(0);
    expect(composeMerged(plan.blocks)).toContain('new remote');
    expect(composeMerged(plan.blocks)).toContain('# B');
  });

  it('takes ours when only local changed a section', () => {
    const base = '# A\n\nold\n';
    const ours = '# A\n\nlocal edit\n';
    const theirs = base;
    const plan = buildMergePlan(base, ours, theirs);
    expect(plan.conflictCount).toBe(0);
    expect(composeMerged(plan.blocks)).toContain('local edit');
  });

  it('flags both-changed sections as conflicts', () => {
    const base = '# A\n\nold\n';
    const ours = '# A\n\nlocal\n';
    const theirs = '# A\n\nremote\n';
    const plan = buildMergePlan(base, ours, theirs);
    expect(plan.conflictCount).toBe(1);
    expect(plan.blocks[0].status).toBe('conflict');

    const resolved = applyChoice(plan.blocks[0], 'theirs');
    expect(resolved.status).toBe('auto');
    expect(composeMerged([resolved])).toContain('remote');
    expect(allConflictsResolved([resolved])).toBe(true);
  });

  it('keeps local-only new sections', () => {
    const base = '# A\n\nx\n';
    const ours = '# A\n\nx\n\n# New\n\nlocal only\n';
    const theirs = base;
    const plan = buildMergePlan(base, ours, theirs);
    expect(plan.conflictCount).toBe(0);
    expect(composeMerged(plan.blocks)).toContain('local only');
  });

  it('appends remote-only new sections', () => {
    const base = '# A\n\nx\n';
    const ours = base;
    const theirs = '# A\n\nx\n\n# Remote\n\nfrom remote\n';
    const plan = buildMergePlan(base, ours, theirs);
    expect(plan.conflictCount).toBe(0);
    expect(composeMerged(plan.blocks)).toContain('from remote');
  });

  it('falls back to whole-file conflict without headings', () => {
    const plan = buildMergePlan('a\n', 'b\n', 'c\n');
    expect(plan.conflictCount).toBe(1);
    expect(plan.blocks[0].label).toBe('整文件');
  });

  it('both choice concatenates sides', () => {
    const block = buildMergePlan('# A\n\nold\n', '# A\n\nL\n', '# A\n\nR\n').blocks[0];
    const both = applyChoice(block, 'both');
    expect(both.content).toContain('L');
    expect(both.content).toContain('R');
  });
});
