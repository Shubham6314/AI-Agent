/**
 * Lightweight unified-diff helpers for FileChange payloads (Milestone 6.2.5).
 * No external diff dependency.
 */

/** Split content into lines while preserving whether the text ended with a newline. */
export function splitLines(content: string): string[] {
  if (content === '') return [];
  const endsWithNewline = content.endsWith('\n');
  const parts = content.split('\n');
  if (endsWithNewline) {
    parts.pop();
  }
  return parts;
}

/**
 * Build a minimal unified diff suitable for UI display.
 * CREATE: before = null → only added lines.
 * MODIFY: before/after line comparison via LCS.
 */
export function buildUnifiedDiff(
  filePath: string,
  before: string | null,
  after: string,
): string {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const oldLabel = before === null ? '/dev/null' : `a/${normalizedPath}`;
  const newLabel = `b/${normalizedPath}`;
  const oldLines = before === null ? [] : splitLines(before);
  const newLines = splitLines(after);

  const edits = computeLineEdits(oldLines, newLines);
  const hunkLines: string[] = [];
  let oldStart = 1;
  let newStart = 1;
  let oldCount = 0;
  let newCount = 0;

  for (const edit of edits) {
    if (edit.type === 'equal') {
      hunkLines.push(` ${edit.line}`);
      oldCount += 1;
      newCount += 1;
    } else if (edit.type === 'remove') {
      hunkLines.push(`-${edit.line}`);
      oldCount += 1;
    } else {
      hunkLines.push(`+${edit.line}`);
      newCount += 1;
    }
  }

  if (oldLines.length === 0) {
    oldStart = 0;
    oldCount = 0;
  }
  if (newLines.length === 0) {
    newStart = 0;
    newCount = 0;
  }

  const hunkHeader = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
  return [`--- ${oldLabel}`, `+++ ${newLabel}`, hunkHeader, ...hunkLines].join('\n') + '\n';
}

type LineEdit =
  | { type: 'equal'; line: string }
  | { type: 'remove'; line: string }
  | { type: 'add'; line: string };

function computeLineEdits(oldLines: string[], newLines: string[]): LineEdit[] {
  const n = oldLines.length;
  const m = newLines.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[i]![j] = (dp[i + 1]![j + 1] ?? 0) + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
      }
    }
  }

  const edits: LineEdit[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      edits.push({ type: 'equal', line: oldLines[i]! });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      edits.push({ type: 'remove', line: oldLines[i]! });
      i += 1;
    } else {
      edits.push({ type: 'add', line: newLines[j]! });
      j += 1;
    }
  }
  while (i < n) {
    edits.push({ type: 'remove', line: oldLines[i]! });
    i += 1;
  }
  while (j < m) {
    edits.push({ type: 'add', line: newLines[j]! });
    j += 1;
  }
  return edits;
}
