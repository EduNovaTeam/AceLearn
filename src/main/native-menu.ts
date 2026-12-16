/** Labels owned by AceLearn. Electron supplies the platform's standard role menus. */
import type { MenuItemConstructorOptions } from 'electron';
import type { AppLanguage } from '@/lib/settings';

const zh = {
  file: '文件',
  openMenu: '打开…',
  install: '安装桌面集成',
  remove: '移除桌面集成',
  settings: '设置',
  search: '搜索会话',
  openTitle: '打开课件',
  open: '打开',
  courseware: '课件',
  ok: '确定',
  packagedOnly: '桌面集成只在打包版本可用。请从 AppImage 或安装包运行后再试。',
  installed: '桌面集成已安装：{detail}\n文件管理器的「打开方式」会出现 AceLearn；默认程序未被修改。',
  installFailed: '无法安装桌面集成：{detail}',
  removed: '已移除 AceLearn 的桌面集成；默认程序没有改动。',
  notInstalled: '没有找到 AceLearn 安装的桌面集成，未改动任何文件。',
  removeFailed: '无法移除桌面集成：{detail}',
  startupFailed: '启动失败：\n{detail}',
};
const en: Record<keyof typeof zh, string> = {
  file: 'File',
  openMenu: 'Open…',
  install: 'Install Desktop Integration',
  remove: 'Remove Desktop Integration',
  settings: 'Settings',
  search: 'Search sessions',
  openTitle: 'Open courseware',
  open: 'Open',
  courseware: 'Courseware',
  ok: 'OK',
  packagedOnly: 'Desktop integration is available in packaged builds. Run the AppImage or installer and try again.',
  installed: 'Desktop integration installed: {detail}\nAceLearn now appears in the file manager\'s "Open with"; your default apps were not changed.',
  installFailed: 'Could not install desktop integration: {detail}',
  removed: 'AceLearn desktop integration removed; your default apps were not changed.',
  notInstalled: 'No AceLearn desktop integration was installed; nothing was changed.',
  removeFailed: 'Could not remove desktop integration: {detail}',
  startupFailed: 'Failed to start:\n{detail}',
};
const catalogs = { zh, en };
export type NativeLanguage = keyof typeof catalogs;
export type NativeMessage = keyof typeof zh;

/** The reader knows the effective browser locale for auto; before it loads, use Electron's locale. */
export function nativeLanguage(preference: AppLanguage, locale: string): NativeLanguage {
  if (preference !== 'auto') return preference === 'en' ? 'en' : 'zh';
  return /^en(?:-|$)/i.test(locale) ? 'en' : 'zh';
}

export function nativeMessages(language: NativeLanguage) {
  const catalog = catalogs[language];
  return function t(key: NativeMessage, detail?: string): string {
    return detail === undefined ? catalog[key] : catalog[key].replace('{detail}', () => detail);
  };
}

export function nativeMenu(language: NativeLanguage, platform: NodeJS.Platform, actions: {
  open(): void;
  install(): void;
  remove(): void;
}): MenuItemConstructorOptions[] {
  const t = nativeMessages(language);
  return [
    ...(platform === 'darwin' ? [{ role: 'appMenu' } as const] : []),
    {
      label: t('file'),
      submenu: [
        { label: t('openMenu'), click: actions.open },
        ...(platform === 'linux' ? [
          { type: 'separator' as const },
          { label: t('install'), click: actions.install },
          { label: t('remove'), click: actions.remove },
        ] : []),
      ],
    },
    { role: 'editMenu' },
    // Electron's default zoom accelerators resize the whole interface. The reader handles zoom on its preview only.
    { role: 'viewMenu', submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ];
}
