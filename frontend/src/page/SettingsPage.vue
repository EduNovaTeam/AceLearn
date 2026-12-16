<template>
  <main class="settings-window" :aria-label="t('settings.title')">
    <div class="settings-shell">
      <aside class="settings-tags">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          class="settings-tag nw-tab"
          :class="{ active: activeTab === tab.key }"
          type="button"
          :data-testid="`settings-tab-${tab.key}`"
          :aria-current="activeTab === tab.key ? 'page' : undefined"
          @click="activeTab = tab.key"
        >
          <n-icon :size="16" :component="tab.icon" />
          {{ tab.label }}
        </button>
      </aside>

      <section ref="detail" :key="activeTab" class="settings-detail">
        <div v-if="!settings" class="state-row" role="status">
          {{ loadError ? t('settings.loadFailed') : t('common.loading') }}
        </div>

        <div v-else-if="activeTab === 'general'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('common.language') }}</div>
              <div class="setting-sub">{{ t('settings.language.help') }}</div>
            </div>
            <NSelect
              class="language-select"
              :value="settings.language"
              :options="languageOptions"
              :loading="saving"
              :aria-label="t('common.language')"
              @update:value="saveLanguage"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.reading.restoreLastSession') }}</div>
              <div class="setting-sub">{{ t('settings.reading.restoreLastSessionHelp') }}</div>
            </div>
            <NSwitch
              :value="reading.restoreLastSession"
              :loading="saving"
              data-testid="settings-reading-restoreLastSession"
              @update:value="(value) => saveReading('restoreLastSession', value)"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.hoverHints') }}</div>
              <div class="setting-sub">{{ t('settings.hoverHintsHelp') }}</div>
            </div>
            <NSwitch
              :value="settings.hoverHints !== false"
              :loading="saving"
              :aria-label="t('settings.hoverHints')"
              data-testid="settings-hover-hints"
              @update:value="value => patch({ hoverHints: value })"
            />
          </div>
        </div>

        <ShortcutSettings v-else-if="activeTab === 'shortcuts'" :overrides="settings.shortcuts" :saving="saving"
          @change="shortcuts => patch({ shortcuts })" />

        <div v-else-if="activeTab === 'personalization'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.theme.title') }}</div>
              <div class="setting-sub">{{ t('settings.theme.help') }}</div>
            </div>
            <ThemePicker compact />
          </div>
          <div class="setting-row font-size-row">
            <div class="setting-row-text">
              <div id="ui-font-label" class="setting-title">{{ t('settings.uiFontSize') }}</div>
              <div class="setting-sub">{{ t('settings.uiFontSizeHelp') }}</div>
            </div>
            <div class="font-size-controls" role="group" aria-labelledby="ui-font-label">
              <NSlider
                class="font-size-slider"
                data-testid="settings-font-slider"
                :value="fontSize"
                :min="UI_FONT_SIZE.min"
                :max="UI_FONT_SIZE.max"
                :step="1"
                :marks="fontMarks"
                :tooltip="false"
                @dragstart="dragSize = fontSize"
                @update:value="onFontSlide"
                @dragend="finishFontSlide"
              />
              <NInputNumber
                class="font-size-number"
                data-testid="settings-font-number"
                :input-props="{ 'aria-label': t('settings.uiFontSize'), inputmode: 'decimal' }"
                :value="fontSize"
                :min="UI_FONT_SIZE.min"
                :max="UI_FONT_SIZE.max"
                :step="0.01"
                :precision="2"
                :show-button="false"
                :update-value-on-input="false"
                @update:value="saveFontSize"
              >
                <template #suffix>px</template>
              </NInputNumber>
            </div>
          </div>
          <template v-if="navigation?.ready">
            <div class="setting-row">
              <div class="setting-row-text">
                <div class="setting-title">{{ t('settings.navigation.position') }}</div>
              </div>
              <NSelect
                class="language-select"
                :value="navigation.sidebarPosition || 'left'"
                :options="navigationPositions"
                :disabled="navigation.busy"
                :aria-label="t('settings.navigation.position')"
                data-testid="settings-navigation-position"
                @update:value="value => postSettings({ type: 'position', value })"
              />
            </div>
            <div class="setting-row">
              <div class="setting-row-text">
                <div class="setting-title">{{ t('settings.navigation.autoHide') }}</div>
                <div class="setting-sub">{{ t('settings.navigation.autoHideHelp') }}</div>
              </div>
              <NSwitch
                :value="!navigation.sidebarPinned"
                :disabled="navigation.busy"
                :aria-label="t('settings.navigation.autoHide')"
                data-testid="settings-navigation-autoHide"
                @update:value="value => postSettings({ type: 'pin', value: !value })"
              />
            </div>
          </template>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">
                {{ t('settings.reading.themedDocuments') }}
                <NTag size="small" :bordered="false" type="warning" class="beta-tag" data-testid="settings-beta">{{ t('settings.beta') }}</NTag>
              </div>
              <div class="setting-sub">{{ t('settings.reading.themedDocumentsHelp') }}</div>
            </div>
            <NSwitch
              :value="reading.themedDocuments"
              :loading="saving"
              data-testid="settings-reading-themedDocuments"
              @update:value="(value) => saveReading('themedDocuments', value)"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'model'" class="settings-panel model-panel">
          <div
            v-for="row in rows"
            :key="row.id"
            class="model-card"
            :inert="removingModelId === row.id ? true : undefined"
            :data-testid="`settings-model-${row.id}`"
          >
            <div class="model-card-head">
              <div class="model-card-title">
                <span class="setting-title">{{ rowLabel(row) }}</span>
              </div>
              <button
                v-if="row.id !== 'default'"
                type="button"
                class="model-delete"
                :class="{ 'is-confirming': confirmDeleteId === row.id }"
                :data-testid="`settings-remove-${row.id}`"
                @click="removeModel(row)"
              >
                {{ confirmDeleteId === row.id ? t('settings.model.confirmDelete') : t('settings.model.deleteModel') }}
              </button>
            </div>

            <div class="model-fields">
              <div v-if="row.id !== 'default'" class="field">
                <span class="field-label">{{ t('settings.model.name') }}</span>
                <NInput
                  :value="row.name"
                  :placeholder="t('settings.model.namePlaceholder')"
                  :data-testid="`settings-name-${row.id}`"
                  @update:value="(value) => { row.name = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.baseUrl') }}</span>
                <NInput
                  :value="row.baseUrl"
                  placeholder="https://api.example.com/v1"
                  :data-testid="`settings-base-url-${row.id}`"
                  @update:value="(value) => { row.baseUrl = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
                <span class="field-hint">{{ t('settings.model.baseUrlHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.apiKey') }}</span>
                <div class="key-field">
                  <NInput
                    :type="keyVisible(row.id) ? 'text' : 'password'"
                    :value="row.apiKey"
                    :placeholder="t('settings.model.keyPlaceholder')"
                    autocomplete="off"
                    :data-testid="`settings-api-key-${row.id}`"
                    @update:value="(value) => { row.apiKey = value }"
                    @blur="saveModels"
                    @keyup.enter="saveModels"
                  />
                  <button
                    type="button"
                    class="key-toggle"
                    data-tooltip
                    :aria-label="keyVisible(row.id) ? t('settings.model.hideKey') : t('settings.model.showKey')"
                    :data-testid="`settings-api-key-reveal-${row.id}`"
                    @click="toggleKey(row.id)"
                  >
                    <n-icon :size="16" :component="keyVisible(row.id) ? EyeOffOutline : EyeOutline" />
                  </button>
                </div>
                <span class="field-hint">{{ t('settings.model.apiKeyHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.model') }}</span>
                <NInput
                  :value="row.model"
                  :placeholder="t('settings.model.modelPlaceholder')"
                  :data-testid="`settings-model-id-${row.id}`"
                  @update:value="(value) => { row.model = value }"
                  @blur="saveModels"
                  @keyup.enter="saveModels"
                />
                <span class="field-hint">{{ t('settings.model.modelHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.contextWindow') }}</span>
                <NInputNumber
                  class="model-number"
                  :value="row.contextWindowTokens"
                  :min="8192"
                  :max="2000000"
                  :step="1024"
                  :data-testid="`settings-context-window-${row.id}`"
                  @update:value="(value) => { row.contextWindowTokens = value }"
                  @blur="() => saveContextWindow(row)"
                />
                <span class="field-hint">{{ t('settings.model.contextWindowHelp') }}</span>
              </div>
              <div class="field">
                <span class="field-label">{{ t('settings.model.reasoning') }}</span>
                <NSelect
                  :value="row.reasoningEffort"
                  :options="reasoningOptions"
                  :aria-label="t('settings.model.reasoning')"
                  :data-testid="`settings-reasoning-${row.id}`"
                  @update:value="(value) => { row.reasoningEffort = value; saveModels() }"
                />
                <span class="field-hint">{{ t('settings.model.reasoningHelp') }}</span>
              </div>
            </div>

            <div class="model-capabilities">
              <div class="model-switch">
                <div class="setting-row-text">
                  <div class="setting-title">{{ t('settings.model.imageInput') }}</div>
                  <div class="setting-sub">{{ t('settings.model.imageInputHelp') }}</div>
                </div>
                <NSwitch
                  :value="row.imageInput"
                  :data-testid="`settings-image-${row.id}`"
                  @update:value="(value) => { row.imageInput = value; saveModels() }"
                />
              </div>
              <div class="model-switch">
                <div class="setting-row-text">
                  <div class="setting-title">{{ t('settings.model.toolCalls') }}</div>
                  <div class="setting-sub">{{ t('settings.model.toolCallsHelp') }}</div>
                </div>
                <NSwitch
                  :value="row.toolCalls"
                  :data-testid="`settings-tools-${row.id}`"
                  @update:value="(value) => { row.toolCalls = value; saveModels() }"
                />
              </div>
            </div>
          </div>

          <div class="model-add-row">
            <n-button
              secondary
              size="small"
              :loading="saving"
              data-testid="settings-add-model"
              @click="addModel"
            >
              <template #icon><n-icon :component="AddOutline" /></template>
              {{ t('settings.model.addModel') }}
            </n-button>
          </div>

          <div class="settings-subheader">
            <div class="setting-title">{{ t('settings.model.features') }}</div>
            <div class="setting-sub">{{ t('settings.model.featuresHelp') }}</div>
          </div>
          <div v-for="feature in featureFields" :key="feature.key" class="setting-row model-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ feature.label }}</div>
            </div>
            <NSelect
              class="model-select"
              :value="featureValue(feature.key)"
              :options="modelOptions"
              :loading="Boolean(pendingFeatures[feature.key])"
              :disabled="Boolean(removingModelId)"
              :aria-label="feature.label"
              :data-testid="`settings-feature-${feature.key}`"
              @update:value="(value) => saveFeature(feature.key, value)"
            />
          </div>

          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.model.contextCompaction') }}</div>
              <div class="setting-sub">{{ t('settings.model.contextCompactionHelp') }}</div>
            </div>
            <NSwitch
              :value="compactionEnabled"
              :loading="saving"
              data-testid="settings-capability-contextCompaction"
              @update:value="saveCompaction"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'chat'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.chat.contextPages') }}</div>
              <div class="setting-sub">{{ t('settings.chat.contextPagesHelp') }}</div>
            </div>
            <div class="chat-range">
              <div v-for="key in ['pagesBefore', 'pagesAfter']" :key="key" class="chat-range-field">
                <span class="field-label">{{ t(`settings.chat.${key}`) }}</span>
                <NInputNumber
                  class="chat-number"
                  :value="chat[key]"
                  :min="CHAT_LIMITS.contextPages.min"
                  :max="CHAT_LIMITS.contextPages.max"
                  :precision="0"
                  :update-value-on-input="false"
                  :aria-label="t(`settings.chat.${key}Label`)"
                  :data-testid="`settings-chat-${key}`"
                  @update:value="(value) => saveChat(key, value)"
                >
                  <template #suffix>{{ t('settings.chat.pagesUnit') }}</template>
                </NInputNumber>
              </div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.chat.imagePages') }}</div>
              <div class="setting-sub">{{ t('settings.chat.imagePagesHelp') }}</div>
            </div>
            <div class="chat-range">
              <div v-for="side in ['Before', 'After']" :key="side" class="chat-range-field">
                <span class="field-label">{{ t(`settings.chat.pages${side}`) }}</span>
                <NInputNumber
                  class="chat-number"
                  :value="chat[`images${side}`]"
                  :min="0"
                  :max="chat[`pages${side}`]"
                  :precision="0"
                  :update-value-on-input="false"
                  :aria-label="t(`settings.chat.images${side}Label`)"
                  :data-testid="`settings-chat-images${side}`"
                  @update:value="(value) => saveChat(`images${side}`, value)"
                >
                  <template #suffix>{{ t('settings.chat.pagesUnit') }}</template>
                </NInputNumber>
              </div>
            </div>
          </div>
          <div v-for="field in chatLimitFields" :key="field.key" class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t(`settings.chat.${field.key}`) }}</div>
              <div class="setting-sub">{{ t(`settings.chat.${field.key}Help`) }}</div>
            </div>
            <NInputNumber
              class="chat-number"
              :value="chat[field.key]"
              :min="field.range.min"
              :max="field.range.max"
              :precision="0"
              :update-value-on-input="false"
              :aria-label="t(`settings.chat.${field.key}`)"
              :data-testid="`settings-chat-${field.key}`"
              @update:value="(value) => saveChat(field.key, value)"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'search'" class="settings-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.search.enabled') }}</div>
              <div class="setting-sub">{{ t('settings.search.enabledHelp') }}</div>
            </div>
            <NSwitch
              :value="search.enabled"
              :loading="saving"
              data-testid="settings-search-enabled"
              @update:value="(value) => saveSearch({ enabled: Boolean(value) })"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.search.maxResults') }}</div>
              <div class="setting-sub">{{ t('settings.search.maxResultsHelp') }}</div>
            </div>
            <NInputNumber
              class="chat-number"
              :value="search.maxResults"
              :min="SEARCH_MAX_RESULTS.min"
              :max="SEARCH_MAX_RESULTS.max"
              :precision="0"
              :update-value-on-input="false"
              :aria-label="t('settings.search.maxResults')"
              data-testid="settings-search-maxResults"
              @update:value="saveSearchResults"
            />
          </div>
          <p v-if="search.enabled && !searchReady" class="search-warning" data-testid="settings-search-missing-key">
            {{ t('settings.search.missingKey') }}
          </p>
          <div class="settings-subheader">
            <button
              type="button" class="settings-subheader-toggle"
              :aria-expanded="providersOpen" aria-controls="search-providers"
              data-testid="settings-search-toggle" @click="toggleProviders"
            >
              <span class="setting-title">
                {{ t('settings.search.providers') }}
                <n-icon :size="14" :component="ChevronDownOutline" class="subheader-caret" :class="{ 'is-collapsed': !providersOpen }" aria-hidden="true" />
              </span>
            </button>
            <div v-show="providersOpen" class="setting-sub">{{ t('settings.search.providersHelp') }}</div>
          </div>
          <ol
            v-show="providersOpen" id="search-providers" ref="providerList" class="search-providers nw-tab-strip"
            :class="{ sorting: from >= 0 }" data-testid="settings-search-order" :aria-label="t('settings.search.providers')"
          >
            <li
              v-for="({ id: provider, name }, index) in providerRows"
              :key="provider"
              class="field search-key"
              :class="{ dragging: index === from, displaced: (index > from && index <= to) || (index < from && index >= to) }"
              :data-testid="`settings-search-key-row-${provider}`"
              :data-provider="provider"
            >
              <div class="search-key-head">
                <div class="search-header-hint" :data-tooltip="t('settings.search.drag')">
                  <button
                    type="button" class="search-drag"
                    :aria-expanded="!collapsedProviders.has(provider)"
                    :aria-controls="`search-key-${provider}`"
                    :aria-label="t('settings.search.dragLabel', { provider: name, position: index + 1 })"
                    :data-testid="`settings-search-drag-${provider}`"
                    @pointerdown="press($event, index)"
                    @lostpointercapture="cancelPointer"
                    @click="onSelect($event, provider)"
                    @keydown="onKeyDown($event, index)"
                  >
                    <n-icon :size="16" :component="ReorderThreeOutline" aria-hidden="true" />
                    <span class="search-rank">{{ index + 1 }}</span>
                    <span class="field-label">{{ name }}</span>
                    <n-icon :size="14" :component="ChevronDownOutline" class="subheader-caret" :class="{ 'is-collapsed': collapsedProviders.has(provider) }" aria-hidden="true" />
                    <span v-if="!search.keys[provider]?.trim()" class="search-skip">{{ t('settings.search.skipped') }}</span>
                  </button>
                </div>
                <a class="search-key-link" :href="SEARCH_KEY_PAGES[provider]" target="_blank" rel="noopener noreferrer">{{ t('settings.search.getKey') }}</a>
              </div>
              <div v-show="!collapsedProviders.has(provider)" :id="`search-key-${provider}`" class="key-field">
                <NInput
                  :type="keyVisible(`search-${provider}`) ? 'text' : 'password'"
                  :value="searchKeys[provider]"
                  :placeholder="t('settings.model.keyPlaceholder')"
                  autocomplete="off"
                  :data-testid="`settings-search-key-${provider}`"
                  @update:value="(value) => { searchKeys[provider] = value }"
                  @blur="() => saveSearchKey(provider)"
                  @keyup.enter="() => saveSearchKey(provider)"
                />
                <button
                  type="button"
                  class="key-toggle"
                  data-tooltip
                  :aria-label="keyVisible(`search-${provider}`) ? t('settings.model.hideKey') : t('settings.model.showKey')"
                  :data-testid="`settings-search-key-reveal-${provider}`"
                  @click="toggleKey(`search-${provider}`)"
                >
                  <n-icon :size="16" :component="keyVisible(`search-${provider}`) ? EyeOffOutline : EyeOutline" />
                </button>
              </div>
            </li>
          </ol>
        </div>

        <div v-else-if="activeTab === 'reading'" class="settings-panel">
          <div v-for="key in ['showExplanation', 'showChat']" :key="key" class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t(`settings.reading.${key}`) }}</div>
              <div class="setting-sub">{{ t(`settings.reading.${key}Help`) }}</div>
            </div>
            <NSwitch
              :value="reading[key]"
              :loading="saving"
              :data-testid="`settings-reading-${key}`"
              @update:value="(value) => saveReading(key, value)"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.reading.markdownHeadingDepth') }}</div>
              <div class="setting-sub">{{ t('settings.reading.markdownHeadingDepthHelp') }}</div>
            </div>
            <NSelect
              class="language-select"
              :value="reading.markdownHeadingDepth"
              :options="headingDepthOptions"
              :loading="saving"
              :aria-label="t('settings.reading.markdownHeadingDepth')"
              data-testid="settings-reading-markdownHeadingDepth"
              @update:value="(value) => saveReading('markdownHeadingDepth', value)"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">
                {{ t('settings.reading.filterFormula') }}
              </div>
              <div class="setting-sub">{{ t('settings.reading.filterFormulaHelp') }}</div>
            </div>
            <NSwitch
              :value="reading.filterFormula"
              :loading="saving"
              data-testid="settings-reading-filterFormula"
              @update:value="(value) => saveReading('filterFormula', value)"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'memory'" class="settings-panel memory-panel">
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.memory.enabled') }}</div>
              <div class="setting-sub">{{ t('settings.memory.enabledHelp') }}</div>
            </div>
            <NSwitch
              :value="memoryEnabled"
              :loading="saving"
              data-testid="settings-memory-enabled"
              @update:value="(value) => saveCapability('memory', value)"
            />
          </div>
          <div class="setting-row">
            <div class="setting-row-text">
              <div class="setting-title">{{ t('settings.memory.personalization') }}</div>
              <div class="setting-sub">{{ t('settings.memory.personalizationHelp') }}</div>
            </div>
            <NSwitch
              :value="personalizationEnabled"
              :loading="saving"
              data-testid="settings-personalization-enabled"
              @update:value="(value) => saveCapability('personalization', value)"
            />
          </div>

          <div class="settings-subheader">
            <button
              type="button"
              class="settings-subheader-toggle"
              :aria-expanded="profileOpen"
              aria-controls="settings-profile-content"
              data-testid="settings-profile-toggle"
              @click="profileOpen = !profileOpen"
            >
              <span class="setting-title">
                {{ t('settings.memory.profileTitle') }}
                <n-icon :size="14" :component="ChevronDownOutline" class="subheader-caret" :class="{ 'is-collapsed': !profileOpen }" aria-hidden="true" />
              </span>
              <span class="setting-sub">
                {{ t('settings.profile.counts', {
                  active: activeSlotCount,
                  paused: pausedSlotCount ? t('settings.profile.pausedCount', { count: pausedSlotCount }) : '',
                }) }}
              </span>
            </button>
          </div>
          <div v-show="profileOpen" id="settings-profile-content">
            <div v-if="profileLoading" class="state-row compact" role="status">{{ t('common.loading') }}</div>
            <div v-else-if="profileError" class="state-row error compact">{{ profileError }}</div>
            <template v-else>
            <div v-if="!profileSlots.length" class="setting-row-empty">
              <div>{{ t('settings.profile.noSlots') }}</div>
              <div class="setting-sub">{{ t('settings.profile.noSlotsHelp') }}</div>
            </div>
            <ul v-else class="memory-list profile-slot-list">
              <li
                v-for="slot in profileSlots"
                :key="slot.fact_id || slot.slot_key"
                class="setting-row-item profile-slot-item"
                :class="{ 'slot-open': openSlotFactId === slot.fact_id }"
                data-testid="memory-fact-row"
                @click="toggleSlotEvidence(slot)"
              >
                <div class="profile-slot-main">
                  <button
                    v-if="slot.fact_id"
                    class="slot-toggle"
                    type="button"
                    :aria-expanded="openSlotFactId === slot.fact_id"
                    :aria-label="t('settings.profile.toggleEvidence')"
                    @click.stop="toggleSlotEvidence(slot)"
                  >
                    <n-icon :size="14" :component="ChevronDownOutline" class="slot-caret" />
                  </button>
                  <div class="setting-row-item-text">
                    <div class="profile-slot-label">{{ profileSlotLabel(slot) }}</div>
                    <div class="profile-slot-value">{{ slot.value || t('settings.profile.emptyContent') }}</div>
                    <div class="setting-row-item-sub">
                      <span v-if="!isActiveSlot(slot)" class="fact-paused-tag">{{ t('settings.profile.paused') }}</span>
                      <span class="slot-source">{{ slotSourceLabel(slot.managed_by) }}</span>
                      <span v-if="slot.evidence_count">{{ t('settings.profile.evidenceCount', { count: slot.evidence_count }) }}</span>
                      <span v-if="slot.updated_at" class="setting-row-item-time">{{ formatRelative(slot.updated_at) }}</span>
                    </div>
                  </div>
                  <button
                    v-if="slot.fact_id && isActiveSlot(slot) && confirmingId !== 'slot:' + slot.fact_id"
                    class="setting-row-item-trash"
                    type="button"
                    :disabled="slotWrites.has(slot.fact_id)"
                    :aria-label="t('settings.profile.disableAria')"
                    data-tooltip
                    @click.stop="requestDelete('slot', slot.fact_id)"
                  >
                    <n-icon :size="16" :component="BanOutline" />
                  </button>
                  <button
                    v-else-if="slot.fact_id && isActiveSlot(slot)"
                    class="setting-row-item-confirm"
                    type="button"
                    :disabled="slotWrites.has(slot.fact_id)"
                    @click.stop="confirmSlotStatus(slot.fact_id, 'outdated')"
                  >
                    {{ slotWrites.has(slot.fact_id) ? t('settings.profile.disabling') : t('settings.profile.confirmDisable') }}
                  </button>
                  <button
                    v-else-if="slot.fact_id"
                    class="setting-row-item-confirm slot-restore-btn"
                    type="button"
                    :disabled="slotWrites.has(slot.fact_id)"
                    @click.stop="confirmSlotStatus(slot.fact_id, 'active')"
                  >
                    {{ t('settings.profile.restore') }}
                  </button>
                </div>
                <div class="slot-conf">
                  <div class="slot-conf-bar">
                    <div class="slot-conf-fill" :style="{ width: confidencePct(slot) + '%' }" />
                  </div>
                  <span class="slot-conf-text">{{ confidencePct(slot) }}%</span>
                </div>
                <div v-if="slot.fact_id && openSlotFactId === slot.fact_id" class="slot-evidence" @click.stop>
                  <div class="slot-manage">
                    <template v-if="slotEditingId === slot.fact_id">
                      <textarea v-model="slotEditDraft" class="slot-edit-input nw-field" rows="2" />
                      <div class="slot-manage-actions">
                        <button class="slot-action slot-action-primary" type="button" :disabled="slotWrites.has(slot.fact_id)" @click="saveSlotValue(slot.fact_id)">
                          {{ t('common.save') }}
                        </button>
                        <button class="slot-action" type="button" @click="cancelSlotEdit">{{ t('common.cancel') }}</button>
                      </div>
                    </template>
                    <div v-else class="slot-manage-actions">
                      <button class="slot-action" type="button" @click="beginSlotEdit(slot)">{{ t('settings.profile.edit') }}</button>
                      <div class="slot-conf-actions">
                        <button class="slot-action" type="button" :disabled="slotWrites.has(slot.fact_id)" @click="nudgeSlotConfidence(slot.fact_id, -0.1)">
                          {{ t('settings.profile.lessTrusted') }}
                        </button>
                        <button class="slot-action" type="button" :disabled="slotWrites.has(slot.fact_id)" @click="nudgeSlotConfidence(slot.fact_id, 0.1)">
                          {{ t('settings.profile.moreTrusted') }}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div v-if="slotEvidenceEntry(slot).loading" class="slot-evidence-state">{{ t('common.loading') }}</div>
                  <div v-else-if="slotEvidenceEntry(slot).error" class="slot-evidence-state error">{{ slotEvidenceEntry(slot).error }}</div>
                  <div v-else-if="slotEvidenceEntry(slot).items.length === 0" class="slot-evidence-state">{{ t('settings.profile.noEvidence') }}</div>
                  <ul v-else class="slot-evidence-list">
                    <li v-for="item in slotEvidenceEntry(slot).items" :key="item.ref" class="slot-evidence-item">
                      <span class="ev-kind">{{ displayText(item.kind_label || item.kind) }}</span>
                      <div class="ev-body">
                        <div v-if="evRoleTitle(item)" class="ev-role">{{ evRoleTitle(item) }}</div>
                        <div class="ev-content">{{ evMainText(item) }}</div>
                        <div v-if="item.kind === 'audit' && item.content" class="ev-extra">{{ item.content }}</div>
                        <div v-if="item.occurred_at" class="ev-time">{{ formatRelative(item.occurred_at) }}</div>
                      </div>
                      <button
                        v-if="item.kind === 'superseded'"
                        class="slot-action slot-rollback"
                        type="button"
                        :disabled="slotWrites.has(slot.fact_id)"
                        @click.stop="restoreSlotHistory(slot.fact_id, Number(String(item.ref).split(':')[1]))"
                      >
                        {{ t('settings.profile.rollback') }}
                      </button>
                      <button
                        v-if="item.kind !== 'audit' && evidenceConfirmingId !== evidenceToken(slot.fact_id, item.ref) && slotWrites.get(slot.fact_id) !== item.ref"
                        class="setting-row-item-trash ev-trash"
                        type="button"
                        :disabled="slotWrites.has(slot.fact_id)"
                        :aria-label="t('settings.profile.deleteEvidence')"
                        data-tooltip
                        @click.stop="requestDeleteEvidence(slot.fact_id, item.ref)"
                      >
                        <n-icon :size="14" :component="TrashOutline" />
                      </button>
                      <button
                        v-else-if="item.kind !== 'audit'"
                        class="setting-row-item-confirm ev-confirm"
                        type="button"
                        :disabled="slotWrites.has(slot.fact_id)"
                        @click.stop="confirmDeleteEvidence(slot.fact_id, item.ref)"
                      >
                        {{ slotWrites.get(slot.fact_id) === item.ref ? t('account.deleting') : t('account.confirmDelete') }}
                      </button>
                    </li>
                  </ul>
                </div>
              </li>
            </ul>
            </template>
          </div>

          <div class="settings-subheader">
            <button
              type="button"
              class="settings-subheader-toggle"
              :aria-expanded="chunksOpen"
              aria-controls="settings-chunks-content"
              data-testid="settings-chunks-toggle"
              @click="chunksOpen = !chunksOpen"
            >
              <span class="setting-title">
                {{ t('settings.memory.chunks') }}
                <n-icon :size="14" :component="ChevronDownOutline" class="subheader-caret" :class="{ 'is-collapsed': !chunksOpen }" aria-hidden="true" />
              </span>
              <span class="setting-sub">{{ t('settings.memory.count', { count: memoryChunkCount }) }}</span>
            </button>
          </div>
          <div v-show="chunksOpen" id="settings-chunks-content">
            <div v-if="profileLoading" class="state-row compact" role="status">{{ t('common.loading') }}</div>
            <div v-else-if="profileError" class="state-row error compact">{{ profileError }}</div>
            <template v-else>
            <div v-if="!memoryChunks.length" class="setting-row-empty">{{ t('settings.memory.noChunks') }}</div>
            <ul v-else class="memory-list">
              <li v-for="item in memoryChunks" :key="item.id" class="setting-row-item" data-testid="memory-chunk-row">
                <div class="setting-row-item-text">
                  <div class="setting-row-item-title">{{ item.summary || t('settings.memory.emptySummary') }}</div>
                  <div class="setting-row-item-sub">
                    <span>{{ chunkTypeLabel(item.chunk_type) }}</span>
                    <span v-if="item.updated_at" class="setting-row-item-time">{{ formatRelative(item.updated_at) }}</span>
                  </div>
                </div>
                <button
                  v-if="confirmingId !== 'chunk:' + item.id"
                  class="setting-row-item-trash"
                  type="button"
                  :disabled="deletingId === 'chunk:' + item.id"
                  :aria-label="t('settings.memory.deleteAria')"
                  data-tooltip
                  @click="requestDelete('chunk', item.id)"
                >
                  <n-icon :size="16" :component="TrashOutline" />
                </button>
                <button
                  v-else
                  class="setting-row-item-confirm"
                  type="button"
                  :disabled="deletingId === 'chunk:' + item.id"
                  @click="confirmDelete('chunk', item.id)"
                >
                  {{ deletingId === 'chunk:' + item.id ? t('account.deleting') : t('account.confirmDelete') }}
                </button>
              </li>
            </ul>
            </template>
          </div>
        </div>
      </section>
    </div>
  </main>
