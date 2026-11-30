import { t } from '@/i18n/Index.js'

// Slot keys / families → labels in the settings catalog. The server returns a
// Chinese `label` / `family_label` fallback; these keep an English UI English.
const SLOT_LABEL_KEYS = {
  'identity.background': 'settings.profile.slots.identity.background',
  'accessibility.need': 'settings.profile.slots.accessibility.need',
  'goal.learning': 'settings.profile.slots.goal.learning',
  'goal.exam': 'settings.profile.slots.goal.exam',
  'goal.deadline': 'settings.profile.slots.goal.deadline',
  'goal.success_metric': 'settings.profile.slots.goal.success_metric',
  'language.preference': 'settings.profile.slots.language.preference',
  'style.response': 'settings.profile.slots.style.response',
  'style.examples': 'settings.profile.slots.style.examples',
  'style.hints': 'settings.profile.slots.style.hints',
  'style.challenge': 'settings.profile.slots.style.challenge',
  'style.learning': 'settings.profile.slots.style.learning',
  'modality.preference': 'settings.profile.slots.modality.preference',
  'pacing.difficulty': 'settings.profile.slots.pacing.difficulty',
  'pacing.pace': 'settings.profile.slots.pacing.pace',
  'pacing.scaffolding': 'settings.profile.slots.pacing.scaffolding',
  'practice.preference': 'settings.profile.slots.practice.preference',
  'practice.review': 'settings.profile.slots.practice.review',
  'practice.assessment': 'settings.profile.slots.practice.assessment',
  'interaction.preference': 'settings.profile.slots.interaction.preference',
  'interaction.feedback': 'settings.profile.slots.interaction.feedback',
  'interaction.correction': 'settings.profile.slots.interaction.correction',
}

const FAMILY_LABEL_KEYS = {
  identity: 'settings.profile.families.identity',
  accessibility: 'settings.profile.families.accessibility',
  goal: 'settings.profile.families.goal',
  language: 'settings.profile.families.language',
  style: 'settings.profile.families.style',
  modality: 'settings.profile.families.modality',
  pacing: 'settings.profile.families.pacing',
  practice: 'settings.profile.families.practice',
  interaction: 'settings.profile.families.interaction',
  other: 'settings.profile.families.other',
}

export function profileSlotLabel(slot, fallbackLabel) {
  const object = slot && typeof slot === 'object' ? slot : null
  const key = object ? object.slot_key || object.key : slot
  const messageKey = SLOT_LABEL_KEYS[key]
  return messageKey ? t(messageKey) : fallbackLabel ?? object?.label ?? key ?? ''
}

export function profileFamilyLabel(family, fallbackLabel) {
  const object = family && typeof family === 'object' ? family : null
  const key = object ? object.family || object.key : family
  const messageKey = FAMILY_LABEL_KEYS[key]
  return messageKey ? t(messageKey) : fallbackLabel ?? object?.label ?? key ?? ''
}
