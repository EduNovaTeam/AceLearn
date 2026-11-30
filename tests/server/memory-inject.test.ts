// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderMemorySection } from '@/server/memory/inject';
import { profileSessionId, profileUserId } from '@/server/memory/namespaces';
import { saveMemoryChunk, upsertProfileFact } from '@/server/memory/repository';
import { createTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeEach(() => { server = createTestServer(); });
afterEach(() => server.cleanup());

const ROOT = profileUserId(1);

describe('renderMemorySection', () => {
  it('returns an empty string when nothing is stored', () => {
    expect(renderMemorySection(server.db, { query: '抽样定理', personalizationEnabled: true })).toBe('');
  });

  it('injects nothing when personalization is disabled', () => {
    upsertProfileFact(server.db, { userId: ROOT, factType: 'language_preference', content: '使用中文讲解', confidence: 0.9 });
    expect(renderMemorySection(server.db, { query: '讲解', personalizationEnabled: false })).toBe('');
  });

  it('renders fact lines and relevant chunks inside the user-section template', () => {
    const created = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'language_preference', content: '使用中文讲解', confidence: 0.85,
    });
    saveMemoryChunk(server.db, ROOT, { summary: '第五章重点是抽样定理', tags: ['通信原理'] });
    const text = renderMemorySection(server.db, { query: '讲解抽样定理', personalizationEnabled: true });
    expect(text.startsWith('## 用户画像\n\n当前用户：nw-user-1\n当前问题：讲解抽样定理\n\n用户画像摘要：\n')).toBe(true);
    expect(text).toContain('- [global] 使用中文讲解 (confidence=0.85)');
    expect(text).toContain('最近相关历史片段：\n- 第五章重点是抽样定理');
    expect(text.trimEnd().endsWith('不要把没有证据的画像推断扩写成事实。）')).toBe(true);
    expect(text).not.toContain('### 会话内画像');

    const usage = server.db.get<{ usage_count: number; last_usage: string | null }>(
      'SELECT usage_count, last_usage FROM profile_facts WHERE id = ?', [created.id]);
    expect(usage?.usage_count).toBe(1);
    expect(usage?.last_usage).toBeTruthy();
  });

  it('renders unrelated facts as index fallback lines', () => {
    upsertProfileFact(server.db, { userId: ROOT, factType: 'language_preference', content: '使用中文讲解', confidence: 0.85 });
    const text = renderMemorySection(server.db, { query: '完全无关的问题', personalizationEnabled: true });
    expect(text).toContain('用户画像摘要：\n- [global/index] 使用中文讲解');
  });

  it('puts session profile before the global profile', () => {
    upsertProfileFact(server.db, { userId: profileSessionId(1, 's5'), factType: 'learning_goal', content: '本次只看第五章', confidence: 0.8 });
    upsertProfileFact(server.db, { userId: ROOT, factType: 'language_preference', content: '使用中文讲解', confidence: 0.9 });
    const text = renderMemorySection(server.db, { query: '第五章', chatSessionId: 's5', personalizationEnabled: true });
    expect(text).toContain('### 会话内画像');
    expect(text).toContain('### 通用画像');
    expect(text.indexOf('### 会话内画像')).toBeLessThan(text.indexOf('### 通用画像'));
  });

  it('keeps the summary row only in the root namespace', () => {
    upsertProfileFact(server.db, { userId: profileSessionId(1, 's5'), factType: 'learning_goal', content: '本次只看第五章', confidence: 0.8 });
    const text = renderMemorySection(server.db, { query: '第五章', chatSessionId: 's5', personalizationEnabled: true });
    expect(text).toContain('本次只看第五章');
    const rows = server.db.all<{ user_id: string }>('SELECT user_id FROM memory_summaries');
    expect(rows.map(row => row.user_id)).toEqual([ROOT]);
  });

  it('omits slots whose effective confidence is below 0.25', () => {
    const created = upsertProfileFact(server.db, {
      userId: ROOT, factType: 'response_style', content: '先给结论再推导', confidence: 0.3,
    });
    server.db.run('UPDATE profile_facts SET updated_at = ? WHERE id = ?', [
      new Date(Date.now() - 5 * 365 * 86_400_000).toISOString(), created.id,
    ]);
    expect(renderMemorySection(server.db, { query: '结论', personalizationEnabled: true })).toBe('');
  });

  it('falls back to the newest chunks when the query has no tokens', () => {
    saveMemoryChunk(server.db, ROOT, { summary: '第一条片段' });
    saveMemoryChunk(server.db, ROOT, { summary: '第二条片段' });
    const text = renderMemorySection(server.db, { query: '', personalizationEnabled: true });
    expect(text).toContain('- 第一条片段');
    expect(text).toContain('- 第二条片段');
    expect(text).toContain('当前问题：未提供');
  });
});