</template>

<script setup>
import { t } from '@/i18n/Index.js'
import { UI_FONT_SIZE } from '../../../src/lib/ui-font-size'
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowReactive, shallowRef, watch } from 'vue'
import { NButton, NIcon, NInput, NInputNumber, NSelect, NSlider, NSwitch, NTag, useMessage } from 'naive-ui'
import {
  AddOutline, BanOutline, BookOutline, ChatbubblesOutline, ChevronDownOutline, CubeOutline, EyeOffOutline, EyeOutline,
  FlashOutline, GlobeOutline, OptionsOutline, PersonCircleOutline, ReorderThreeOutline, SparklesOutline, TrashOutline,
} from '@vicons/ionicons5'
import ThemePicker from '@/components/MainPage-components/ThemePicker.vue'
import ShortcutSettings from '@/components/MainPage-components/ShortcutSettings.vue'
import { ensureAppSettings, saveAppSettings, useAppSettings } from '@/composables/useAppSettings.js'
import { useWindowChannel } from '@/composables/useAppWindows.js'
import { useTabReorder } from '@/composables/useTabReorder.js'
import { accountText } from '@/i18n/catalogs/AccountSettings.js'
import { auditActionLabel, formatRelative, useUserSettings } from '@/composables/useUserSettings.js'
import { profileSlotLabel } from '@/utils/ProfileLabels.js'
import { CHAT_LIMITS, chatSettings } from '@/lib/learning/chat-settings.js'
import { MARKDOWN_HEADING_DEPTH, readingSettings } from '@/lib/learning/reading-settings.js'
import { moveProvider, SEARCH_MAX_RESULTS, SEARCH_PROVIDERS, searchSettings } from '@/lib/learning/search-settings.js'

