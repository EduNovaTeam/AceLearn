// Rosé Pine Dawn — application default. Source: ./rose_pine_dawn配色方案.md
// Soft pink-grey paper light theme. Pine (#286983) for primary actions,
// Foam (#56949f) as info/success, Iris (#907aa9) as the "special" accent.

export const metaRosePineDawn = {
  key: 'rose-pine-dawn',
  label: 'Rosé Pine Dawn',
  scheme: 'light',
  description: '柔和粉灰浅色 · 默认',
  swatch: ['#faf4ed', '#fffaf3', '#286983', '#907aa9', '#b4637a'],
}

export const coreRosePineDawn = {
  scheme: 'light',
  bg: '#faf4ed',
  surface: '#fffaf3',
  surface2: '#f2e9e1',
  text: '#575279',
  textMuted: '#797593',
  border: 'rgba(87, 82, 121, 0.18)',
  primary: '#286983',
  info: '#56949f',
  danger: '#b4637a',
  codeBg: '#232136',
  codeText: '#e0def4',
  // Rose Pine Dawn explicitly defines green (foam) and gold; pin them so
  // recommended buttons and warning callouts stay on-theme.
  success: '#56949f',
  warning: '#ea9d34',
  special: '#907aa9',
}
