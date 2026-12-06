/**
 * Removes text the model repeated from the end of the original before it
 * started writing something new.
 *
 * Continuation prompts ask the model not to restate the source, but models
 * still do it often enough that a deterministic guard is worth having: the user
 * should never see the same sentence twice after clicking "插入".
 *
 * The comparison is done on the last few lines of the original, because that is
 * what a model echoes. Matching is whitespace-insensitive and ignores Markdown
 * markers, so `## 标题` and `标题` are treated as the same line.
 */
export function stripRepeatedPrefix(generated: string, original: string): string {
  const originalLines = significantLines(original);
  if (originalLines.length === 0) return generated;

  const generatedLines = generated.split('\n');
  // Only the leading run of generated lines can be an echo.
  let consumed = 0;
  let cursor = 0;

  // Walk the original from its end backwards, matching against the start of the
  // generated output. A single matching line is not enough evidence (short
  // lines like "。" or "1." collide by accident), so require at least two, or
  // one long line.
  const tail = originalLines.slice(-6);
  for (let i = 0; i < tail.length; i += 1) {
    const expected = tail[tail.length - 1 - i];
    // Skip blank generated lines while looking for the match.
    while (cursor < generatedLines.length && !normalize(generatedLines[cursor])) {
      cursor += 1;
    }
    if (cursor >= generatedLines.length) break;
    if (normalize(generatedLines[cursor]) !== expected) break;
    consumed = cursor + 1;
    cursor += 1;
  }

  if (consumed === 0) return generated;

  const matchedLines = generatedLines.slice(0, consumed).filter((l) => normalize(l));
  const longest = Math.max(...matchedLines.map((l) => normalize(l).length), 0);
  const enoughEvidence = matchedLines.length >= 2 || longest >= 12;
  if (!enoughEvidence) return generated;

  return generatedLines.slice(consumed).join('\n').replace(/^\n+/, '');
}

/** Lines that carry meaning: non-empty, with Markdown markers stripped. */
function significantLines(text: string): string[] {
  return text
    .split('\n')
    .map(normalize)
    .filter((line) => line.length > 0);
}

/** Lowercases and drops Markdown syntax so formatting differences do not
 *  defeat the comparison. */
function normalize(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}
