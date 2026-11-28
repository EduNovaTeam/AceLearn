import { expect, it } from 'vitest'
import { currentExplanationHistory, pageExplanation } from '@/lib/learning/explanations.js'
import { candidateHistory, historyRounds } from '@/lib/learning/context.js'

function answer(id, sequence, status = 'completed', pageNumber = 1) {
  return {
    id, sequence, requestId: id, role: 'assistant', documentId: 'doc', pageNumber, kind: 'explain', status, content: id,
  }
}
const older = answer('old lecture', 1), newer = answer('current lecture', 3), partial = answer('unfinished attempt', 5, 'stopped')

it('selects the latest successful lecture and only a newer unfinished draft without changing raw records', () => {
  const messages = [partial, answer('other page', 7, 'completed', 2), older, newer]
  expect(pageExplanation(messages, 'doc', 1)).toEqual({ formal: newer, draft: partial })
  expect(pageExplanation(messages, 'doc', 2).formal?.content).toBe('other page')
  expect(pageExplanation(messages, 'foreign', 1)).toEqual({ formal: undefined, draft: undefined })
  expect(messages).toHaveLength(4)
  expect(messages[0]).toBe(partial)
  const final = answer('replacement', 9)
  expect(pageExplanation([...messages, final], 'doc', 1)).toEqual({ formal: final, draft: undefined })
})

it('restores the latest partial-only legacy lecture and separates documents even when request IDs coincide', () => {
  const failed = answer('failed', 6, 'error'), foreign = { ...newer, documentId: 'another' }
  expect(pageExplanation([partial, failed], 'doc', 1)).toEqual({ formal: undefined, draft: failed })
  expect(currentExplanationHistory([older, newer, foreign, partial])).toEqual([newer, foreign, partial])
})

// The model-context half of this check runs against the server prompt builder in tests/server.
it('keeps questions intact and filters replaced lectures at the client history boundary', () => {
  const question = { ...answer('question answer', 8), kind: 'question' }
  const user = {
    ...question, id: 'question', role: 'user', sequence: 7, content: '这里是什么意思？',
  }
  const messages = [older, newer, partial, user, question]
  const rounds = historyRounds(messages, 1, 'doc')
  expect(rounds).toEqual(expect.arrayContaining([[newer], [partial], [user, question]]))
  expect(rounds.flat()).not.toContain(older)
})

it('reserves the current formal lecture before spending the context budget on later long question rounds', () => {
  const lecture = { ...newer, content: '讲解'.repeat(4000) }
  const user = { ...answer('long question', 10), role: 'user', kind: 'question' }
  const questionAnswer = {
    ...user, id: 'long answer', role: 'assistant', sequence: 11, content: '回答'.repeat(6000),
  }
  const selected = candidateHistory([lecture, user, questionAnswer], 1, 'doc')
  expect(selected).toContain(lecture)
  expect(selected).not.toContain(questionAnswer)
})
