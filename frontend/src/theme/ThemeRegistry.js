// Central registry of available themes. Each entry exposes:
//   meta  — { key, label, scheme, description, swatch[5] }
//   tokens — full token object built once via buildTokens(core).
// New themes only need to add a `themes/<Name>.js` file with `meta` + `core`
// exports and an entry below; everything else (CSS variable installation,
// Naive UI overrides, persistence) is centralized in DefaultTheme.js and
// ThemeRuntime.js.

import { buildTokens } from './DefaultTheme.js'

import { metaRosePineDawn, coreRosePineDawn } from './themes/RosePineDawn.js'
import * as Nord from './themes/Nord.js'
import * as SolarizedLight from './themes/SolarizedLight.js'
import * as SolarizedDark from './themes/SolarizedDark.js'
import * as ClaudeWebAppLight from './themes/ClaudeWebAppLight.js'
import * as ClaudeWebAppDark from './themes/ClaudeWebAppDark.js'
import * as EverforestLight from './themes/EverforestLight.js'
import * as EverforestDark from './themes/EverforestDark.js'
import * as Zenburn from './themes/Zenburn.js'
import * as TomorrowLight from './themes/TomorrowLight.js'
import * as TomorrowNight from './themes/TomorrowNight.js'
import * as RosePineMoon from './themes/RosePineMoon.js'
import * as AyuLight from './themes/AyuLight.js'
import * as AyuMirage from './themes/AyuMirage.js'
import * as MonokaiPro from './themes/MonokaiPro.js'
import * as Base16Ocean from './themes/Base16Ocean.js'
import * as ShadcnZincLight from './themes/ShadcnZincLight.js'
import * as ShadcnZincDark from './themes/ShadcnZincDark.js'

function entry(meta, core) {
  return { meta, core, tokens: buildTokens(core) }
}

export const DEFAULT_THEME_KEY = 'rose-pine-dawn'

export const themes = [
  entry(metaRosePineDawn, coreRosePineDawn),
  entry(ClaudeWebAppLight.meta, ClaudeWebAppLight.core),
  entry(ClaudeWebAppDark.meta, ClaudeWebAppDark.core),
  entry(SolarizedLight.meta, SolarizedLight.core),
  entry(SolarizedDark.meta, SolarizedDark.core),
  entry(EverforestLight.meta, EverforestLight.core),
  entry(EverforestDark.meta, EverforestDark.core),
  entry(TomorrowLight.meta, TomorrowLight.core),
  entry(TomorrowNight.meta, TomorrowNight.core),
  entry(AyuLight.meta, AyuLight.core),
  entry(AyuMirage.meta, AyuMirage.core),
  entry(Nord.meta, Nord.core),
  entry(RosePineMoon.meta, RosePineMoon.core),
  entry(Base16Ocean.meta, Base16Ocean.core),
  entry(MonokaiPro.meta, MonokaiPro.core),
  entry(Zenburn.meta, Zenburn.core),
  entry(ShadcnZincLight.meta, ShadcnZincLight.core),
  entry(ShadcnZincDark.meta, ShadcnZincDark.core),
]

const byKey = new Map(themes.map((t) => [t.meta.key, t]))

export function getTheme(key) {
  return byKey.get(key) || byKey.get(DEFAULT_THEME_KEY) || themes[0]
}

export function listThemes() {
  return themes
}

export function isKnownThemeKey(key) {
  return byKey.has(key)
}