const message = useMessage()
const { settings, loadError, saving } = useAppSettings()
const activeTab = ref('general')
const navigation = ref(null)
const postSettings = useWindowChannel(data => {
  if (data.type === 'navigation') navigation.value = data
})
const navigationPositions = computed(() => [
  { value: 'left', label: t('settings.navigation.left') },
  { value: 'top', label: t('settings.navigation.top') },
])

// ── Learning memory (profile slots + memory chunks) ───────────────────────
const openSlotFactId = ref(null)
const {
  profileLoading, profileError, memoryChunks, memoryChunkCount, profileSlots,
  activeSlotCount, pausedSlotCount, isActiveSlot, slotWrites, slotEditingId, slotEditDraft,
  beginSlotEdit, cancelSlotEdit, confirmSlotStatus, saveSlotValue, nudgeSlotConfidence,
  restoreSlotHistory, slotEvidence, evidenceConfirmingId, loadSlotEvidence,
  requestDeleteEvidence, confirmDeleteEvidence, evidenceToken, confirmingId, deletingId,
  requestDelete, confirmDelete, chunkTypeLabel, loadProfile,
} = useUserSettings({ message, onProfileReloaded: () => { openSlotFactId.value = null } })

const memoryEnabled = computed(() => settings.value?.capabilities?.memory !== false)
const personalizationEnabled = computed(() => settings.value?.capabilities?.personalization !== false)
// 「用户画像」与「记忆片段」两栏各自独立折叠：默认展开，收起只是隐藏内容（数据与开关都不受影响）。
const profileOpen = ref(true)
const chunksOpen = ref(true)

