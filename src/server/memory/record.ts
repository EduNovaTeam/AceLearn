/** 记录一轮用户提问（写路径入口）：学习事件，开启时异步入队 Phase-1。 */
import type { Db } from '@/server/db';
import { LOCAL_ROOT_NAMESPACE, LOCAL_USER_ID, profileSessionId } from './namespaces';
import { enqueuePhase1Job } from './jobs';
import { insertLearningEvent } from './repository';

const CONFUSION_CUES = ['不懂', '不会', '分不清', '搞不清', '困惑', '混淆', '卡住'];
const UNDERSTOOD_CUES = ['懂了', '明白了', '理解了', '会了'];
const HINT_CUES = ['提示', '给点提示', 'hint'];
const SOLUTION_CUES = ['解析', '看答案', 'solution'];

function inferChatEventType(message: string): string {
  if (CONFUSION_CUES.some(token => message.includes(token))) return 'self_report_confusion';
  if (UNDERSTOOD_CUES.some(token => message.includes(token))) return 'self_report_understood';
  if (HINT_CUES.some(token => message.includes(token))) return 'hint_requested';
  if (SOLUTION_CUES.some(token => message.includes(token))) return 'solution_viewed';
  return 'user_question';
}

function inferChatErrorType(message: string, eventType: string): string | null {
  if (eventType !== 'self_report_confusion') return null;
  if (['分不清', '混淆', '先验', '后验', 'P(A|B)', 'P(B|A)'].some(token => message.includes(token))) return 'concept_confusion';
  if (['公式', '套错', '用错'].some(token => message.includes(token))) return 'formula_misuse';
  if (['算错', '计算'].some(token => message.includes(token))) return 'calculation_error';
  return 'logic_gap';
}

export interface RecordUserTurnInput {
  chatSessionId: string;
  messageId: number;
  text: string;
  memoryEnabled: boolean;
}

export interface RecordUserTurnResult {
  enqueued: boolean;
  reason?: string;
  eventId?: string;
  job?: { status: string; input_generation: number; input_watermark: string | null };
}

export function recordUserTurn(db: Db, input: RecordUserTurnInput): RecordUserTurnResult {
  const text = String(input.text ?? '').trim();
  if (!text) return { enqueued: false, reason: 'empty_text' };
  const sessionNamespace = profileSessionId(LOCAL_USER_ID, input.chatSessionId);
  const eventType = inferChatEventType(text);
  const event = insertLearningEvent(db, {
    userId: sessionNamespace,
    sessionId: String(input.chatSessionId),
    eventType,
    errorType: inferChatErrorType(text, eventType),
    content: { message: text },
    sourceMessageId: `chat_message:${Math.trunc(input.messageId)}`,
  });
  if (!input.memoryEnabled) return { enqueued: false, reason: 'memory_disabled', eventId: event.id };
  const job = enqueuePhase1Job(db, LOCAL_ROOT_NAMESPACE, String(input.chatSessionId), event.created_at);
  return {
    enqueued: true,
    eventId: event.id,
    job: { status: job.status, input_generation: job.input_generation, input_watermark: job.input_watermark },
  };
}
