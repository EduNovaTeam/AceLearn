/** Keep original records; only select the formal answer and its latest unfinished attempt. */
export function pageExplanation(messages, documentId, pageNumber) {
  const answers = messages
    .filter(message => message.documentId === documentId && message.pageNumber === pageNumber
      && message.kind === 'explain' && message.role === 'assistant')
    .sort((a, b) => b.sequence - a.sequence)
  const formal = answers.find(message => message.status === 'completed')
  const draft = answers.find(message => message.status !== 'completed' && (!formal || message.sequence > formal.sequence))
  return { formal, draft }
}

/** Filtering is shared by client and server so a caller cannot reintroduce replaced lectures. */
export function currentExplanationHistory(messages) {
  const pages = new Map()
  for (const message of messages) {
    if (message.kind !== 'explain') continue
    const key = `${message.documentId}:${message.pageNumber}`
    if (!pages.has(key)) pages.set(key, pageExplanation(messages, message.documentId, message.pageNumber))
  }
  const selected = new Set()
  for (const { formal, draft } of pages.values()) {
    if (formal) selected.add(`${formal.documentId}:${formal.requestId}`)
    if (draft && !['pending', 'streaming'].includes(draft.status)) selected.add(`${draft.documentId}:${draft.requestId}`)
  }
  return messages.filter(message => message.kind !== 'explain' || selected.has(`${message.documentId}:${message.requestId}`))
}