watch(activeTab, (tab) => {
  if (tab === 'memory') void loadProfile()
})

// Native close and Escape must commit the focused field before disposing the renderer.
const removingModelId = ref('')
const writing = computed(() => saving.value || Boolean(removingModelId.value || slotWrites.size || deletingId.value))
let closePending = false
function deferClose() {
  document.activeElement?.blur()
  closePending = writing.value
  return closePending
}
function beforeUnload(event) {
  if (deferClose()) event.preventDefault()
}
function onKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return
  // NSelect keeps hidden menus mounted. Check its open state before it handles this same Escape.
  if (event.target?.hasAttribute?.('data-recording') || document.querySelector('.n-base-selection--active')) return
  event.preventDefault()
  // This capture handler runs before the drag listener on window. Escape must only cancel the drag.
  if (!finishDrag() && !deferClose()) window.close()
}
watch(writing, (busy) => {
  if (!busy && closePending) window.close()
}, { flush: 'post' })
onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('beforeunload', beforeUnload)
  postSettings({ type: 'ready' })
  void ensureAppSettings()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('beforeunload', beforeUnload)
})

async function saveCapability(key, value) {
  const stored = key === 'memory' ? memoryEnabled.value : personalizationEnabled.value
  if (Boolean(value) === stored) return
  await patch({ capabilities: { [key]: Boolean(value) } })
}

