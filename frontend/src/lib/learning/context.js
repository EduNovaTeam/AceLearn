import { currentExplanationHistory } from './explanations.js'

export function textCost(text) { return Math.ceil(new TextEncoder().encode(text).length / 2) }

export function historyRounds(messages, pageNumber, documentId) {
  const rounds = []
  const sorted = currentExplanationHistory(messages)
    .filter(message => message.documentId === documentId && message.pageNumber <= pageNumber)
    .sort((a, b) => a.sequence - b.sequence)
  for (const message of sorted) {
    // Imported lectures may contain only an assistant record. Keep those as context, too.
    if (message.role === 'assistant' && message.kind === 'explain'
      && !sorted.some(item => item.role === 'user' && item.requestId === message.requestId)) {
      if (!['pending', 'streaming'].includes(message.status)) rounds.push([message])
      continue
    }
    if (message.role !== 'user') continue
    const answer = sorted.find(candidate => candidate.requestId === message.requestId && candidate.role === 'assistant')
    if (answer && !['pending', 'streaming'].includes(answer.status)) rounds.push([message, answer])
  }
  const priority = (round) => (round[0].pageNumber !== pageNumber ? 0
    : round.some(message => message.role === 'assistant' && message.kind === 'explain' && message.status === 'completed') ? 3 : 2)
  return rounds.sort((a, b) => priority(b) - priority(a) || b[0].sequence - a[0].sequence)
}

export function candidateHistory(messages, pageNumber, documentId) {
  const selected = []
  let remaining = 24000
  for (const round of historyRounds(messages, pageNumber, documentId)) {
    const cost = round.reduce((sum, item) => sum + textCost(item.content) + 96, 0)
    if (selected.length >= 120 || cost > remaining || round.some(item => item.content.length > 50000)) continue
    remaining -= cost
    selected.push(...round)
  }
  return selected.sort((a, b) => a.sequence - b.sequence)
}
