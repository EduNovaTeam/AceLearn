import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { englishServerText, EXACT, PATTERNS } from '../frontend/src/api/ServerTextCatalog.js';
import { DEFAULT_MODEL, parseSettingsPatch, SettingsInputError } from '../src/lib/settings';

const root = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** 直接作为响应文案返回的中文字面量：fail()/text() 与自定义错误。 */
function serverMessages(): string[] {
  const call = /\b(?:fail|text)\(\s*'([^']*[\u4e00-\u9fff][^']*)'/g;
  const thrown = /new \w*Error\(\s*'([^']*[\u4e00-\u9fff][^']*)'/g;
  const found = new Set<string>();
  for (const file of sources(join(root, 'src/server'))) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(call)) found.add(match[1]);
    for (const match of source.matchAll(thrown)) found.add(match[1]);
  }
  return [...found];
}

function validationMessage(patch: unknown): string {
  try {
    parseSettingsPatch(patch);
  } catch (error) {
    if (error instanceof SettingsInputError) return englishServerText(error.message);
    throw error;
  }
  throw new Error('Expected the settings patch to be rejected.');
}

describe('English server-message catalog', () => {
  it('translates every Chinese message the server returns to the browser', () => {
    const messages = serverMessages();
    expect(messages.length).toBeGreaterThan(20);
    expect(messages.filter(message => englishServerText(message) === message)).toEqual([]);
  });

  it('covers the dynamic messages routed through errors and settings', () => {
    for (const message of [
      '尚未配置模型，请在「设置 → 模型」中填写接口地址、API Key 和模型。',
      '请求无效：字段不正确。',
      '服务端 MODEL_MAX_IMAGES 配置无效。',
      '设置无效：models.0.baseUrl：接口地址必须是以 http:// 或 https:// 开头的地址。',
      '上下文压缩模型调用失败：timeout',
      '模型标识不能重复。',
      '功能模型必须引用已有的模型。',
      '上下文窗口必须在 8192 到 2000000 之间。',
    ]) {
      expect(englishServerText(message)).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it('translates the full validation errors produced by the settings schema', () => {
    expect(validationMessage({ models: [DEFAULT_MODEL, { ...DEFAULT_MODEL, id: 'extra', name: 'x'.repeat(41) }] }))
      .toBe('Invalid settings: models.1.name: Model names cannot exceed 40 characters.');
    expect(validationMessage({ models: [{ ...DEFAULT_MODEL, baseUrl: 'ftp://example.com' }] }))
      .toBe('Invalid settings: models.0.baseUrl: The API base URL must start with http:// or https://.');
    for (const patch of [
      { hoverHints: 1 }, { reading: { showExplanation: 1 } }, { reading: { showChat: 1 } },
      { reading: { markdownHeadingDepth: 7 } }, { reading: { restoreLastSession: 0 } },
      { reading: { themedDocuments: 0 } }, { search: { enabled: 1 } },
      { search: { order: ['unknown'] } }, { search: { maxResults: 0 } },
    ]) {
      const message = validationMessage(patch);
      expect(message).toMatch(/^Invalid settings: [\w.]+: .+/);
      expect(message).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it('has no obsolete entries', () => {
    const text = [join(root, 'src/server'), join(root, 'src/lib')]
      .flatMap(sources)
      .map(file => readFileSync(file, 'utf8'))
      .join('\n');
    expect(Object.keys(EXACT).filter(key => !text.includes(key))).toEqual([]);
  });

  it('carries no product persona or branding', () => {
    expect(JSON.stringify({ EXACT, PATTERNS })).not.toMatch(/NovaOrbit|育星|EduNova|ENH|pptread|DeckRush|AceLearn/i);
  });
});
