/**
 * Theme tokens — the single source of truth for all MCP semantic token values.
 *
 * Every key in McpUiStyleVariableKey must be present in lightTokens, darkTokens
 * and frostedTokens. The TypeScript compiler enforces this: if the SDK adds a new
 * key, the build breaks until every map is updated.
 *
 * Values are applied to :root via style.setProperty() before first paint
 * (see renderer.tsx). main.css only registers the variable names for Tailwind
 * class generation — it does NOT define values.
 *
 * These tokens serve two purposes:
 *  1. Goose desktop — applied to :root per resolved theme.
 *  2. MCP apps — encoded as light-dark() in hostContext.styles.variables.
 */
import type {
  McpUiHostStyles,
  McpUiStyleVariableKey,
  McpUiStyles,
} from '@modelcontextprotocol/ext-apps/app-bridge';

type ThemeTokens = Record<McpUiStyleVariableKey, string>;

// Subset of keys that are the same across both themes.
type BaseTokenKey = Extract<
  McpUiStyleVariableKey,
  `--font-${string}` | `--border-radius-${string}` | `--border-width-${string}`
>;

type ColorTokenKey = Exclude<McpUiStyleVariableKey, BaseTokenKey>;

// ---------------------------------------------------------------------------
// Base tokens — shared across light and dark themes
// ---------------------------------------------------------------------------
const baseTokens: Pick<ThemeTokens, BaseTokenKey> = {
  // Typography — families (Crane: bundled Inter for Latin, system CJK fallback)
  '--font-sans':
    '"Inter", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", -apple-system, system-ui, sans-serif',
  '--font-mono':
    '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',

  // Typography — weights
  '--font-weight-normal': '400',
  '--font-weight-medium': '500',
  '--font-weight-semibold': '600',
  '--font-weight-bold': '700',

  // Typography — text sizes
  '--font-text-xs-size': '0.75rem',
  '--font-text-sm-size': '0.875rem',
  '--font-text-md-size': '1rem',
  '--font-text-lg-size': '1.125rem',

  // Typography — heading sizes
  '--font-heading-xs-size': '1rem',
  '--font-heading-sm-size': '1.125rem',
  '--font-heading-md-size': '1.25rem',
  '--font-heading-lg-size': '1.5rem',
  '--font-heading-xl-size': '1.875rem',
  '--font-heading-2xl-size': '2.25rem',
  '--font-heading-3xl-size': '3rem',

  // Typography — text line heights
  '--font-text-xs-line-height': '1rem',
  '--font-text-sm-line-height': '1.25rem',
  '--font-text-md-line-height': '1.5rem',
  '--font-text-lg-line-height': '1.75rem',

  // Typography — heading line heights
  '--font-heading-xs-line-height': '1.5rem',
  '--font-heading-sm-line-height': '1.75rem',
  '--font-heading-md-line-height': '1.75rem',
  '--font-heading-lg-line-height': '2rem',
  '--font-heading-xl-line-height': '2.25rem',
  '--font-heading-2xl-line-height': '2.5rem',
  '--font-heading-3xl-line-height': '3.5rem',

  // Border radius
  '--border-radius-xs': '2px',
  '--border-radius-sm': '4px',
  '--border-radius-md': '8px',
  '--border-radius-lg': '12px',
  '--border-radius-xl': '16px',
  '--border-radius-full': '9999px',

  // Border width
  '--border-width-regular': '1px',
};

// Theme-specific color/shadow tokens only.
type ColorTokens = Pick<ThemeTokens, ColorTokenKey>;