const SLOT_SOURCE_LABELS = computed(() => ({
  agent: t('settings.profile.sourceAgent'),
  pipeline: t('settings.profile.sourcePipeline'),
}))

function slotSourceLabel(kind) {
  return SLOT_SOURCE_LABELS.value[kind] || kind || t('settings.profile.sourceUnknown')
}

function confidencePct(slot) {
  const raw = typeof slot?.effective_confidence === 'number'
    ? slot.effective_confidence
    : typeof slot?.confidence === 'number' ? slot.confidence : 0
  return Math.round(Math.min(1, Math.max(0, raw)) * 100)
}

function slotEvidenceEntry(slot) {
  const key = String(slot?.fact_id ?? '')
  return slotEvidence.value.get(key) || { loading: false, items: [], error: '' }
}

function toggleSlotEvidence(slot) {
  const factId = slot?.fact_id
  if (!factId) return
  if (openSlotFactId.value === factId) {
    openSlotFactId.value = null
    return
  }
  openSlotFactId.value = factId
  loadSlotEvidence(factId)
}

function displayText(value) {
  return accountText(value, t)
}

function evMainText(item) {
  if (item?.kind === 'audit') return auditActionLabel(item.title) || item.title || '—'
  return item?.content || displayText(item?.title) || '—'
}

const EVIDENCE_ROLE_TITLES = new Set(['用户消息', '助手消息'])
function evRoleTitle(item) {
  return item?.kind === 'event' && item.content && EVIDENCE_ROLE_TITLES.has(item.title)
    ? displayText(item.title) : ''
}

const tabs = computed(() => [
  { label: t('settings.tabs.general'), key: 'general', icon: OptionsOutline },
  { label: t('settings.tabs.personalization'), key: 'personalization', icon: SparklesOutline },
  { label: t('settings.tabs.model'), key: 'model', icon: CubeOutline },
  { label: t('settings.tabs.chat'), key: 'chat', icon: ChatbubblesOutline },
  { label: t('settings.tabs.reading'), key: 'reading', icon: BookOutline },
  { label: t('settings.tabs.search'), key: 'search', icon: GlobeOutline },
  { label: t('settings.tabs.memory'), key: 'memory', icon: PersonCircleOutline },
  { label: t('shortcuts.title'), key: 'shortcuts', icon: FlashOutline },
])

const languageOptions = computed(() => [
  { value: 'auto', label: t('settings.language.auto') },
  { value: 'zh-CN', label: t('settings.language.chinese') },
  { value: 'en', label: t('settings.language.english') },
])

const reasoningOptions = computed(() => [
  { value: 'none', label: t('settings.model.reasoning.none') },
  { value: 'low', label: t('settings.model.reasoning.low') },
  { value: 'medium', label: t('settings.model.reasoning.medium') },
  { value: 'high', label: t('settings.model.reasoning.high') },
])

// ── 对话 (saved on change) ──
const chat = computed(() => chatSettings(settings.value))
const chatLimitFields = [
  { key: 'maxScreenshots', range: CHAT_LIMITS.screenshots },
  { key: 'maxQuotes', range: CHAT_LIMITS.quotes },
  { key: 'maxAgentRounds', range: CHAT_LIMITS.agentRounds },
]

async function saveChat(key, value) {
  if (!Number.isInteger(value) || value < 0) return
  const normalized = chatSettings({ chat: { ...chat.value, [key]: value } })[key]
  if (normalized === chat.value[key]) return
  await patch({ chat: { [key]: normalized } })
}

// ── 阅读 (visible columns, Markdown heading depth) and 通用's restore switch; saved on change ──
const reading = computed(() => readingSettings(settings.value))
const headingDepthOptions = computed(() => Array.from(
  { length: MARKDOWN_HEADING_DEPTH.max - MARKDOWN_HEADING_DEPTH.min + 1 },
  (_, index) => {
    const depth = MARKDOWN_HEADING_DEPTH.min + index
    return { value: depth, label: t('settings.reading.headingDepthOption', { depth }) }
  },
))

