// Only the reader can request these fixed local pages. The renderer cannot supply URLs or window options.
export const OPEN_SETTINGS_CHANNEL = 'deckrush:open-settings';
export const OPEN_SEARCH_CHANNEL = 'deckrush:open-search';
// Only the resolved reader locale, never labels or menu actions supplied by the renderer.
export const MENU_LANGUAGE_CHANNEL = 'deckrush:menu-language';

// Reader-only locale snapshot, available synchronously when the first translation is requested.
export const SYSTEM_LANGUAGES_ARG = '--acelearn-system-languages=';
