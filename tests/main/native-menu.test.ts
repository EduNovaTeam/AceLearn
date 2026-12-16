import { describe, expect, it, vi } from 'vitest';
import { nativeLanguage, nativeMenu, nativeMessages } from '@/main/native-menu';

const actions = { open: vi.fn(), install: vi.fn(), remove: vi.fn() };

describe('native menus', () => {
  it('switches the file menu with the saved language, including the resolved auto locale', () => {
    const labels = (preference: 'auto' | 'zh-CN' | 'en', locale: string) => {
      const [file] = nativeMenu(nativeLanguage(preference, locale), 'linux', actions);
      if (!Array.isArray(file.submenu)) throw new Error('No File submenu');
      return [file.label, ...file.submenu.filter(item => item.type !== 'separator').map(item => item.label)];
    };
    const chinese = ['文件', '打开…', '安装桌面集成', '移除桌面集成'];
    const english = ['File', 'Open…', 'Install Desktop Integration', 'Remove Desktop Integration'];
    expect(labels('zh-CN', 'en-US')).toEqual(chinese);
    expect(labels('en', 'zh-CN')).toEqual(english);
    expect(labels('auto', 'en-GB')).toEqual(english);
    expect(labels('auto', 'zh-TW')).toEqual(chinese);
  });

  it.each(['win32', 'darwin'] as const)('does not offer Linux desktop actions or intercept customized Open keys on %s', platform => {
    const file = nativeMenu('en', platform, actions).find(item => item.label === 'File');
    if (!Array.isArray(file?.submenu)) throw new Error('No File submenu');
    expect(file.submenu.map(item => item.label)).toEqual(['Open…']);
    expect(file.submenu[0].accelerator).toBeUndefined();
  });

  it('keeps literal replacement characters in the desktop path shown to users', () => {
    const path = '/home/$&/课程/$$.desktop';
    for (const language of ['zh', 'en'] as const) expect(nativeMessages(language)('installed', path)).toContain(path);
  });
});
