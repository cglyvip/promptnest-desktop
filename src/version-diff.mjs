// Line-based diff used for comparing a prompt with one of its history
// versions. It only computes a view-model; the stored documents are never
// modified by comparison.
export function lineDiff(before, after) {
  const left = before === '' ? [] : before.split('\n')
  const right = after === '' ? [] : after.split('\n')
  // Longest common subsequence by dynamic programming over lines. Prompt
  // versions are bounded to 30000 characters, so the table stays small.
  const rows = left.length, cols = right.length
  const table = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1))
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const lines = []
  let i = 0, j = 0
  while (i < rows && j < cols) {
    if (left[i] === right[j]) { lines.push({ type: 'same', text: left[i] }); i++; j++ }
    else if (table[i + 1][j] >= table[i][j + 1]) { lines.push({ type: 'removed', text: left[i] }); i++ }
    else { lines.push({ type: 'added', text: right[j] }); j++ }
  }
  while (i < rows) lines.push({ type: 'removed', text: left[i++] })
  while (j < cols) lines.push({ type: 'added', text: right[j++] })
  const added = lines.filter(line => line.type === 'added').length
  const removed = lines.filter(line => line.type === 'removed').length
  return { lines, added, removed, changed: added > 0 || removed > 0 }
}

// Render a stored version as one comparable text body. Chat prompts compare
// role and content so a role change is visible even when text is identical.
export function versionText(content) {
  if (content.format === 'chat') return content.messages.map(message => '[' + message.role + ']\n' + message.content).join('\n\n')
  return content.content ?? ''
}

