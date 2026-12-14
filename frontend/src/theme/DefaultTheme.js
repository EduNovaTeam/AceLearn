// Unified theme system.
//
// Each theme declares ~12 core role colors (bg / surface / surface-2 / text /
// muted / border / primary / info / danger / code-bg / code-text + scheme).
// `buildTokens(core)` derives the full token object (~110 tokens) covering
// callouts, canvas tags, glass overlays, terminal log levels, video status
// dots, etc. `buildNaiveOverrides(tokens)` translates the result into a
// Naive UI `themeOverrides` payload.
//
// `tokensRosePineDawn` is the application-wide default — see
// `themes/RosePineDawn.js` for the source values. `installThemeVars` writes
// the full token set to `document.documentElement` as `--nw-<name>` custom
// properties so scoped <style> blocks can `var(--nw-<name>)` everywhere.

import { mix, withAlpha, readableOn, lighten, darken } from './ColorUtils.js'
import { coreRosePineDawn, metaRosePineDawn } from './themes/RosePineDawn.js'

export function buildTokens(core) {
  const isDark = core.scheme === 'dark'
  const bg = core.bg
  const surface = core.surface
  const surface2 = core.surface2
  const text = core.text
  const textMuted = core.textMuted
  const border = core.border
  const primary = core.primary
  const info = core.info
  const danger = core.danger
  const codeBg = core.codeBg
  const codeText = core.codeText

  // Foreground that reads on a primary background. shadcn-style themes use
  // near-black/white as primary; readableOn() flips automatically.
  const primaryFg = core.primaryFg || readableOn(primary)
  const onSurfaceMix = isDark ? '#000000' : '#ffffff'
  const onSurfaceMixInv = isDark ? '#ffffff' : '#000000'

  // Greens / ambers: many reference themes don't define warning / success.
  // Recommended (the "继续创建课程" call-out button) stays a stable green
  // across themes so the affirmative semantics carry; warning maps to amber.
  const success = core.success || (isDark ? '#22c55e' : '#16a34a')
  const successHover = core.successHover || (isDark ? '#4ade80' : '#22c55e')
  const successBorder = core.successBorder || withAlpha(success, isDark ? 0.42 : 0.5)
  const warning = core.warning || (isDark ? '#f59e0b' : '#d97706')
  const special = core.special || (isDark ? mix(info, primary, 0.3) : mix(info, primary, 0.4))

  // Text tertiary: pull muted further toward bg so placeholders / disabled
  // labels read as background noise. Also produces softer borders.
  const textTertiary = mix(textMuted, bg, isDark ? 0.35 : 0.4)
  const borderStrong = mix(text, bg, isDark ? 0.7 : 0.65)
  // Many palettes use translucent borders. Mixing their RGB alone makes dividers opaque.
  const borderSoft = withAlpha(text, isDark ? 0.14 : 0.10)
  const bgInfoPanel = mix(surface2, bg, 0.55)
  const bgAlt = mix(surface, bg, 0.5)

  // Token helper: low-alpha tint of a color over the surface (used for
  // callout backgrounds, canvas tag backgrounds, calendar highlights).
  const tint = (c, t) => mix(surface, c, t)

  // Canvas tag accents — six visually distinct hues per theme. svg = primary,
  // flashcards = warning, notes = success, quiz = special (purple-ish),
  // mindmap = info, video = danger.
  const canvasTagSvgFg = primary
  const canvasTagFlashcardsFg = warning
  const canvasTagNotesFg = success
  const canvasTagQuizFg = special
  const canvasTagMindmapFg = info
  const canvasTagVideoFg = danger
  const tagBg = (c) => isDark ? withAlpha(c, 0.18) : tint(c, 0.14)

  // Glass / hover overlays. Dark themes need light overlays; light themes
  // dark. The strong variant is for emphasis (close-X, chip).
  const overlay = isDark ? '#ffffff' : '#0f172a'
  const glassHoverBg = withAlpha(overlay, isDark ? 0.08 : 0.06)
  const glassHoverBgStrong = withAlpha(overlay, isDark ? 0.12 : 0.10)
  const glassActiveBg = withAlpha(primary, 0.14)
  const glassActiveBgHover = withAlpha(primary, 0.22)

  return {
    // ── Core ────────────────────────────────────────────────────────────
    primary,
    primaryHover: mix(primary, isDark ? '#ffffff' : '#ffffff', 0.14),
    primaryPressed: mix(primary, '#000000', 0.18),
    primarySuppl: primary,
    primaryFg,

    bgBase: bg,
    bgAlt,
    bgElevated: surface,
    bgHover: glassHoverBg,
    bgSecondary: bgAlt,
    bgInfoPanel,

    textPrimary: text,
    textSecondary: textMuted,
    textTertiary,

    border,
    borderStrong,
    borderSoft,

    // ── Layout / motion ─────────────────────────────────────────────────
    radiusXs: '6px',
    radiusSm: '8px',
    radiusMd: '10px',
    radiusLg: '12px',

    // Short shadows keep the face distinct from the page, also on dark palettes.
    shadowControl: `0 1px 3px ${withAlpha('#000000', isDark ? 0.30 : 0.10)}`,
    shadowRaised: `0 2px 8px ${withAlpha('#000000', isDark ? 0.42 : 0.16)}`,
    shadowPanel: `0 5px 18px ${withAlpha('#000000', isDark ? 0.46 : 0.16)}`,
    bgPressed: glassHoverBgStrong,
    bgSelected: glassActiveBg,
    bgSelectedHover: glassActiveBgHover,

    sidebarCollapsedWidth: '64px',
    sidebarExpandedWidth: '240px',

    animDuration: '500ms',
    animEase: 'cubic-bezier(0.65, 0, 0.35, 1)',

    // ── Chat / canvas / preview surfaces ────────────────────────────────
    bubbleUser: tint(primary, 0.10),
    bubbleUserBorder: withAlpha(primary, isDark ? 0.22 : 0.14),
    bubbleAssistant: surface,
    composerBg: surface,
    composerShadow: `0 12px 36px ${withAlpha(text, 0.08)}`,
    canvasBorder: border,
    canvasShadow: `0 18px 50px ${withAlpha(text, 0.10)}`,
    previewBg: bgAlt,
    shadow: withAlpha(text, 0.10),

    // ── Infinite-canvas board (quick-answer canvas view) ────────────────
    // Dot-grid surface: the dot color reads as background noise on both
    // schemes; the connector is the dashed card-to-card hint line.
    boardBg: bgAlt,
    boardDot: withAlpha(text, isDark ? 0.30 : 0.22),
    boardConnector: withAlpha(primary, isDark ? 0.62 : 0.52),

    // Paper sticky note: warm tinted paper that still tracks the theme.
    // `stickyLine` is the ruled baseline, `stickyFold` the corner shadow.
    stickyBg: tint(warning, isDark ? 0.20 : 0.16),
    stickyBorder: withAlpha(warning, isDark ? 0.38 : 0.34),
    stickyLine: withAlpha(text, isDark ? 0.10 : 0.08),
    stickyFold: withAlpha(text, isDark ? 0.28 : 0.14),

    // 对话分支（子对话卡片）：与工具画布标签同体系的一组专属色。
    branchTagBg: tagBg(special),
    branchTagFg: special,
    branchConnector: withAlpha(special, isDark ? 0.62 : 0.52),

    // ── Onboarding tour（新手引导：聚光灯遮罩 / 光圈 / 气泡）────────────
    // 遮罩比 modalMaskBg 更实（要压住整屏且不挖洞），光圈用主色描边 + 外发光，
    // 气泡强调条与光圈同色系。颜色全部随主题切换（浅/深各一套）。
    tourMaskBg: withAlpha(text, isDark ? 0.66 : 0.58),
    tourRing: primary,
    tourRingGlow: withAlpha(primary, 0.28),
    tourBubbleEdge: withAlpha(primary, 0.35),

    // ── Interactive surfaces ────────────────────────────────────────────
    btnGhostHover: surface2,
    hoverSurface: bgAlt,

    // ── Code ────────────────────────────────────────────────────────────
    codeBg,
    codeFg: codeText,
    inlineCodeBg: surface2,

    // ── Markdown inline marks ───────────────────────────────────────────
    markBg: tint(warning, isDark ? 0.32 : 0.22),

    // ── Callouts ────────────────────────────────────────────────────────
    calloutInfoBorder: primary,
    calloutInfoBg: tint(primary, isDark ? 0.16 : 0.10),
    calloutTipBorder: success,
    calloutTipBg: tint(success, isDark ? 0.16 : 0.10),
    calloutWarningBorder: warning,
    calloutWarningBg: tint(warning, isDark ? 0.18 : 0.12),
    calloutDangerBorder: danger,
    calloutDangerBg: tint(danger, isDark ? 0.18 : 0.12),

    // ── Status semantic aliases (used by quiz / question widgets and others) ──
    success,
    successHover,
    successBorder,
    warning,
    danger,
    error: danger,
    info,
    special,

    // ── Recommended ─────────────────────────────────────────────────────
    recommended: success,
    recommendedHover: successHover,
    recommendedBorder: successBorder,

    // ── Course progress ─────────────────────────────────────────────────
    stepPendingBorder: borderStrong,
    stepActive: primary,
    stepCompleted: success,

    // ── Calendar ────────────────────────────────────────────────────────
    calendarTodayBg: withAlpha(primary, 0.12),
    calendarScheduledBg: withAlpha(success, 0.10),
    calendarScheduledBorder: withAlpha(success, 0.35),

    // ── Canvas type-tags ────────────────────────────────────────────────
    canvasTagSvgBg: tagBg(primary),
    canvasTagSvgFg,
    canvasTagFlashcardsBg: tagBg(warning),
    canvasTagFlashcardsFg,
    canvasTagNotesBg: tagBg(success),
    canvasTagNotesFg,
    canvasTagQuizBg: tagBg(special),
    canvasTagQuizFg,
    canvasTagMindmapBg: tagBg(info),
    canvasTagMindmapFg,
    canvasTagVideoBg: tagBg(danger),
    canvasTagVideoFg,

    // ── Trace panel ─────────────────────────────────────────────────────
    traceHeaderBg: bgAlt,
    traceHeaderFg: textMuted,
    traceBodyBg: bgInfoPanel,
    traceAccentThinking: special,
    traceAccentTool: primary,
    traceAccentDone: success,
    traceCodeBg: surface2,

    // ── Search-first progress ───────────────────────────────────────────
    searchProgressAccent: info,

    // ── Scrollbar ───────────────────────────────────────────────────────
    scrollbarThumb: withAlpha(text, isDark ? 0.22 : 0.18),
    scrollbarThumbHover: withAlpha(text, isDark ? 0.40 : 0.32),

    // ── Modal / glass ───────────────────────────────────────────────────
    modalMaskBg: withAlpha('#000000', isDark ? 0.38 : 0.12),
    overlayBg: withAlpha(text, 0.32),
    modalBlur: '6px',

    glassBg: withAlpha(surface, isDark ? 0.66 : 0.62),
    glassBorder: withAlpha(surface, isDark ? 0.40 : 0.78),
    glassBlur: '10px',
    glassHoverBg,
    glassHoverBgStrong,
    glassActiveBg,
    glassActiveBgHover,

    // ── Loading ─────────────────────────────────────────────────────────
    shimmerHi: withAlpha(text, isDark ? 0.16 : 0.10),
    shimmerLo: withAlpha(text, isDark ? 0.06 : 0.04),

    // 课程卡片「生成中」的流光：比 LoadingTerminal 那组明显更浓
    // （原 0.16-0.22 的 alpha 在小卡片里几乎看不出来，用户反馈太弱）。
    flowFieldStrongA: withAlpha(primary, isDark ? 0.72 : 0.62),
    flowFieldStrongB: withAlpha(success, isDark ? 0.62 : 0.52),
    flowFieldStrongC: withAlpha(warning, isDark ? 0.60 : 0.50),
    flowFieldStrongD: withAlpha(special, isDark ? 0.66 : 0.56),
    flowFieldStrongDuration: '9s',
    flowFieldA: withAlpha(primary, 0.22),
    flowFieldB: withAlpha(success, 0.18),
    flowFieldC: withAlpha(warning, 0.16),
    flowFieldD: withAlpha(special, 0.18),
    flowFieldDuration: '24s',

    // ── KaTeX error pill ────────────────────────────────────────────────
    mathErrorFg: danger,
    mathErrorBg: tint(danger, isDark ? 0.22 : 0.14),

    // ── Search highlight ────────────────────────────────────────────────
    searchHighlightBg: tint(warning, isDark ? 0.36 : 0.30),
    searchHighlightFg: text,

    // ── Loading-terminal panel (LoadingTerminal.vue) ────────────────────
    terminalText: text,
    terminalCaret: primary,
    terminalMuted: textTertiary,
    terminalSourceFg: special,
    terminalCmdFg: textMuted,
    terminalPs1User: success,
    terminalPs1Sep: textMuted,
    terminalPs1Path: primary,
    terminalPs1Sigil: textMuted,
    terminalCursor: textMuted,
    terminalLevelInfo: info,
    terminalLevelDebug: textTertiary,
    terminalLevelOk: success,
    terminalLevelWarn: warning,
    terminalLevelError: danger,
    terminalAnsiCyan: info,
    terminalAnsiGreen: success,
    terminalAnsiAmber: warning,
    terminalAnsiPurple: special,
    terminalAnsiRed: danger,
    terminalAnsiDefault: textMuted,

    // ── Canvas video player (CanvasVideo.vue) ───────────────────────────
    videoBg: '#000000',
    videoStatusGenerating: lighten(info, 0.25),
    videoStatusHtmlReady: lighten(primary, 0.25),
    videoStatusNarrating: lighten(special, 0.25),
    videoStatusRecording: lighten(warning, 0.30),
    videoStatusConverting: lighten(special, 0.40),
    videoStatusCompleted: lighten(success, 0.30),
    videoStatusError: lighten(danger, 0.20),
    videoStatusPending: textMuted,

    // ── Quiz / test result feedback ─────────────────────────────────────
    quizCorrectFg: success,
    quizCorrectBg: tint(success, isDark ? 0.18 : 0.10),
    quizWrongFg: danger,
    quizWrongBg: tint(danger, isDark ? 0.18 : 0.12),
    quizNeutralBg: bgAlt,

    // ── Auth pages ──────────────────────────────────────────────────────
    authBrandGradientA: primary,
    authBrandGradientB: special,
    authPanelBg: surface,

    // ── Mermaid diagrams ────────────────────────────────────────────────
    mermaidNodeBg: surface2,
    mermaidEdgeStroke: textMuted,
    mermaidLabelFg: text,

    // ── User activity heatmap ───────────────────────────────────────────
    heatmapLv0: surface2,
    heatmapLv1: tint(primary, 0.18),
    heatmapLv2: tint(primary, 0.34),
    heatmapLv3: tint(primary, 0.55),
    heatmapLv4: primary,
  }
}

