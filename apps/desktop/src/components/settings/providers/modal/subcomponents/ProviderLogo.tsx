import type { IconType } from 'react-icons';
import {
  SiClaude,
  SiClaudecode,
  SiCursor,
  SiDeepseek,
  SiGithubcopilot,
  SiGooglegemini,
  SiHuggingface,
  SiLmstudio,
  SiMeta,
  SiMistralai,
  SiMoonshotai,
  SiOllama,
  SiOpencode,
  SiPerplexity,
  SiQwen,
  SiVercel,
  SiWindsurf,
} from 'react-icons/si';

import OpenAILogo from './icons/openai@3x.png';
import AnthropicLogo from './icons/anthropic@3x.png';
import GoogleLogo from './icons/google@3x.png';
import GroqLogo from './icons/groq@3x.png';
import OllamaLogo from './icons/ollama@3x.png';
import DatabricksLogo from './icons/databricks@3x.png';
import OpenRouterLogo from './icons/openrouter@3x.png';
import SnowflakeLogo from './icons/snowflake@3x.png';
import XaiLogo from './icons/xai@3x.png';
import MiniMaxLogo from './icons/minimax@3x.png';
import TanzuLogo from './icons/tanzu@3x.png';
import AzureFoundryLogo from './icons/azure_foundry@3x.png';
import DefaultLogo from './icons/default@3x.png';
import CraneGlyph from '../../../../../images/glyph.svg';
import { defineMessages, useIntl } from '../../../../../i18n';

const i18n = defineMessages({
  logoAlt: {
    id: 'providerLogo.alt',
    defaultMessage: '{providerName} logo',
  },
});

/** 位图 logo：现有品牌继续用官方位图，视觉最准。 */
const providerLogos: Record<string, string> = {
  openai: OpenAILogo,
  anthropic: AnthropicLogo,
  google: GoogleLogo,
  groq: GroqLogo,
  ollama: OllamaLogo,
  databricks: DatabricksLogo,
  openrouter: OpenRouterLogo,
  snowflake: SnowflakeLogo,
  xai: XaiLogo,
  minimax: MiniMaxLogo,
  tanzu_ai: TanzuLogo,
  azure_foundry: AzureFoundryLogo,
  // Codex CLI 走 OpenAI 品牌，但 provider id 不同。
  'codex-acp': OpenAILogo,
  'openai-codex': OpenAILogo,
  default: DefaultLogo,
};

/**
 * 矢量品牌图标：接入 react-icons 的 Simple Icons 集合（开源、随包，无需新增依赖），
 * 覆盖没有官方位图的内置 provider。图标为单色，跟随主题前景色。
 */
const providerIconComponents: Record<string, IconType | undefined> = {
  'claude-code': SiClaudecode,
  'claude-acp': SiClaude,
  'cursor-agent': SiCursor,
  'gemini-cli': SiGooglegemini,
  deepseek: SiDeepseek,
  mistral: SiMistralai,
  opencode_go: SiOpencode,
  opencode_zen: SiOpencode,
  'opencode-go': SiOpencode,
  'opencode-zen': SiOpencode,
  llama_swap: SiMeta,
  lmstudio: SiLmstudio,
  ollama_cloud: SiOllama,
  qwen: SiQwen,
  moonshot: SiMoonshotai,
  'kimi-code': SiMoonshotai,
  kimi_code: SiMoonshotai,
  perplexity: SiPerplexity,
  'github-copilot': SiGithubcopilot,
  copilot: SiGithubcopilot,
  windsurf: SiWindsurf,
  vercel: SiVercel,
  'vercel-ai-gateway': SiVercel,
  huggingface: SiHuggingface,
  muse_code: SiMeta,
};

type BrandKind = { kind: 'image'; src: string; invert?: boolean } | { kind: 'icon'; Icon: IconType };

/** 供应商 id 兜底映射：id 命中前先做小写归一。 */
function brandById(id: string): BrandKind | null {
  const key = id.toLowerCase();
  if (providerLogos[key] && key !== 'default') {
    return { kind: 'image', src: providerLogos[key], invert: key === 'xai' };
  }
  const Icon = providerIconComponents[key];
  if (Icon) return { kind: 'icon', Icon };
  return null;
}

/**
 * 显示名关键词兜底：有些 provider 的 id 是随机串（例如账号网关），
 * 但显示名带有明确品牌字样，按关键词给出图标。
 */
function brandByDisplayName(name: string): BrandKind | null {
  const n = name.toLowerCase();
  if (n.includes('crane')) return { kind: 'image', src: CraneGlyph };
  if (n.includes('claude')) return { kind: 'icon', Icon: SiClaudecode };
  if (n.includes('codex') || n.includes('openai')) return { kind: 'image', src: OpenAILogo };
  if (n.includes('gemini') || n.includes('google')) return { kind: 'icon', Icon: SiGooglegemini };
  if (n.includes('cursor')) return { kind: 'icon', Icon: SiCursor };
  if (n.includes('llama')) return { kind: 'icon', Icon: SiMeta };
  if (n.includes('ollama')) return { kind: 'icon', Icon: SiOllama };
  if (n.includes('deepseek')) return { kind: 'icon', Icon: SiDeepseek };
  if (n.includes('qwen')) return { kind: 'icon', Icon: SiQwen };
  if (n.includes('mistral')) return { kind: 'icon', Icon: SiMistralai };
  if (n.includes('groq')) return { kind: 'image', src: GroqLogo };
  return null;
}

interface ProviderLogoProps {
  providerName: string;
  /** provider 的展示名，用于 id 匹配不到时按品牌关键词兜底。 */
  displayName?: string;
  /** 紧凑尺寸（卡片行内）：28px 圆底，替代弹窗用的 48px。 */
  compact?: boolean;
}

export default function ProviderLogo({
  providerName,
  displayName,
  compact = false,
}: ProviderLogoProps) {
  const intl = useIntl();
  const brand =
    brandById(providerName) ??
    (displayName ? brandByDisplayName(displayName) : null) ?? {
      kind: 'image' as const,
      src: DefaultLogo,
    };

  const circleClass = compact ? 'size-7' : 'w-12 h-12';

  if (brand.kind === 'icon') {
    const { Icon } = brand;
    const iconSize = compact ? 'size-4' : 'size-7';
    return (
      <div className={`shrink-0 ${compact ? '' : 'flex justify-center mb-2'}`}>
        <div
          className={`${circleClass} flex items-center justify-center overflow-hidden rounded-full bg-background-tertiary text-text-primary`}
        >
          <Icon className={iconSize} aria-hidden="true" />
        </div>
      </div>
    );
  }

  const invert = brand.invert ?? false;
  const imageStyle = invert ? { filter: 'invert(1)', opacity: 0.9 } : {};
  const imageClassName = invert
    ? compact
      ? 'w-5 h-5 object-contain'
      : 'w-8 h-8 object-contain'
    : compact
      ? 'w-6 h-6 object-contain'
      : 'w-16 h-16 object-contain';

  return (
    <div className={`shrink-0 ${compact ? '' : 'flex justify-center mb-2'}`}>
      <div
        className={`${circleClass} flex items-center justify-center overflow-hidden rounded-full bg-black`}
      >
        <img
          src={brand.src}
          alt={intl.formatMessage(i18n.logoAlt, { providerName: displayName ?? providerName })}
          className={imageClassName}
          style={imageStyle}
        />
      </div>
    </div>
  );
}