// ---------------------------------------------------------------------------
// Light theme — colors & shadows
// ---------------------------------------------------------------------------
// Crane light palette — warm paper neutrals, ink text, TypeScript blue accent
// (#3178c6, TS logo brand blue; source: design/prototype.html tokens, originally
// from the legacy tokens.css).
const lightColorTokens: ColorTokens = {
  // Backgrounds — Notion 浅色：白纸内容 + 暖纸栏架
  '--color-background-primary': '#ffffff',
  '--color-background-secondary': '#f7f7f5',
  '--color-background-tertiary': '#efefed',
  '--color-background-inverse': '#37352f',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#3178c6',
  '--color-background-danger': '#e03e3e',
  '--color-background-success': '#0f7b6c',
  '--color-background-warning': '#d9730d',
  '--color-background-disabled': '#e9e9e7',

  // Text
  '--color-text-primary': '#37352f',
  '--color-text-secondary': '#787774',
  '--color-text-tertiary': '#9b9a97',
  '--color-text-inverse': '#ffffff',
  '--color-text-ghost': '#9b9a97',
  '--color-text-info': '#3178c6',
  '--color-text-danger': '#e03e3e',
  '--color-text-success': '#0f7b6c',
  '--color-text-warning': '#d9730d',
  '--color-text-disabled': '#c3c2c0',

  // Borders
  '--color-border-primary': '#e9e9e7',
  '--color-border-secondary': '#dedede',
  '--color-border-tertiary': '#c9c9c7',
  '--color-border-inverse': '#37352f',
  '--color-border-ghost': 'transparent',
  '--color-border-info': '#3178c6',
  '--color-border-danger': '#e03e3e',
  '--color-border-success': '#0f7b6c',
  '--color-border-warning': '#d9730d',
  '--color-border-disabled': '#e9e9e7',

  // Rings
  '--color-ring-primary': '#dedede',
  '--color-ring-secondary': '#c9c9c7',
  '--color-ring-inverse': '#ffffff',
  '--color-ring-info': '#3178c6',
  '--color-ring-danger': '#e03e3e',
  '--color-ring-success': '#0f7b6c',
  '--color-ring-warning': '#d9730d',

  // Shadows
  '--shadow-hairline': '0 0 0 1px rgba(55, 53, 47, 0.09)',
  '--shadow-sm': '0 1px 2px 0 rgba(55, 53, 47, 0.09)',
  '--shadow-md': '0 4px 6px -1px rgba(55, 53, 47, 0.12), 0 2px 4px -2px rgba(55, 53, 47, 0.12)',
  '--shadow-lg': '0 10px 15px -3px rgba(55, 53, 47, 0.14), 0 4px 6px -4px rgba(55, 53, 47, 0.12)',
};

// ---------------------------------------------------------------------------
// Dark theme — colors & shadows
// ---------------------------------------------------------------------------
// Crane dark palette — ink-black surfaces (chrome darker than content),
// warm gray text, calm green accent (#3fb950，GitHub dark 风格的沉稳绿；
// 第一版 #34d399 在深色底上偏荧光，观感刺眼，降饱和处理).
const darkColorTokens: ColorTokens = {
  // Backgrounds — Notion 深色：内容 #191919，栏架略亮 #202020
  '--color-background-primary': '#191919',
  '--color-background-secondary': '#202020',
  '--color-background-tertiary': '#2f2f2f',
  '--color-background-inverse': '#e6e6e5',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#3fb950',
  '--color-background-danger': '#ff7369',
  '--color-background-success': '#5aa974',
  '--color-background-warning': '#cfae44',
  '--color-background-disabled': '#2f2f2f',

  // Text
  '--color-text-primary': '#e6e6e5',
  '--color-text-secondary': '#9b9b9b',
  '--color-text-tertiary': '#6f6f6f',
  '--color-text-inverse': '#191919',
  '--color-text-ghost': '#6f6f6f',
  '--color-text-info': '#3fb950',
  '--color-text-danger': '#ff7369',
  '--color-text-success': '#5aa974',
  '--color-text-warning': '#cfae44',
  '--color-text-disabled': '#4a4a4a',

  // Borders
  '--color-border-primary': '#2a2a2a',
  '--color-border-secondary': '#373737',
  '--color-border-tertiary': '#444444',
  '--color-border-inverse': '#e6e6e5',
  '--color-border-ghost': 'transparent',
  '--color-border-info': '#3fb950',
  '--color-border-danger': '#ff7369',
  '--color-border-success': '#5aa974',
  '--color-border-warning': '#cfae44',
  '--color-border-disabled': '#2a2a2a',

  // Rings
  '--color-ring-primary': '#373737',
  '--color-ring-secondary': '#2a2a2a',
  '--color-ring-inverse': '#191919',
  '--color-ring-info': '#3fb950',
  '--color-ring-danger': '#ff7369',
  '--color-ring-success': '#5aa974',
  '--color-ring-warning': '#cfae44',

  // Shadows (darker for dark mode)
  '--shadow-hairline': '0 0 0 1px rgba(0, 0, 0, 0.35)',
  '--shadow-sm': '0 1px 2px 0 rgba(0, 0, 0, 0.35)',
  '--shadow-md': '0 4px 6px -1px rgba(0, 0, 0, 0.45), 0 2px 4px -2px rgba(0, 0, 0, 0.35)',
  '--shadow-lg': '0 10px 15px -3px rgba(0, 0, 0, 0.45), 0 4px 6px -4px rgba(0, 0, 0, 0.35)',
};

