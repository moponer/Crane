/**
 * Theme tokens — the single source of truth for all MCP semantic token values.
 *
 * Every key in McpUiStyleVariableKey must be present in both lightTokens and
 * darkTokens. The TypeScript compiler enforces this: if the SDK adds a new key,
 * the build breaks until both maps are updated.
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
// Crane light palette — warm paper neutrals, ink text, Notion blue accent
// (source: design/prototype.html tokens, originally from the legacy tokens.css).
const lightColorTokens: ColorTokens = {
  // Backgrounds — Notion 浅色：白纸内容 + 暖纸栏架
  '--color-background-primary': '#ffffff',
  '--color-background-secondary': '#f7f7f5',
  '--color-background-tertiary': '#efefed',
  '--color-background-inverse': '#37352f',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#2383e2',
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
  '--color-text-info': '#2383e2',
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
  '--color-border-info': '#2383e2',
  '--color-border-danger': '#e03e3e',
  '--color-border-success': '#0f7b6c',
  '--color-border-warning': '#d9730d',
  '--color-border-disabled': '#e9e9e7',

  // Rings
  '--color-ring-primary': '#dedede',
  '--color-ring-secondary': '#c9c9c7',
  '--color-ring-inverse': '#ffffff',
  '--color-ring-info': '#2383e2',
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
// warm gray text, lighter Notion blue accent (same source as the light palette).
const darkColorTokens: ColorTokens = {
  // Backgrounds — Notion 深色：内容 #191919，栏架略亮 #202020
  '--color-background-primary': '#191919',
  '--color-background-secondary': '#202020',
  '--color-background-tertiary': '#2f2f2f',
  '--color-background-inverse': '#e6e6e5',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#529cca',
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
  '--color-text-info': '#529cca',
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
  '--color-border-info': '#529cca',
  '--color-border-danger': '#ff7369',
  '--color-border-success': '#5aa974',
  '--color-border-warning': '#cfae44',
  '--color-border-disabled': '#2a2a2a',

  // Rings
  '--color-ring-primary': '#373737',
  '--color-ring-secondary': '#2a2a2a',
  '--color-ring-inverse': '#191919',
  '--color-ring-info': '#529cca',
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
// Aura theme — colors & shadows (dark variant)
// Ported from OpenChamber's Aura preset: purple-black surfaces, purple accent,
// mint/peach/cyan/coral status colors, monospace typography.
// ---------------------------------------------------------------------------
const auraColorTokens: ColorTokens = {
  // Backgrounds
  '--color-background-primary': '#15141b',
  '--color-background-secondary': '#1a1921',
  '--color-background-tertiary': '#201e2b',
  '--color-background-inverse': '#a277ff',
  '--color-background-ghost': 'transparent',
  '--color-background-info': '#82e2ff',
  '--color-background-danger': '#ff6767',
  '--color-background-success': '#61ffca',
  '--color-background-warning': '#ffca85',
  '--color-background-disabled': '#25232f',

  // Text
  '--color-text-primary': '#edecee',
  '--color-text-secondary': '#8a8282',
  '--color-text-tertiary': '#6d6d6d',
  '--color-text-inverse': '#15141b',
  '--color-text-ghost': '#8a8282',
  '--color-text-info': '#82e2ff',
  '--color-text-danger': '#ff6767',
  '--color-text-success': '#61ffca',
  '--color-text-warning': '#ffca85',
  '--color-text-disabled': '#525b68',

  // Borders
  '--color-border-primary': '#2d2b38',
  '--color-border-secondary': '#47415a',
  '--color-border-tertiary': '#4e496c',
  '--color-border-inverse': '#edecee',
  '--color-border-ghost': 'transparent',
  '--color-border-info': '#82e2ff',
  '--color-border-danger': '#ff6767',
  '--color-border-success': '#61ffca',
  '--color-border-warning': '#ffca85',
  '--color-border-disabled': '#2d2b38',

  // Rings
  '--color-ring-primary': '#47415a',
  '--color-ring-secondary': '#2d2b38',
  '--color-ring-inverse': '#15141b',
  '--color-ring-info': '#82e2ff',
  '--color-ring-danger': '#ff6767',
  '--color-ring-success': '#61ffca',
  '--color-ring-warning': '#ffca85',

  // Shadows (dark)
  '--shadow-hairline': '0 0 0 1px rgba(0, 0, 0, 0.2)',
  '--shadow-sm': '0 1px 2px 0 rgba(0, 0, 0, 0.2)',
  '--shadow-md': '0 4px 6px -1px rgba(0, 0, 0, 0.3), 0 2px 4px -2px rgba(0, 0, 0, 0.2)',
  '--shadow-lg': '0 10px 15px -3px rgba(0, 0, 0, 0.3), 0 4px 6px -4px rgba(0, 0, 0, 0.2)',
};

// Aura is monospace-first — override the shared sans family.
const auraFontTokens: Partial<Pick<ThemeTokens, BaseTokenKey>> = {
  '--font-sans': 'ui-monospace, "SFMono-Regular", "Menlo", "Cascadia Mono", "Segoe UI Mono", monospace',
  '--font-mono': 'ui-monospace, "SFMono-Regular", "Menlo", "Cascadia Mono", "Segoe UI Mono", monospace',
};

// ---------------------------------------------------------------------------
// Merged token maps — used by applyThemeTokens() and buildMcpHostStyles()
// ---------------------------------------------------------------------------
export const lightTokens: ThemeTokens = { ...baseTokens, ...lightColorTokens };
export const darkTokens: ThemeTokens = { ...baseTokens, ...darkColorTokens };
export const auraTokens: ThemeTokens = { ...baseTokens, ...auraFontTokens, ...auraColorTokens };

// ---------------------------------------------------------------------------
// Theme registry — the set of selectable named themes.
// `variant` drives the .dark/.light class and colorScheme for anything outside
// the token system; `tokens` is the map applied to :root. Adding a future theme
// is a single entry here plus its token map above.
// ---------------------------------------------------------------------------
export type ThemeId = 'light' | 'dark' | 'aura';
export type ThemeVariant = 'light' | 'dark';

interface ThemeDefinition {
  variant: ThemeVariant;
  tokens: ThemeTokens;
}

export const themes: Record<ThemeId, ThemeDefinition> = {
  light: { variant: 'light', tokens: lightTokens },
  dark: { variant: 'dark', tokens: darkTokens },
  aura: { variant: 'dark', tokens: auraTokens },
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
 * For the built-in light/dark pair, color keys use light-dark() so a single
 * payload resolves correctly against the guest's color-scheme. Custom themes
 * (e.g. aura) share a variant with dark but carry their own palette and fonts,
 * so light-dark() can't express them — emit that theme's concrete token values
 * instead. Non-color keys always use the theme's own values so overrides like
 * Aura's monospace font family reach the guest.
 * css.fonts provides @font-face rules so sandboxed apps can load host fonts.
 */
export function buildMcpHostStyles(themeId: ThemeId = 'light'): McpUiHostStyles {
  const tokens = (themes[themeId] ?? themes.light).tokens;
  const isBuiltinVariant = themeId === 'light' || themeId === 'dark';
  const variables: McpUiStyles = {} as McpUiStyles;
  for (const key of Object.keys(lightTokens) as McpUiStyleVariableKey[]) {
    if (key.startsWith('--color-') && isBuiltinVariant) {
      variables[key] = `light-dark(${lightTokens[key]}, ${darkTokens[key]})`;
    } else {
      variables[key] = tokens[key];
    }
  }
  return { variables, css: { fonts: HOST_FONT_CSS } };
}

/**
 * Resolve the current theme id from localStorage / system preference.
 * Best-effort pre-paint resolution; the authoritative preference lives in the
 * Electron settings store and is applied by ThemeContext once loaded.
 */
export function getResolvedTheme(): ThemeId {
  const useSystem = localStorage.getItem('use_system_theme') !== 'false';
  if (useSystem) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  const stored = localStorage.getItem('theme');
  if (stored === 'aura') return 'aura';
  return stored === 'dark' ? 'dark' : 'light';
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
