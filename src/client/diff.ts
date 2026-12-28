export interface DiffLine {
  type: 'same' | 'add' | 'del'
  text: string
}

/** Line-level LCS diff for the prompt-sync confirmation preview. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = String(before ?? '').split('\n')
  const b = String(after ?? '').split('\n')
  if (before === after) return a.map((text) => ({ type: 'same' as const, text }))
  const n = a.length
  const m = b.length
  // Cap the table for very long prompts; fall back to whole-block replacement.
  if (n * m > 2_000_000) {
    return [
      ...a.map((text) => ({ type: 'del' as const, text })),
      ...b.map((text) => ({ type: 'add' as const, text })),
    ]
  }
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ type: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) {
    out.push({ type: 'del', text: a[i] })
    i += 1
  }
  while (j < m) {
    out.push({ type: 'add', text: b[j] })
    j += 1
  }
  // Collapse long unchanged runs around changes to keep the modal compact.
  const changed = out.some((line) => line.type !== 'same')
  if (!changed) return out
  const kept: DiffLine[] = []
  let sameRun: DiffLine[] = []
  const flushRun = (isEdge: boolean) => {
    if (sameRun.length <= 6) {
      kept.push(...sameRun)
    } else if (isEdge) {
      kept.push(...sameRun.slice(0, 3), { type: 'same', text: `…（省略 ${sameRun.length - 6} 行未改动）…` }, ...sameRun.slice(-3))
    } else {
      kept.push(sameRun[0], { type: 'same', text: `…（省略 ${sameRun.length - 2} 行未改动）…` }, sameRun[sameRun.length - 1])
    }
    sameRun = []
  }
  for (let index = 0; index < out.length; index += 1) {
    const line = out[index]
    if (line.type === 'same') {
      sameRun.push(line)
    } else {
      flushRun(index - sameRun.length === 0)
      kept.push(line)
    }
  }
  flushRun(true)
  return kept
}

export function refKey(ref: { provider?: string; model?: string } | null | undefined): string {
  if (!ref) return ''
  return `${ref.provider}/${ref.model}`
}

export function sameModel(a: any, b: any): boolean {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model)
}
