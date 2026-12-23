import { useSyncExternalStore } from 'react'
import { syncAndroidTheme } from './android-native'

export type ThemeId = 'atelier' | 'apple' | 'claude' | 'figma' | 'linear' | 'notion' | 'stripe'

export interface ThemePreset {
  id: ThemeId
  name: string
  subtitle: string
  inspiration: string
  mode: 'light' | 'dark'
  metaColor: string
  swatches: readonly [string, string, string, string]
  preview: {
    bg: string
    sidebar: string
    surface: string
    ink: string
    accent: string
    radius: string
  }
}

export const defaultThemeId: ThemeId = 'atelier'
export const themeStorageKey = 'edgeless:theme'

export const themePresets: readonly ThemePreset[] = [
  {
    id: 'atelier',
    name: '暖纸画室',
    subtitle: '温润画纸底色与清透钴蓝，Edgeless 原生默认风格',
    inspiration: 'Edgeless 默认',
    mode: 'light',
    metaColor: '#F6F5F0',
    swatches: ['#F6F5F0', '#FFFFFF', '#1B6CE5', '#C47615'],
    preview: { bg: '#F6F5F0', sidebar: '#EFECE3', surface: '#FFFFFF', ink: '#1F1E1A', accent: '#1B6CE5', radius: '10px' },
  },
  {
    id: 'apple',
    name: 'Apple 晴空',
    subtitle: '纯粹留白、浅瓷灰背景与标志蓝，通透克制的苹果质感',
    inspiration: 'getdesign · Apple',
    mode: 'light',
    metaColor: '#F5F5F7',
    swatches: ['#F5F5F7', '#FFFFFF', '#0066CC', '#1D1D1F'],
    preview: { bg: '#F5F5F7', sidebar: '#ECECEF', surface: '#FFFFFF', ink: '#1D1D1F', accent: '#0066CC', radius: '12px' },
  },
  {
    id: 'claude',
    name: 'Claude 书房',
    subtitle: '象牙纸面、暖陶赤陶主色与书卷衬线标题，沉静温暖',
    inspiration: 'getdesign · Claude',
    mode: 'light',
    metaColor: '#FAF9F5',
    swatches: ['#FAF9F5', '#FFFFFF', '#CC785C', '#5DB8A6'],
    preview: { bg: '#FAF9F5', sidebar: '#F2EFE6', surface: '#FFFFFF', ink: '#141413', accent: '#CC785C', radius: '10px' },
  },
  {
    id: 'figma',
    name: 'Figma 画板',
    subtitle: '编辑部黑白高对比框架配亮粉点缀，利落清爽的几何圆角',
    inspiration: 'getdesign · Figma',
    mode: 'light',
    metaColor: '#F7F7F5',
    swatches: ['#F7F7F5', '#FFFFFF', '#000000', '#FF3D8B'],
    preview: { bg: '#F7F7F5', sidebar: '#EFEFED', surface: '#FFFFFF', ink: '#000000', accent: '#FF3D8B', radius: '6px' },
  },
  {
    id: 'linear',
    name: 'Linear 暗夜',
    subtitle: '深邃曜石暗底、微光玻璃边框与靛紫高亮，专注夜间沉浸',
    inspiration: 'getdesign · Linear',
    mode: 'dark',
    metaColor: '#0B0C0E',
    swatches: ['#0B0C0E', '#15171C', '#5E6AD2', '#F7F8F8'],
    preview: { bg: '#0B0C0E', sidebar: '#111317', surface: '#171920', ink: '#F7F8F8', accent: '#5E6AD2', radius: '8px' },
  },
  {
    id: 'notion',
    name: 'Notion 工作台',
    subtitle: '轻盈米白画布、笃定蓝主色与柔薰衣草点缀，高效文档节奏',
    inspiration: 'getdesign · Notion',
    mode: 'light',
    metaColor: '#F6F5F4',
    swatches: ['#F6F5F4', '#FFFFFF', '#0075DE', '#D6B6F6'],
    preview: { bg: '#F6F5F4', sidebar: '#EEEDEB', surface: '#FFFFFF', ink: '#2F2E2B', accent: '#0075DE', radius: '8px' },
  },
  {
    id: 'stripe',
    name: 'Stripe 蓝紫',
    subtitle: '澄净冷白画布、电光蓝紫主色与深海墨字，精致现代金融感',
    inspiration: 'getdesign · Stripe',
    mode: 'light',
    metaColor: '#F6F9FC',
    swatches: ['#F6F9FC', '#FFFFFF', '#533AFD', '#0D253D'],
    preview: { bg: '#F6F9FC', sidebar: '#EDF2F8', surface: '#FFFFFF', ink: '#0D253D', accent: '#533AFD', radius: '10px' },
  },
] as const

const themeMap = new Map<string, ThemePreset>(themePresets.map(preset => [preset.id, preset]))
const listeners = new Set<() => void>()
let activeThemeId: ThemeId | null = null
let storageBound = false

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && themeMap.has(value)
}

export function getThemePreset(id: ThemeId): ThemePreset {
  return themeMap.get(id) ?? themePresets[0]!
}

export function readStoredTheme(): ThemeId {
  try {
    const saved = globalThis.localStorage?.getItem(themeStorageKey)
    if (isThemeId(saved)) return saved
  } catch {
    // Storage unavailable.
  }
  return defaultThemeId
}

function updateDocumentTheme(preset: ThemePreset) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = preset.id
  root.dataset.colorScheme = preset.mode
  root.style.colorScheme = preset.mode

  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (themeMeta) themeMeta.content = preset.metaColor
  const appleMeta = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')
  if (appleMeta) appleMeta.content = preset.mode === 'dark' ? 'black-translucent' : 'default'

  syncAndroidTheme(preset.mode === 'dark', preset.metaColor)
}

export function applyTheme(id: ThemeId, persist = true) {
  const preset = getThemePreset(id)
  activeThemeId = preset.id
  if (persist) {
    try {
      globalThis.localStorage?.setItem(themeStorageKey, preset.id)
    } catch {
      // Optional preference.
    }
  }
  updateDocumentTheme(preset)
  listeners.forEach(listener => listener())
}

export function initTheme() {
  const initial = readStoredTheme()
  activeThemeId = initial
  updateDocumentTheme(getThemePreset(initial))
  if (!storageBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    storageBound = true
    window.addEventListener('storage', event => {
      if (event.key !== themeStorageKey) return
      const next = isThemeId(event.newValue) ? event.newValue : defaultThemeId
      if (next !== activeThemeId) applyTheme(next, false)
    })
  }
}

export function getCurrentThemeId(): ThemeId {
  if (activeThemeId === null) activeThemeId = readStoredTheme()
  return activeThemeId
}

function subscribeTheme(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useTheme() {
  const themeId = useSyncExternalStore(subscribeTheme, getCurrentThemeId, () => defaultThemeId)
  return {
    themeId,
    preset: getThemePreset(themeId),
    setTheme: (next: ThemeId) => applyTheme(next, true),
    presets: themePresets,
  }
}
