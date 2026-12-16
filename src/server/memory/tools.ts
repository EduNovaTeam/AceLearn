/** 提问工具循环里的记忆/画像工具：memory_save/recall/update/forget、profile_remember/recall/forget。 */
import { tool } from 'ai';
import { z } from 'zod';
import type { Db } from '@/server/db';
import { AGENT_WRITABLE_PROFILE_FACT_TYPES } from './catalog';
import { LOCAL_ROOT_NAMESPACE } from './namespaces';
import {
  hardDeleteMemoryChunk, rememberProfileFact, saveMemoryChunk, searchMemoryChunks,
  searchProfileFacts, softDeleteProfileFact, updateMemoryChunk,
} from './repository';

const MEMORY_MIN_CHARS = 4;
const MEMORY_MAX_CHARS = 600;

function skipMessage(reason: string): string {
  if (reason === 'memory_disabled') return '用户已关闭学习记忆，本次未保存';
  if (reason === 'profile_slot_disabled') return '用户已停用该画像条目，本次未保存';
  if (reason === 'empty_summary' || reason === 'empty_content') return '内容为空，未保存';
  if (reason === 'fact_type_not_agent_writable') return '该类型不属于「用户是什么样的人」，请改用记忆片段记录';
  return `未保存（${reason}）`;
}

function collapse(text: unknown): string {
  return String(text ?? '').split(/\s+/).filter(Boolean).join(' ');
}

function isMissingResource(error: unknown): boolean {
  return error instanceof Error && /not found/i.test(error.message);
}

export interface MemoryToolOptions {
  db: Db;
  callId?: string;
  chatSessionId?: string;
  personalization?: boolean;
}

