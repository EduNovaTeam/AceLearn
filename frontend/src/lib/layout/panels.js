// 学习区三栏分栏：左侧每页讲解区、中间文件预览区、右侧对话区，三列相接、以分隔线分开。
// 两侧栏宽度可拖动、可收起，偏好保存在服务端（settings.explanationPanel / settings.chatPanel）；
// 预览区至少保留 PREVIEW_MIN。

/** 文件预览区的最小宽度。 */
export const PREVIEW_MIN = 320
/** 收起的侧栏留一条 44px 竖栏（含分隔线），放展开按钮。 */
export const COLLAPSED_SLOT = 44

/** @typedef {{ width: number, min: number, max: number }} PanelSpec 默认宽度与偏好宽度范围 */
/** @type {PanelSpec} */
export const CHAT_PANEL = { width: 400, min: 320, max: 720 }
/** @type {PanelSpec} */
export const EXPLANATION_PANEL = { width: 380, min: 280, max: 640 }

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

/** @typedef {{ collapsed: boolean, width: number }} PanelPreferences */
/** @returns {PanelPreferences} */
export function panelPreferences(value, spec) {
  return {
    collapsed: value?.collapsed === true,
    width: Number.isFinite(value?.width) ? clamp(value.width, spec.min, spec.max) : spec.width,
  }
}

/** Horizontal space a panel takes from the learning area (its column, divider included). */
export function panelSlot(preferences, width) {
  return preferences.collapsed ? COLLAPSED_SLOT : width
}

/**
 * Largest width a panel may take when `others` px of the area already belong to the other panel:
 * the preview keeps PREVIEW_MIN. An unmeasured area (0) does not limit the panel.
 */
export function panelMax(spec, area, others) {
  return area > 0 ? Math.max(0, Math.min(spec.max, area - others - PREVIEW_MIN)) : spec.max
}

/** Preferred width bounded by `max`; never below the panel minimum unless the area cannot hold it. */
export function boundPanelWidth(value, spec, max) {
  return Math.max(Math.min(spec.min, max), Math.min(max, value))
}

/**
 * Actual widths of both side panels in a learning area `area` px wide. The chat keeps its width first
 * (the explanation panel is reserved at its minimum); the explanation panel takes what is left of its
 * preference, and the preview gets the rest. `max` is the drag limit given the other panel's current slot.
 * A column turned off in 「设置 → 阅读」 (`visible`) takes no room (slot 0).
 * @param {number} area
 * @param {PanelPreferences} explanation
 * @param {PanelPreferences} chat
 * @param {{ explanation: boolean, chat: boolean }} [visible]
 */
export function panelLayout(area, explanation, chat, visible = { explanation: true, chat: true }) {
  const reserved = !visible.explanation ? 0 : explanation.collapsed ? COLLAPSED_SLOT : EXPLANATION_PANEL.min
  const chatWidth = boundPanelWidth(chat.width, CHAT_PANEL, panelMax(CHAT_PANEL, area, reserved))
  const chatSlot = visible.chat ? panelSlot(chat, chatWidth) : 0
  const explanationMax = panelMax(EXPLANATION_PANEL, area, chatSlot)
  const explanationWidth = boundPanelWidth(explanation.width, EXPLANATION_PANEL, explanationMax)
  const explanationSlot = visible.explanation ? panelSlot(explanation, explanationWidth) : 0
  return {
    explanation: { width: explanationWidth, max: explanationMax, slot: explanationSlot },
    chat: { width: chatWidth, max: panelMax(CHAT_PANEL, area, explanationSlot), slot: chatSlot },
  }
}
