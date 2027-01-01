import type { AccentName, BubbleStyle, DensityMode, NotificationMode, Settings, ThemeMode, TimeFormat } from './types';
import { isLanguage, languageDirection } from '../i18n/translate.ts';
import type { MessageKey } from '../i18n/en.ts';

export const ACCENTS: { id: AccentName; labelKey: MessageKey; color: string }[] = [
  { id: 'blue', labelKey: 'accent.blue', color: '#2AABEE' },
  { id: 'violet', labelKey: 'accent.violet', color: '#7C5CFF' },
  { id: 'emerald', labelKey: 'accent.emerald', color: '#10B981' },
  { id: 'lime', labelKey: 'accent.lime', color: '#84CC16' },
  { id: 'amber', labelKey: 'accent.amber', color: '#F59E0B' },
  { id: 'rose', labelKey: 'accent.rose', color: '#F43F5E' },
  { id: 'slate', labelKey: 'accent.slate', color: '#64748B' },
];

export const SIDEBAR_WIDTH_MIN = 250;
export const SIDEBAR_WIDTH_MAX = 560;
export const SIDEBAR_WIDTH_DEFAULT = 320;

export const DEFAULT_SETTINGS: Settings = {
  language: 'en',
  theme: 'system',
  accent: 'blue',
  density: 'cozy',
  bubbleStyle: 'accent',
  fontScale: 1,
  timeFormat: '24h',
  pollingMs: 'dynamic',
  notifications: 'off',
  sound: true,
  vibrate: true,
  enterToSend: true,
  autoScroll: true,
  richText: true,
  cacheMessages: true,
  sidebarCollapsed: false,
  sidebarWidth: SIDEBAR_WIDTH_DEFAULT,
  autoLockMinutes: 0,
};

const VALID_THEMES: ThemeMode[] = ['light', 'dark', 'system'];
const VALID_ACCENTS: AccentName[] = ACCENTS.map((a) => a.id);
const VALID_DENSITIES: DensityMode[] = ['cozy', 'compact', 'ultra'];
const VALID_BUBBLES: BubbleStyle[] = ['accent', 'classic'];
const VALID_TIME_FORMATS: TimeFormat[] = ['12h', '24h'];
const VALID_NOTIFS: NotificationMode[] = ['off', 'site', 'name', 'full'];

export function sanitizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SETTINGS };
  }
  const {
    language,
    theme,
    accent,
    density,
    bubbleStyle,
    fontScale,
    timeFormat,
    pollingMs,
    notifications,
    sound,
    vibrate,
    enterToSend,
    autoScroll,
    richText,
    cacheMessages,
    sidebarCollapsed,
    sidebarWidth,
    autoLockMinutes,
  } = raw;
  if (
    !isLanguage(language) ||
    !theme ||
    !VALID_THEMES.includes(theme) ||
    !accent ||
    !VALID_ACCENTS.includes(accent) ||
    !density ||
    !VALID_DENSITIES.includes(density) ||
    !bubbleStyle ||
    !VALID_BUBBLES.includes(bubbleStyle) ||
    typeof fontScale !== 'number' ||
    !Number.isFinite(fontScale) ||
    !timeFormat ||
    !VALID_TIME_FORMATS.includes(timeFormat) ||
    !(
      pollingMs === 'dynamic' ||
      (typeof pollingMs === 'number' && Number.isFinite(pollingMs))
    ) ||
    !notifications ||
    !VALID_NOTIFS.includes(notifications) ||
    typeof sound !== 'boolean' ||
    typeof vibrate !== 'boolean' ||
    typeof enterToSend !== 'boolean' ||
    typeof autoScroll !== 'boolean' ||
    typeof richText !== 'boolean' ||
    typeof cacheMessages !== 'boolean' ||
    typeof sidebarCollapsed !== 'boolean' ||
    typeof sidebarWidth !== 'number' ||
    !Number.isFinite(sidebarWidth) ||
    typeof autoLockMinutes !== 'number' ||
    !Number.isFinite(autoLockMinutes)
  ) {
    return { ...DEFAULT_SETTINGS };
  }

  return {
    language,
    theme,
    accent,
    density,
    bubbleStyle,
    fontScale: Math.min(1.3, Math.max(0.85, fontScale)),
    timeFormat,
    pollingMs:
      pollingMs === 'dynamic' ? 'dynamic' : Math.min(60000, Math.max(1500, pollingMs)),
    notifications,
    sound,
    vibrate,
    enterToSend,
    autoScroll,
    richText,
    cacheMessages,
    sidebarCollapsed,
    sidebarWidth: Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, sidebarWidth)),
    autoLockMinutes: Math.min(5, Math.max(0, Math.round(autoLockMinutes))),
  };
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function applySettingsToDocument(settings: Settings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const resolved = resolveTheme(settings.theme);
  root.lang = settings.language;
  root.dir = languageDirection(settings.language);
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-accent', settings.accent);
  root.setAttribute('data-density', settings.density);
  root.setAttribute('data-bubble', settings.bubbleStyle);
  root.style.setProperty('--font-scale', String(settings.fontScale));
  const themeColor = resolved === 'dark' ? '#111824' : '#ffffff';
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', themeColor);
}