async function saveReading(key, value) {
  if (value === reading.value[key]) return
  await patch({ reading: { [key]: value } })
}

// ── 搜索 (web search switch, provider, result count and one API key per provider; saved on change / blur) ──
const search = computed(() => searchSettings(settings.value))
/** Where each provider hands out API keys. */
const SEARCH_KEY_PAGES = {
  bocha: 'https://open.bocha.cn/',
  tavily: 'https://app.tavily.com/',
  brave: 'https://api-dashboard.search.brave.com/',
  exa: 'https://dashboard.exa.ai/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
}
const searchReady = computed(() => search.value.order.some(provider => search.value.keys[provider]?.trim()))
const providersOpen = ref(true)
const collapsedProviders = reactive(new Set())
const detail = ref(null)
const providerList = ref(null)
const pendingOrder = shallowRef(null)
const providerRows = computed(() => (pendingOrder.value ?? search.value.order).map(id => ({
  id, name: t(`settings.search.provider.${id}`),
})))

function toggleProviders() {
  providersOpen.value = !providersOpen.value
  if (!providersOpen.value) {
    for (const provider of SEARCH_PROVIDERS) revealedKeys.value.delete(`search-${provider}`)
  }
}

const { from, to, press, cancelPointer, finishDrag, onSelect, onKeyDown } = useTabReorder(providerList, {
  viewport: detail,
  tabs: () => providerRows.value,
  disabled: () => activeTab.value !== 'search' || !providersOpen.value || !!pendingOrder.value,
  horizontal: () => false,
  reorderOnArrow: true,
  select(provider) {
    if (collapsedProviders.delete(provider)) return
    collapsedProviders.add(provider)
    revealedKeys.value.delete(`search-${provider}`)
  },
  focus(provider) {
    providerList.value?.querySelector(`[data-provider="${provider}"] .search-drag`)?.focus()
  },
  async reorder(start, target) {
    const stored = search.value.order
    const order = moveProvider(stored, stored[start], target)
    // Keep the new order visible until the write settles. On failure the last saved order wins.
    pendingOrder.value = order
    try {
      await patch({ search: { order } })
    } finally {
      pendingOrder.value = null
    }
  },
})

/** Key drafts: typing stays local until the field loses focus. */
const searchKeys = reactive(Object.fromEntries(SEARCH_PROVIDERS.map(provider => [provider, ''])))

async function saveSearch(change) {
  if (Object.entries(change).every(([key, value]) => search.value[key] === value)) return
  await patch({ search: change })
}

async function saveSearchResults(value) {
  if (!Number.isInteger(value)) return
  await saveSearch({ maxResults: value })
}

async function saveSearchKey(provider) {
  const value = String(searchKeys[provider] ?? '')
  if (value === search.value.keys[provider]) return
  await patch({ search: { keys: { [provider]: value } } })
}

/** Every model feature; each one uses the default model until another row is picked. */
const FEATURE_KEYS = ['explain', 'question', 'compaction', 'memoryExtract', 'memoryConsolidate', 'translate']
const FEATURE_LABEL_KEYS = {
  explain: 'settings.model.featureExplain',
  question: 'settings.model.featureQuestion',
  compaction: 'settings.model.featureCompaction',
  memoryExtract: 'settings.model.featureMemoryExtract',
  memoryConsolidate: 'settings.model.featureMemoryConsolidate',
  translate: 'settings.model.featureTranslate',
}
const featureFields = computed(() => FEATURE_KEYS.map(key => ({ key, label: t(FEATURE_LABEL_KEYS[key]) })))

// ── Model rows (local drafts; the whole list is PUT on blur/change) ───────
const DEFAULT_CONTEXT_WINDOW = 131072
const rows = ref([])
const pendingFeatures = shallowReactive({})
const revealedKeys = ref(new Set())
const confirmDeleteId = ref('')

function newRow(overrides = {}) {
  return {
    id: crypto.randomUUID(),
    name: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    contextWindowTokens: DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: 'none',
    imageInput: true,
    toolCalls: true,
    ...overrides,
  }
}

function normalizeRow(value, index) {
  return {
    id: value?.id === 'default' || index === 0 ? 'default' : String(value?.id ?? '') || crypto.randomUUID(),
    name: String(value?.name ?? ''),
    baseUrl: String(value?.baseUrl ?? ''),
    apiKey: String(value?.apiKey ?? ''),
    model: String(value?.model ?? ''),
    contextWindowTokens: Number.isInteger(value?.contextWindowTokens) ? value.contextWindowTokens : DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: value?.reasoningEffort || 'none',
    imageInput: value?.imageInput !== false,
    toolCalls: value?.toolCalls !== false,
  }
}

function syncRows(value) {
  if (!value) return
  const models = Array.isArray(value.models) && value.models.length ? value.models : [newRow({ id: 'default' })]
  rows.value = models.map((row, index) => normalizeRow(row, index))
  for (const provider of SEARCH_PROVIDERS) searchKeys[provider] = value.search?.keys?.[provider] ?? ''
}

// Seed drafts once per window. Subsequent saves must not overwrite another field being typed.
watch(settings, (value, previous) => {
  if (!previous) syncRows(value)
  else postSettings({ type: 'saved' })
}, { immediate: true, flush: 'sync' })

const compactionEnabled = computed(() => settings.value?.capabilities?.contextCompaction !== false)

const modelOptions = computed(() => rows.value.map(row => ({ value: row.id, label: rowLabel(row) })))

function rowLabel(row) {
  const name = String(row.name || '').trim()
  if (name) return name
  if (row.id === 'default') return t('settings.model.defaultName')
  return String(row.model || '').trim() || t('settings.model.unnamed')
}

function serializeRows(models = rows.value) {
  return models.map(row => ({
    id: row.id,
    name: String(row.name || ''),
    baseUrl: String(row.baseUrl || ''),
    apiKey: String(row.apiKey || ''),
    model: String(row.model || ''),
    contextWindowTokens: Number(row.contextWindowTokens) || DEFAULT_CONTEXT_WINDOW,
    reasoningEffort: row.reasoningEffort || 'none',
    imageInput: Boolean(row.imageInput),
    toolCalls: Boolean(row.toolCalls),
  }))
}

async function patch(payload) {
  const result = await saveAppSettings(payload)
  if (!result.ok) {
    closePending = false
    message.error(result.error || t('settings.model.saveFailed'))
  }
  return result
}

// The thumb follows a precise typed value without rounding it to a preset. Persist only on release.
const fontMarks = Object.fromEntries(Array.from({ length: UI_FONT_SIZE.max - UI_FONT_SIZE.min + 1 }, (_, index) => {
  const px = UI_FONT_SIZE.min + index
  return [px, String(px)]
}))
const dragSize = ref(null)
const pendingSize = ref(null)
const fontSize = computed(() => dragSize.value ?? pendingSize.value ?? settings.value?.uiFontSize ?? UI_FONT_SIZE.default)
function onFontSlide(value) {
  if (dragSize.value !== null) dragSize.value = value
  else void saveFontSize(value)
}
function finishFontSlide() {
  const value = dragSize.value
  dragSize.value = null
  void saveFontSize(value)
}
async function saveFontSize(value) {
  if (value === null || value === fontSize.value) return
  pendingSize.value = value
  await patch({ uiFontSize: value })
  if (pendingSize.value === value) pendingSize.value = null
}

async function saveLanguage(value) {
  if (!value || value === settings.value?.language) return
  await patch({ language: value })
}

let modelsAfterRemoval = null
function saveModels() {
  // Snapshot on blur/change. Keystrokes after this event are still uncommitted drafts.
  const models = serializeRows()
  if (removingModelId.value) {
    modelsAfterRemoval = models
    return
  }
  return patch({ models })
}

function saveContextWindow(row) {
  const value = Number(row.contextWindowTokens)
  if (!Number.isInteger(value) || value < 8192 || value > 2000000) {
    message.error(t('settings.model.contextWindowInvalid'))
    row.contextWindowTokens = DEFAULT_CONTEXT_WINDOW
  }
  void saveModels()
}