// ---------------------------------------------------------------------------
// Frosted theme — colors & shadows
// ---------------------------------------------------------------------------
// Crane frosted palette — a medium-dark "milky glass" layer between light and
// dark. Surfaces are translucent slate so the blurred background video
// (components/FrostedBackdrop.tsx) shows through; text stays near-white and
// the accent is a cool sky blue that reads on top of the teal rain footage.
const frostedColorTokens: ColorTokens = {
  // Backgrounds — deliberately light alpha: the shell stacks several panes,
  // so each layer must stay very transparent for the video to read through.
  '--color-background-primary': 'rgba(26, 32, 40, 0.26)',
  '--color-background-secondary': 'rgba(14, 19, 24, 0.05)',
  '--color-background-tertiary': 'rgba(255, 255, 255, 0.10)',
  '--color-background-inverse': '#eef2f7',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#6cb6ff',
  '--color-background-danger': '#ff8f8b',
  '--color-background-success': '#5ccf9a',
  '--color-background-warning': '#e7c26b',
  '--color-background-disabled': 'rgba(255, 255, 255, 0.10)',

  // Text
  '--color-text-primary': '#f1f5fa',
  '--color-text-secondary': '#c2cad6',
  '--color-text-tertiary': '#9aa4b2',
  '--color-text-inverse': '#1c2027',
  '--color-text-ghost': '#9aa4b2',
  '--color-text-info': '#8cc4ff',
  '--color-text-danger': '#ff9f9c',
  '--color-text-success': '#7fdfb4',
  '--color-text-warning': '#efd084',
  '--color-text-disabled': '#6d7786',

  // Borders — translucent white hairlines read as glass edges.
  '--color-border-primary': 'rgba(255, 255, 255, 0.12)',
  '--color-border-secondary': 'rgba(255, 255, 255, 0.16)',
  '--color-border-tertiary': 'rgba(255, 255, 255, 0.22)',
  '--color-border-inverse': '#eef2f7',
  '--color-border-ghost': 'transparent',
  '--color-border-info': '#6cb6ff',
  '--color-border-danger': '#ff8f8b',
  '--color-border-success': '#5ccf9a',
  '--color-border-warning': '#e7c26b',
  '--color-border-disabled': 'rgba(255, 255, 255, 0.10)',

  // Rings
  '--color-ring-primary': 'rgba(255, 255, 255, 0.18)',
  '--color-ring-secondary': 'rgba(255, 255, 255, 0.12)',
  '--color-ring-inverse': '#1c2027',
  '--color-ring-info': '#6cb6ff',
  '--color-ring-danger': '#ff8f8b',
  '--color-ring-success': '#5ccf9a',
  '--color-ring-warning': '#e7c26b',

  // Shadows — soft depth over the moving backdrop.
  '--shadow-hairline': '0 0 0 1px rgba(0, 0, 0, 0.28)',
  '--shadow-sm': '0 1px 2px 0 rgba(0, 0, 0, 0.28)',
  '--shadow-md': '0 4px 6px -1px rgba(0, 0, 0, 0.32), 0 2px 4px -2px rgba(0, 0, 0, 0.28)',
  '--shadow-lg': '0 10px 15px -3px rgba(0, 0, 0, 0.36), 0 4px 6px -4px rgba(0, 0, 0, 0.3)',
};