export function buildNaiveOverrides(tokens) {
  // Input and selection already paint a 1px focus border. The second pixel costs no layout space.
  const focusShadow = `0 0 0 1px ${tokens.primary}, ${tokens.shadowControl}`
  return {
    common: {
      primaryColor: tokens.primary,
      primaryColorHover: tokens.primaryHover,
      primaryColorPressed: tokens.primaryPressed,
      primaryColorSuppl: tokens.primarySuppl,
      textColorBase: tokens.textPrimary,
      textColor1: tokens.textPrimary,
      textColor2: tokens.textSecondary,
      textColor3: tokens.textTertiary,
      textColorDisabled: tokens.textTertiary,
      placeholderColor: tokens.textTertiary,
      borderColor: tokens.border,
      dividerColor: tokens.borderSoft,
      borderRadius: tokens.radiusSm,
      bodyColor: tokens.bgBase,
      cardColor: tokens.bgElevated,
      modalColor: tokens.bgElevated,
      popoverColor: tokens.bgElevated,
      tableColor: tokens.bgBase,
      hoverColor: tokens.bgHover,
      boxShadow1: tokens.shadowControl,
      boxShadow2: tokens.shadowRaised,
      boxShadow3: tokens.shadowPanel,
    },
    Button: {
      borderRadiusTiny: tokens.radiusXs,
      borderRadiusSmall: tokens.radiusSm,
      borderRadiusMedium: tokens.radiusSm,
      borderRadiusLarge: tokens.radiusSm,
      color: tokens.bgElevated,
      colorHover: tokens.hoverSurface,
      colorPressed: tokens.bgAlt,
      colorFocus: tokens.bgElevated,
      textColorPrimary: tokens.primaryFg,
      textColorHoverPrimary: tokens.primaryFg,
      textColorPressedPrimary: tokens.primaryFg,
      textColorFocusPrimary: tokens.primaryFg,
      textColorDisabledPrimary: tokens.primaryFg,
    },
    Tag: {
      borderRadius: tokens.radiusXs,
    },
    Input: {
      borderRadius: tokens.radiusMd,
      color: tokens.bgElevated,
      colorFocus: tokens.bgElevated,
      textColor: tokens.textPrimary,
      placeholderColor: tokens.textTertiary,
      caretColor: tokens.primary,
      border: `1px solid ${tokens.border}`,
      borderHover: `1px solid ${tokens.primary}`,
      borderFocus: `1px solid ${tokens.primary}`,
      boxShadowFocus: `0 0 0 2px ${withAlpha(tokens.primary, 0.18)}`,
    },
    InputNumber: {
      iconColor: tokens.textTertiary,
    },
    Tooltip: {
      color: tokens.bgElevated,
      textColor: tokens.textPrimary,
      boxShadow: tokens.shadowRaised,
      borderRadius: tokens.radiusSm,
      padding: '8px 10px',
      fontSize: '12.5px',
    },
    Popover: {
      color: tokens.bgElevated,
      textColor: tokens.textPrimary,
      boxShadow: tokens.shadowRaised,
      borderRadius: tokens.radiusSm,
    },
    // ── Dropdown menu (n-dropdown) — fixes sidebar user menu etc. ────────
    Dropdown: {
      color: tokens.bgElevated,
      optionColorHover: tokens.bgHover,
      optionColorActive: tokens.glassActiveBg,
      optionTextColor: tokens.textPrimary,
      optionTextColorHover: tokens.textPrimary,
      optionTextColorActive: tokens.primary,
      optionTextColorChildActive: tokens.primary,
      prefixColor: tokens.textTertiary,
      suffixColor: tokens.textTertiary,
      dividerColor: tokens.borderSoft,
      borderRadius: tokens.radiusSm,
      boxShadow: tokens.shadowRaised,
    },
    // ── Card / Modal / Drawer / Dialog — defensive surface coverage ──────
    Card: {
      color: tokens.bgElevated,
      colorModal: tokens.bgElevated,
      colorPopover: tokens.bgElevated,
      textColor: tokens.textPrimary,
      titleTextColor: tokens.textPrimary,
      borderColor: tokens.border,
      actionColor: tokens.bgAlt,
      borderRadius: tokens.radiusLg,
    },
    Modal: {
      color: tokens.bgElevated,
      textColor: tokens.textPrimary,
    },
    Dialog: {
      color: tokens.bgElevated,
      textColor: tokens.textPrimary,
      titleTextColor: tokens.textPrimary,
    },
    Drawer: {
      color: tokens.bgElevated,
      textColor: tokens.textPrimary,
      titleTextColor: tokens.textPrimary,
    },
    // ── Avatar fallback bg / text ────────────────────────────────────────
    Avatar: {
      color: tokens.bgAlt,
      colorModal: tokens.bgAlt,
      colorPopover: tokens.bgAlt,
      border: `1px solid ${tokens.border}`,
    },
    // ── Switch — settings toggles ────────────────────────────────────────
    Switch: {
      railColor: tokens.borderStrong,
      railColorActive: tokens.primary,
      buttonColor: tokens.bgBase,
    },
    // ── Menu (n-menu) — defensive ────────────────────────────────────────
    Menu: {
      color: tokens.bgBase,
      itemTextColor: tokens.textPrimary,
      itemTextColorHover: tokens.textPrimary,
      itemTextColorActive: tokens.primary,
      itemColorHover: tokens.bgHover,
      itemColorActive: tokens.bgSelected,
      itemColorActiveHover: tokens.bgSelectedHover,
      itemIconColor: tokens.textTertiary,
      itemIconColorHover: tokens.textPrimary,
      itemIconColorActive: tokens.primary,
      borderColor: tokens.borderSoft,
      borderRadius: tokens.radiusSm,
    },
    // ── Spin — explicit stroke = primary ─────────────────────────────────
    Spin: {
      color: tokens.primary,
    },
    // ── Form / List / DataTable / Tabs — defensive border + text ─────────
    Form: {
      labelTextColor: tokens.textPrimary,
      feedbackTextColor: tokens.textTertiary,
    },
    List: {
      color: tokens.bgBase,
      textColor: tokens.textPrimary,
      borderColor: tokens.borderSoft,
    },
    DataTable: {
      tdColor: tokens.bgBase,
      thColor: tokens.bgAlt,
      borderColor: tokens.borderSoft,
      thTextColor: tokens.textPrimary,
      tdTextColor: tokens.textPrimary,
      tdColorHover: tokens.bgHover,
    },
    Tabs: {
      tabTextColor: tokens.textSecondary,
      tabTextColorHover: tokens.textPrimary,
      tabTextColorActive: tokens.primary,
      barColor: tokens.primary,
      tabBorderColor: tokens.borderSoft,
    },
    Select: {
      peers: {
        InternalSelection: {
          borderRadius: tokens.radiusSm,
          color: tokens.bgElevated,
          colorActive: tokens.bgElevated,
          textColor: tokens.textPrimary,
          placeholderColor: tokens.textTertiary,
          border: `1px solid ${tokens.border}`,
          borderHover: `1px solid ${tokens.primary}`,
          borderActive: `1px solid ${tokens.primary}`,
          borderFocus: `1px solid ${tokens.primary}`,
          boxShadowFocus: focusShadow,
          boxShadowActive: focusShadow,
        },
        InternalSelectMenu: {
          color: tokens.bgElevated,
          optionTextColor: tokens.textPrimary,
          optionTextColorActive: tokens.primary,
          optionColorPending: tokens.bgHover,
          optionColorActive: tokens.bgSelected,
          optionColorActivePending: tokens.bgSelectedHover,
          borderRadius: tokens.radiusSm,
        },
      },
    },
    Radio: {
      color: tokens.bgBase,
      textColor: tokens.textPrimary,
      buttonColor: tokens.bgBase,
      buttonColorActive: tokens.primary,
      buttonTextColor: tokens.textPrimary,
      buttonTextColorActive: tokens.primaryFg,
      dotColorActive: tokens.primary,
      borderColor: tokens.border,
    },
    Checkbox: {
      color: tokens.bgBase,
      colorChecked: tokens.primary,
      textColor: tokens.textPrimary,
      borderColor: tokens.border,
    },
  }
}

// camelCase → kebab-case CSS variable name (`primaryHover` → `--nw-primary-hover`).
function cssNameOf(key) {
  return '--nw-' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
}

/**
 * Install the given (or default) tokens as CSS custom properties on the
 * provided root element. Call once at app boot, then again whenever the
 * runtime switches to a different theme.
 */
export function installThemeVars(target, tokensOverride) {
  const root = target || (typeof document !== 'undefined' ? document.documentElement : null)
  if (!root) return
  const t = tokensOverride || tokens
  for (const [k, v] of Object.entries(t)) {
    root.style.setProperty(cssNameOf(k), String(v))
  }
}

// Default theme — Rosé Pine Dawn. ThemeRegistry.js exports the full set of
// 18 themes; `tokens` and `themeOverrides` here remain so legacy imports
// (e.g. `import { themeOverrides } from '@/theme/DefaultTheme.js'`) keep
// working until callers migrate to ThemeRuntime.
export const defaultThemeMeta = metaRosePineDawn
export const tokens = buildTokens(coreRosePineDawn)
export const themeOverrides = buildNaiveOverrides(tokens)

export default { tokens, themeOverrides, installThemeVars, buildTokens, buildNaiveOverrides }