function addModel() {
  if (removingModelId.value) return
  if (rows.value.length >= 20) {
    message.error(t('settings.model.maxModels'))
    return
  }
  rows.value = [...rows.value, newRow()]
  void saveModels()
}

async function removeModel(row) {
  // Clicking the button also blurs the preceding input. Its save is queued ahead of this deletion.
  if (row.id === 'default' || removingModelId.value) return
  if (confirmDeleteId.value !== row.id) {
    confirmDeleteId.value = row.id
    return
  }
  confirmDeleteId.value = ''
  removingModelId.value = row.id
  const remaining = rows.value.filter(item => item.id !== row.id)
  try {
    const result = await patch({ models: serializeRows(remaining) })
    if (result.ok) {
      rows.value = remaining
      revealedKeys.value.delete(row.id)
      if (modelsAfterRemoval) modelsAfterRemoval = modelsAfterRemoval.filter(item => item.id !== row.id)
    }
  } finally {
    removingModelId.value = ''
    if (modelsAfterRemoval) {
      void patch({ models: modelsAfterRemoval })
      modelsAfterRemoval = null
    }
  }
}

function keyVisible(id) {
  return revealedKeys.value.has(id)
}

function toggleKey(id) {
  const next = new Set(revealedKeys.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  revealedKeys.value = next
}

function featureValue(key) {
  return pendingFeatures[key]?.value ?? settings.value?.features?.[key] ?? 'default'
}

async function saveFeature(key, value) {
  if (!value || removingModelId.value || value === featureValue(key)) return
  // Saves are serialized by useAppSettings. Only the latest choice can release its
  // optimistic display, revealing the last successful write (including server fallbacks).
  const choice = { value }
  pendingFeatures[key] = choice
  try {
    await patch({ features: { [key]: value } })
  } finally {
    if (pendingFeatures[key] === choice) delete pendingFeatures[key]
  }
}

async function saveCompaction(value) {
  const stored = compactionEnabled.value
  if (Boolean(value) === stored) return
  await patch({ capabilities: { contextCompaction: Boolean(value) } })
}
</script>

<style scoped>
.settings-window {
  height: 100vh;
  background: var(--nw-glass-bg);
  backdrop-filter: var(--nw-glass-filter);
}
.settings-shell {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  height: 100%;
}
.settings-tags {
  overflow-y: auto;
  border-right: 1px solid var(--nw-border-soft, #eef0f3);
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: color-mix(in srgb, var(--nw-bg-alt) 48%, transparent);
}
.settings-tag {
  flex: 0 0 36px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: none;
  padding: 0 12px;
  cursor: pointer;
  text-align: left;
  font-size: calc(14px * var(--nw-ui-scale, 1));
}
.settings-tag:not(.active):not(:hover) { color: var(--nw-text-secondary); }
.settings-tag.active { font-weight: 600; }
.settings-detail {
  min-width: 0;
  overflow: auto;
  padding: 12px 0;
}
.settings-panel {
  display: flex;
  flex-direction: column;
}
.setting-row {
  min-height: 66px;
  padding: 12px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
.setting-row:last-child {
  border-bottom: none;
}
.setting-row-text {
  min-width: 0;
}
.setting-title {
  font-size: calc(14px * var(--nw-ui-scale, 1));
  font-weight: 600;
  color: var(--nw-text-primary, #1f2329);
}
.setting-sub {
  margin-top: 4px;
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-secondary);
  line-height: 1.5;
}
.beta-tag {
  margin-left: 6px;
  vertical-align: 1px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.language-select {
  width: 180px;
  max-width: 54%;
  flex-shrink: 0;
}
/* 对话: number inputs on the right of a row; the courseware range shows two labelled ones side by side. */
.font-size-controls {
  display: flex;
  align-items: center;
  gap: 22px;
  flex: 0 0 302px;
  min-width: 0;
}
.font-size-slider { min-width: 0; margin: 0 0 20px 8px; }
.font-size-number { flex: 0 0 96px; font-variant-numeric: tabular-nums; }
.chat-range {
  display: flex;
  gap: 12px;
  flex-shrink: 0;
}
.chat-range-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.chat-number {
  width: 112px;
  flex-shrink: 0;
}
.chat-range .chat-number {
  /* Leave two digits visible beside the localized unit and the stepper. */
  width: 144px;
}
@media (max-width: 720px) {
  .settings-shell { grid-template-columns: 144px minmax(0, 1fr); }
  .setting-row:has(.chat-range), .font-size-row { flex-direction: column; align-items: flex-start; gap: 8px; }
  .font-size-controls { flex: none; width: 100%; }
  .model-card :is(.model-fields, .model-capabilities) { grid-template-columns: minmax(0, 1fr); }
}
.state-row {
  min-height: 320px;
  display: grid;
  place-content: center;
  padding: 24px;
  color: var(--nw-text-tertiary, #8a94a6);
  font-size: calc(13px * var(--nw-ui-scale, 1));
}

/* ── Model rows ──────────────────────────────────────────────────────── */
.model-panel {
  padding: 12px 14px 18px;
  gap: 12px;
}
.model-card,
.search-providers .search-key,
.setting-row-item {
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-alt);
}
.model-card { padding: 12px 14px 10px; }
.model-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.model-card-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.model-card-title .setting-title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.model-delete {
  flex: 0 0 auto;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  padding: 3px 9px;
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  cursor: pointer;
  white-space: nowrap;
}
.model-delete:hover {
  border-color: var(--nw-danger, #dc2626);
  color: var(--nw-danger, #dc2626);
}
.model-delete.is-confirming {
  border-color: var(--nw-danger, #dc2626);
  background: var(--nw-danger, #dc2626);
  color: var(--nw-primary-fg, #fff);
}
.model-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.field-label {
  font-size: calc(12px * var(--nw-ui-scale, 1));
  font-weight: 600;
  color: var(--nw-text-secondary, #5a6470);
}
.field-hint {
  font-size: calc(11.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
  line-height: 1.45;
}
.model-number { width: 100%; }
.key-field {
  display: flex;
  align-items: center;
  gap: 6px;
}
.key-toggle {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: transparent;
  color: var(--nw-text-secondary, #5a6470);
  cursor: pointer;
}
.key-toggle:hover {
  color: var(--nw-primary, #2f6bff);
  border-color: var(--nw-border-hover);
}
.model-capabilities {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--nw-border-soft, #eef0f3);
}
.model-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.model-add-row {
  display: flex;
  justify-content: flex-start;
  padding: 0 2px;
}
.settings-subheader {
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--nw-border-soft, #eef0f3);
}
/* 可折叠的分栏标题：整块标题是按钮，键盘可操作，图标随展开状态旋转。 */
.settings-subheader-toggle {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: var(--nw-radius);
}
.settings-subheader-toggle:hover .setting-title,
.settings-subheader-toggle:focus-visible .setting-title {
  color: var(--nw-primary);
}
.settings-subheader-toggle:focus-visible {
  outline: 2px solid var(--nw-primary);
  outline-offset: 2px;
}
.settings-subheader-toggle .setting-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.subheader-caret {
  color: var(--nw-text-tertiary);
  transition: transform 120ms ease;
}
.subheader-caret.is-collapsed {
  transform: rotate(-90deg);
}
.model-row {
  padding-left: 8px;
  padding-right: 8px;
}
.model-select {
  width: 180px;
  flex: 0 0 auto;
}
/* Provider headers drag or fold; keys and external links never start a drag. */
.search-key-link {
  flex: none;
  font-weight: 400;
  color: var(--nw-primary, #2f6bff);
  text-decoration: none;
}
.search-key-link:hover { text-decoration: underline; }
.search-warning {
  margin: 4px 8px;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  color: var(--nw-warning, #d97706);
}
.search-providers {
  list-style: none;
  margin: 0;
  padding: 4px 0 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.search-providers .search-key {
  margin: 0 8px;
  padding: 8px 10px;
}
.sorting .search-key:not(.dragging) { transition: transform 140ms ease-out; }
.sorting .displaced { transform: translateY(var(--tab-shift)); }
.sorting .dragging {
  z-index: 1;
  transform: translateY(var(--tab-drag));
  outline: 2px solid var(--nw-primary);
  outline-offset: -2px;
  background: var(--nw-bg-elevated);
  box-shadow: var(--nw-shadow-raised);
}
@media (prefers-reduced-motion: reduce) {
  .sorting .search-key:not(.dragging), .subheader-caret { transition: none; }
}
.search-key-head, .search-drag {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.search-header-hint { flex: 1; min-width: 0; }
.search-drag {
  width: 100%;
  min-height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--nw-radius);
  background: transparent;
  color: var(--nw-text-tertiary);
  text-align: left;
  font: inherit;
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.search-drag .field-label { flex: none; }
.search-drag:hover, .search-drag:focus-visible { color: var(--nw-primary); background: var(--nw-bg-hover); }
.search-drag:active, .sorting .search-drag { cursor: grabbing; }
.search-rank {
  min-width: 18px;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  font-variant-numeric: tabular-nums;
  color: var(--nw-text-tertiary, #8a94a6);
}
.search-skip {
  font-size: calc(11.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
@media (max-width: 640px) {
  .model-fields,
  .model-capabilities {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ── 学习记忆：画像条目 / 记忆片段 ─────────────────────────────────────── */
.memory-panel { gap: 0; }
.state-row.compact { min-height: 160px; }
.setting-row-empty {
  padding: 18px 22px;
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
  text-align: center;
}
.setting-row-empty .setting-sub { margin-top: 4px; }
.memory-list {
  list-style: none;
  margin: 0;
  padding: 8px 14px 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.setting-row-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
}
.setting-row-item-text {
  min-width: 0;
  flex: 1 1 auto;
}
.setting-row-item-title {
  font-size: calc(13px * var(--nw-ui-scale, 1));
  color: var(--nw-text-primary, #1f2329);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.setting-row-item-sub {
  margin-top: 3px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: calc(11.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
.setting-row-item-time::before {
  content: '·';
  margin-right: 8px;
  opacity: 0.6;
}
.profile-slot-item {
  display: block;
  cursor: pointer;
}
.profile-slot-main {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.profile-slot-main > .setting-row-item-text {
  flex: 1 1 auto;
  min-width: 0;
}
.slot-toggle {
  flex: 0 0 auto;
  display: inline-flex;
  align-self: flex-start;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.slot-caret {
  flex: 0 0 auto;
  align-self: flex-start;
  margin-top: 3px;
  color: var(--nw-text-tertiary, #8a94a6);
  transform: rotate(-90deg);
  transition: transform 0.18s ease;
}
.profile-slot-item.slot-open .slot-caret { transform: rotate(0deg); }
.profile-slot-label {
  font-size: calc(13px * var(--nw-ui-scale, 1));
  font-weight: 600;
  color: var(--nw-text-primary, #1f2329);
  line-height: 1.45;
}
.profile-slot-value {
  margin-top: 2px;
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-secondary, #5a6470);
  line-height: 1.5;
  word-break: break-word;
}
.slot-source {
  padding: 1px 6px;
  border-radius: var(--nw-radius);
  background: var(--nw-bg-alt, rgba(246, 247, 249, 0.72));
  border: 1px solid var(--nw-border-control);
}
.fact-paused-tag {
  padding: 1px 6px;
  border-radius: var(--nw-radius);
  border: 1px solid var(--nw-border-control);
  color: var(--nw-text-tertiary, #8a94a6);
  font-size: calc(11px * var(--nw-ui-scale, 1));
  line-height: 1.4;
}
.slot-conf {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.slot-conf-bar {
  flex: 1 1 auto;
  height: 6px;
  border-radius: 3px;
  background: var(--nw-bg-alt, rgba(246, 247, 249, 0.72));
  overflow: hidden;
}
.slot-conf-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--nw-primary, #2f6bff);
  transition: width 320ms ease;
}
.slot-conf-text {
  flex: 0 0 auto;
  font-size: calc(11px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
.setting-row-item-trash {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--nw-radius);
  background: transparent;
  color: var(--nw-text-tertiary, #8a94a6);
  cursor: pointer;
}
.setting-row-item-trash:hover:not(:disabled) {
  background: var(--nw-callout-danger-bg, rgba(220, 38, 38, 0.1));
  color: var(--nw-callout-danger-border, #dc2626);
}
.setting-row-item-trash:disabled { opacity: 0.5; cursor: not-allowed; }
.setting-row-item-confirm {
  flex: 0 0 auto;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--nw-radius);
  border: 1px solid var(--nw-callout-danger-border, #dc2626);
  background: var(--nw-callout-danger-border, #dc2626);
  color: #ffffff;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.setting-row-item-confirm:disabled { opacity: 0.7; cursor: not-allowed; }
.slot-restore-btn { min-width: 56px; }
.slot-rollback { margin-right: 4px; }
.slot-evidence {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--nw-radius);
  background: var(--nw-bg-alt);
  cursor: default;
}
.slot-manage { margin-bottom: 8px; }
.slot-manage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.slot-conf-actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
}
.slot-action {
  padding: 3px 10px;
  border: 1px solid var(--nw-border-control);
  border-radius: var(--nw-radius);
  background: var(--nw-bg-base, #ffffff);
  color: var(--nw-text-secondary, #5a6470);
  font-size: calc(12px * var(--nw-ui-scale, 1));
  line-height: 1.5;
  cursor: pointer;
}
.slot-action:not(.slot-action-primary):hover:not(:disabled) {
  background: var(--nw-hover-surface);
  border-color: var(--nw-border-hover);
  color: var(--nw-text-primary);
}
.slot-action-primary:hover:not(:disabled) { background: var(--nw-primary-hover); }
.slot-action:disabled { opacity: 0.5; cursor: not-allowed; }
.slot-action-primary {
  border-color: transparent;
  background: var(--nw-primary, #2f6bff);
  color: var(--nw-primary-fg, #fff);
}
.slot-edit-input {
  width: 100%;
  min-height: 52px;
  margin-bottom: 6px;
  padding: 6px 8px;
  outline: none;
  color: var(--nw-text-primary);
  font: inherit;
  font-size: calc(12.5px * var(--nw-ui-scale, 1));
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;
}
.slot-evidence-state {
  padding: 10px 4px;
  font-size: calc(12px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
.slot-evidence-state.error { color: var(--nw-callout-danger-border, #dc2626); }
.slot-evidence-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.slot-evidence-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--nw-radius);
  background: var(--nw-bg-base, #ffffff);
  border: 1px solid var(--nw-border-control);
}
.ev-kind {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: var(--nw-radius);
  background: var(--nw-bg-alt, rgba(246, 247, 249, 0.72));
  border: 1px solid var(--nw-border-control);
  font-size: calc(11px * var(--nw-ui-scale, 1));
  color: var(--nw-text-secondary, #5a6470);
  white-space: nowrap;
}
.ev-body { flex: 1 1 auto; min-width: 0; }
.ev-role {
  font-size: calc(11px * var(--nw-ui-scale, 1));
  font-weight: 600;
  color: var(--nw-text-secondary, #5a6470);
  margin-bottom: 1px;
}
.ev-content {
  font-size: calc(12px * var(--nw-ui-scale, 1));
  color: var(--nw-text-primary, #1f2329);
  line-height: 1.5;
  word-break: break-word;
}
.ev-extra {
  margin-top: 2px;
  font-size: calc(11.5px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
  line-height: 1.45;
  word-break: break-word;
}
.ev-time {
  margin-top: 2px;
  font-size: calc(11px * var(--nw-ui-scale, 1));
  color: var(--nw-text-tertiary, #8a94a6);
}
.ev-trash { width: 24px; height: 24px; }
.ev-confirm { height: 24px; font-size: calc(11.5px * var(--nw-ui-scale, 1)); }
</style>
