export interface DiffLine {
  type: 'equal' | 'add' | 'remove';
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffStats {
  added: number;
  removed: number;
}

function splitLines(value: string | null | undefined): string[] {
  if (value === null || value === undefined) return [];
  return value.replace(/\r\n/g, '\n').split('\n');
}

/** Line-based LCS diff. Falls back to a block replace for very large files. */
export function diffLines(oldText: string | null | undefined, newText: string | null | undefined): DiffLine[] {
  const oldStr = oldText ?? '';
  const newStr = newText ?? '';
  if (oldText === null || oldText === undefined) {
    return splitLines(newStr).map((text, i) => ({ type: 'add', text, oldNo: null, newNo: i + 1 }));
  }
  if (newText === null || newText === undefined) {
    return splitLines(oldStr).map((text, i) => ({ type: 'remove', text, oldNo: i + 1, newNo: null }));
  }
  const a = splitLines(oldStr);
  const b = splitLines(newStr);
  const n = a.length;
  const m = b.length;
  if (n * m > 1_500_000) {
    const out: DiffLine[] = [];
    a.forEach((text, i) => out.push({ type: 'remove', text, oldNo: i + 1, newNo: null }));
    b.forEach((text, i) => out.push({ type: 'add', text, oldNo: null, newNo: i + 1 }));
    return out;
  }
  // Trim common prefix/suffix to keep the DP small for typical edits.
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start += 1;
  let endA = n;
  let endB = m;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const rows = midA.length;
  const cols = midB.length;
  const dp: Uint32Array[] = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i += 1) {
    out.push({ type: 'equal', text: a[i], oldNo: i + 1, newNo: i + 1 });
  }
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (midA[i] === midB[j]) {
      out.push({ type: 'equal', text: midA[i], oldNo: start + i + 1, newNo: start + j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'remove', text: midA[i], oldNo: start + i + 1, newNo: null });
      i += 1;
    } else {
      out.push({ type: 'add', text: midB[j], oldNo: null, newNo: start + j + 1 });
      j += 1;
    }
  }
  while (i < rows) {
    out.push({ type: 'remove', text: midA[i], oldNo: start + i + 1, newNo: null });
    i += 1;
  }
  while (j < cols) {
    out.push({ type: 'add', text: midB[j], oldNo: null, newNo: start + j + 1 });
    j += 1;
  }
  for (let k = 0; k < n - endA; k += 1) {
    out.push({ type: 'equal', text: a[endA + k], oldNo: endA + k + 1, newNo: endB + k + 1 });
  }
  return out;
}

export function diffStats(lines: DiffLine[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'remove') removed += 1;
  }
  return { added, removed };
}