// ---------------------------------------------------------------------------
// Merged token maps — used by applyThemeTokens() and buildMcpHostStyles()
// ---------------------------------------------------------------------------
export const lightTokens: ThemeTokens = { ...baseTokens, ...lightColorTokens };
export const darkTokens: ThemeTokens = { ...baseTokens, ...darkColorTokens };
export const frostedTokens: ThemeTokens = { ...baseTokens, ...frostedColorTokens };

// ---------------------------------------------------------------------------
// Theme registry — the set of selectable named themes.
// `variant` drives the .dark/.light class and colorScheme for anything outside
// the token system; `tokens` is the map applied to :root. Adding a future theme
// is a single entry here plus its token map above.
// ---------------------------------------------------------------------------
export type ThemeId = 'light' | 'dark' | 'frosted';
export type ThemeVariant = 'light' | 'dark';

interface ThemeDefinition {
  variant: ThemeVariant;
  tokens: ThemeTokens;
}

export const themes: Record<ThemeId, ThemeDefinition> = {
  light: { variant: 'light', tokens: lightTokens },
  dark: { variant: 'dark', tokens: darkTokens },
  frosted: { variant: 'dark', tokens: frostedTokens },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// @font-face rules passed to MCP apps so sandboxed iframes can load host fonts.
// Crane uses the system font stack — no upstream webfont is fetched.
const HOST_FONT_CSS = '';

/**
 * Build the McpUiHostStyles object for MCP apps.
 *
 * Color keys use light-dark() so a single payload resolves correctly against
 * the guest's color-scheme; non-color keys use the theme's own values.
 * css.fonts provides @font-face rules so sandboxed apps can load host fonts.
 */
export function buildMcpHostStyles(themeId: ThemeId = 'light'): McpUiHostStyles {
  const tokens = (themes[themeId] ?? themes.light).tokens;
  const variables: McpUiStyles = {} as McpUiStyles;
  for (const key of Object.keys(lightTokens) as McpUiStyleVariableKey[]) {
    if (key.startsWith('--color-')) {
      variables[key] = `light-dark(${lightTokens[key]}, ${darkTokens[key]})`;
    } else {
      variables[key] = tokens[key];
    }
  }
  return { variables, css: { fonts: HOST_FONT_CSS } };
}

/**
 * Resolve the current theme id for the pre-paint token pass.
 * 优先走同步 IPC 读 settings.json（与 boot-theme.js / ThemeContext 同源），
 * 避免 localStorage 里残留的旧主题键与 Electron 设置不一致时，
 * 首帧 token 与最终主题不同、界面出现深浅跳变。
 */
export function getResolvedTheme(): ThemeId {
  try {
    const bootTheme = window.appConfig?.get?.('BOOT_THEME');
    if (bootTheme === 'light' || bootTheme === 'dark' || bootTheme === 'frosted') return bootTheme;
  } catch {
    // fall through to local heuristics
  }
  const useSystem = localStorage.getItem('use_system_theme') !== 'false';
  if (useSystem) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  const stored = localStorage.getItem('theme');
  return stored === 'dark' || stored === 'frosted' ? stored : 'light';
}

/**
 * Apply a theme's tokens to the document root as CSS custom properties.
 * When called without an argument, resolves the theme from localStorage.
 */
export function applyThemeTokens(theme?: ThemeId): void {
  const resolved = theme ?? getResolvedTheme();
  const { tokens } = themes[resolved] ?? themes.light;
  const root = document.documentElement;
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(key, value);
  }
}