export function createMemoryTools(options: MemoryToolOptions) {
  const { db } = options;
  const root = LOCAL_ROOT_NAMESPACE;
  const callId = options.callId;
  const chunkIdSource = options.personalization === false
    ? '仅使用用户明确提供或本轮 memory_save 返回的片段 ID，不得猜测'
    : '先用 memory_recall 获取确切的片段 ID，不得猜测';
  const factIdSource = options.personalization === false
    ? '仅使用用户明确提供或本轮 profile_remember 返回的画像 ID，不得猜测'
    : '先用 profile_recall 获取确切的画像 ID，不得猜测';

  return {
    memory_save: tool({
      description: '把「用户在做什么」写进用户的记忆片段（跨会话可见、会自然过期）。适用：当前课程/章节主题、正在进行的任务与进度、下一步计划、用户本轮明确要求记住的待办或安排。不要写身份背景、稳定偏好、长期目标（用 profile_remember），也不要写模型推断、一次性寒暄或隐私敏感信息。一条记忆写一件独立可复述的事。',
      inputSchema: z.object({
        summary: z.string().min(MEMORY_MIN_CHARS).max(MEMORY_MAX_CHARS).describe('一条独立可读的陈述句（4 至 600 字）'),
        tags: z.array(z.string()).max(6).optional().describe('可选，最多 6 个短标签'),
      }),
      execute: (args) => {
        const summary = collapse(args.summary);
        const saved = saveMemoryChunk(db, root, {
          summary, chunkType: 'harness_memory', tags: args.tags ?? [],
          rawRef: { source: 'chat_tool', chat_session_id: options.chatSessionId, call_id: callId },
          sourceEventIds: callId ? [`tool_call:${callId}`] : [],
        });
        if ('skipped' in saved) return { saved: false, reason: saved.reason, message: skipMessage(saved.reason) };
        return { saved: true, outcome: saved.outcome, chunk_id: saved.id, summary: saved.summary, message: '已写入用户记忆片段' };
      },
    }),
    memory_recall: tool({
      description: '按当前话题检索用户的记忆片段（只读）。当回答需要接上用户正在做的事，或用户问「你记得我在做什么」时调用；查询用当前话题的关键词，不要粘贴整段对话。返回空列表表示没有相关记忆，不要编造。',
      inputSchema: z.object({
        query: z.string().describe('检索用的关键词或短句，建议 2 至 60 字'),
        limit: z.number().int().min(1).max(20).optional().describe('最多返回条数，默认 5'),
      }),
      execute: (args) => {
        const items = searchMemoryChunks(db, root, args.query, args.limit ?? 5);
        return {
          count: items.length,
          items: items.map(item => ({ id: item.id, summary: item.summary, chunk_type: item.chunk_type, tags: item.tags, updated_at: item.updated_at })),
        };
      },
    }),
    memory_update: tool({
      description: `改写一条记忆片段（任务推进、状态变化时用）。${chunkIdSource}。传入新的 summary / tags；未传的字段保持不变。`,
      inputSchema: z.object({
        chunk_id: z.string().describe(chunkIdSource),
        summary: z.string().min(MEMORY_MIN_CHARS).max(MEMORY_MAX_CHARS).optional(),
        tags: z.array(z.string()).max(6).optional(),
      }),
      execute: (args) => {
        const updated = updateMemoryChunk(db, root, args.chunk_id, {
          summary: args.summary ?? null, tags: args.tags ?? null,
        });
        if ('skipped' in updated) return { updated: false, chunk_id: args.chunk_id, reason: updated.reason };
        return { updated: true, chunk_id: updated.id, summary: updated.summary };
      },
    }),
    memory_forget: tool({
      description: `删除一条已经过期或记错的记忆片段。${chunkIdSource}。只删确实不该保留的那一条，不要批量清理。删除不可撤销。`,
      inputSchema: z.object({ chunk_id: z.string().describe(chunkIdSource) }),
      execute: (args) => {
        try {
          hardDeleteMemoryChunk(db, root, args.chunk_id);
          return { forgotten: true, chunk_id: args.chunk_id };
        } catch (error) {
          if (isMissingResource(error)) return { forgotten: false, chunk_id: args.chunk_id, reason: String((error as Error).message).slice(0, 120) };
          throw error;
        }
      },
    }),
    profile_remember: tool({
      description: '把「用户是一个什么样的人」写进用户画像（长期有效、跨会话）。适用：身份与背景、已有水平、稳定偏好（语言/讲解方式/举例与练习偏好/呈现模态/难度与节奏）、长期学习目标与期限、交互偏好。不要写当前课程/任务/进度/待办（用 memory_save），也不要写模型推断或隐私敏感信息。重述同一件事时后端会自动合并。',
      inputSchema: z.object({
        fact_type: z.enum(Object.keys(AGENT_WRITABLE_PROFILE_FACT_TYPES) as [string, ...string[]]).describe('画像类型（prior_knowledge / learning_goal / target_exam / target_deadline / success_metric / 偏好类等）'),
        content: z.string().min(MEMORY_MIN_CHARS).max(MEMORY_MAX_CHARS).describe('一条独立可读的陈述句（4 至 600 字）'),
        confidence: z.number().min(0).max(1).optional().describe('可选，0~1；用户明确陈述用 0.9，推断用 0.7'),
      }),
      execute: (args) => {
        const content = collapse(args.content);
        const saved = rememberProfileFact(db, root, {
          factType: args.fact_type, content, confidence: args.confidence,
          sourceEventIds: callId ? [`tool_call:${callId}`] : [],
        });
        if ('skipped' in saved) return { saved: false, reason: saved.reason, message: skipMessage(saved.reason) };
        return { saved: true, fact_id: saved.id, fact_type: saved.fact_type, content: saved.content, message: '已写入用户画像' };
      },
    }),
    profile_recall: tool({
      description: '按查询检索用户的画像条目（只读）。当回答要沿用用户是谁（水平、偏好、长期目标），或用户问「你记得我什么」时调用；查询用关键词，不要粘贴整段对话。',
      inputSchema: z.object({
        query: z.string().describe('检索关键词或短句，建议 2 至 60 字'),
        limit: z.number().int().min(1).max(20).optional().describe('最多返回条数，默认 5'),
      }),
      execute: (args) => {
        const items = searchProfileFacts(db, root, args.query, args.limit ?? 5);
        return { count: items.length, items };
      },
    }),
    profile_forget: tool({
      description: `删除一条已经不准或用户要求忘掉的画像条目（软删除，保留审计）。${factIdSource}。只删用户明确否定/纠正的那一条，不要批量清理。`,
      inputSchema: z.object({ fact_id: z.string().describe(factIdSource) }),
      execute: (args) => {
        try {
          softDeleteProfileFact(db, root, args.fact_id);
          return { forgotten: true, fact_id: args.fact_id };
        } catch (error) {
          if (isMissingResource(error)) return { forgotten: false, fact_id: args.fact_id, reason: String((error as Error).message).slice(0, 120) };
          throw error;
        }
      },
    }),
  };
}
