import { useState, useEffect } from 'react';
import kebabCase from 'lodash/kebabCase';
import {
  BarChart3,
  Blocks,
  Bot,
  Calendar,
  ClipboardList,
  FileCode2,
  FileSearch,
  GraduationCap,
  ListTodo,
  MonitorSmartphone,
  PackageOpen,
  Sparkles,
  StickyNote,
  Wand2,
  type LucideIcon,
} from 'lucide-react';
import { Switch } from '../../../ui/switch';
import { Gear } from '../../../icons';
import { FixedExtensionEntry } from '../../../ConfigContext';
import { getSubtitle, getFriendlyTitle } from './ExtensionList';
import { Card, CardHeader, CardTitle, CardContent, CardAction } from '../../../ui/card';
import { defineMessages, useIntl } from '../../../../i18n';
import { cn } from '../../../../utils';

const i18n = defineMessages({
  configureExtension: {
    id: 'extensionItem.configureExtension',
    defaultMessage: 'Configure {name} Extension',
  },
  toggleExtension: {
    id: 'extensionItem.toggleExtension',
    defaultMessage: 'Toggle {name} extension On or Off',
  },
});

/**
 * 内置扩展的全色底图标：按扩展名映射到 lucide 图标 + 品牌感色块。
 * key 与 ExtensionList 的 normalizeExtensionName 一致（小写去空格）。
 * 未命中的扩展回退为品牌蓝的通用积木图标。
 */
const BUILTIN_ICONS: Record<string, { icon: LucideIcon; className: string }> = {
  analyze: { icon: FileSearch, className: 'bg-background-info' },
  apps: { icon: PackageOpen, className: 'bg-[#8b5cf6]' },
  autovisualiser: { icon: Wand2, className: 'bg-[#d946ef]' },
  chatrecall: { icon: Sparkles, className: 'bg-[#f59e0b]' },
  code_execution: { icon: FileCode2, className: 'bg-[#0891b2]' },
  computercontroller: { icon: MonitorSmartphone, className: 'bg-[#65a30d]' },
  developer: { icon: FileCode2, className: 'bg-background-info' },
  extensionmanager: { icon: Blocks, className: 'bg-[#64748b]' },
  hxmodules: { icon: Blocks, className: 'bg-[#475569]' },
  memory: { icon: StickyNote, className: 'bg-[#e11d48]' },
  scheduler: { icon: Calendar, className: 'bg-[#7c3aed]' },
  summon: { icon: Bot, className: 'bg-[#059669]' },
  summarize: { icon: BarChart3, className: 'bg-[#ca8a04]' },
  todo: { icon: ListTodo, className: 'bg-[#2563eb]' },
  tom: { icon: ClipboardList, className: 'bg-[#db2777]' },
  tutorial: { icon: GraduationCap, className: 'bg-[#ea580c]' },
};

const FALLBACK_ICON = { icon: Blocks, className: 'bg-background-info' };

function getExtensionIcon(extension: FixedExtensionEntry) {
  const normalized = extension.name.toLowerCase().replace(/\s+/g, '');
  return BUILTIN_ICONS[normalized] ?? FALLBACK_ICON;
}

interface ExtensionItemProps {
  extension: FixedExtensionEntry;
  onToggle: (extension: FixedExtensionEntry) => Promise<boolean | void> | void;
  onConfigure: (extension: FixedExtensionEntry) => void;
  isStatic?: boolean; // to not allow users to edit configuration
}

export default function ExtensionItem({
  extension,
  onToggle,
  onConfigure,
  isStatic,
}: ExtensionItemProps) {
  const intl = useIntl();
  const { icon: Icon, className: iconTileClass } = getExtensionIcon(extension);
  // Add local state to track the visual toggle state
  const [visuallyEnabled, setVisuallyEnabled] = useState(extension.enabled);
  // Track if we're in the process of toggling
  const [isToggling, setIsToggling] = useState(false);

  const handleToggle = async (ext: FixedExtensionEntry) => {
    // Prevent multiple toggles while one is in progress
    if (isToggling) return;

    setIsToggling(true);

    // Immediately update visual state
    const newState = !ext.enabled;
    setVisuallyEnabled(newState);

    try {
      // Call the actual toggle function that performs the async operation
      await onToggle(ext);
      // Success case is handled by the useEffect below when extension.enabled changes
    } catch {
      // If there was an error, revert the visual state
      setVisuallyEnabled(!newState);
    } finally {
      setIsToggling(false);
    }
  };

  // Update visual state when the actual extension state changes
  useEffect(() => {
    if (!isToggling) {
      setVisuallyEnabled(extension.enabled);
    }
  }, [extension.enabled, isToggling]);

  const renderSubtitle = () => {
    const { description, command } = getSubtitle(extension, intl);
    return (
      <>
        {description && <span>{description}</span>}
        {/* 启动命令等长路径不再平铺在卡片上；完整配置可点齿轮查看。 */}
        {command && (
          <span className="sr-only" title={command}>
            {command}
          </span>
        )}
      </>
    );
  };

  // Bundled extensions and builtins are not editable
  // Over time we can take the first part of the conditional away as people have bundled: true in their config.yaml entries

  // allow configuration editing if extension is not a builtin/bundled extension AND isStatic = false
  const editable =
    !(extension.type === 'builtin' || ('bundled' in extension && extension.bundled)) && !isStatic;

  return (
    <Card
      id={`extension-${kebabCase(extension.name)}`}
      className="transition-all duration-200 overflow-hidden"
    >
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2.5 text-sm font-medium text-text-primary">
          <span
            className={cn(
              'grid size-7 shrink-0 place-items-center rounded-lg text-text-inverse',
              iconTileClass
            )}
          >
            <Icon className="size-4" strokeWidth={2} />
          </span>
          <span className="truncate">{getFriendlyTitle(extension, intl)}</span>
        </CardTitle>

        <CardAction>
          <div className="flex items-center justify-end gap-2">
            {editable && (
              <button
                className="text-text-secondary hover:text-text-primary"
                aria-label={intl.formatMessage(i18n.configureExtension, {
                  name: getFriendlyTitle(extension, intl),
                })}
                onClick={() => onConfigure(extension)}
              >
                <Gear className="w-4 h-4" />
              </button>
            )}
            <Switch
              checked={visuallyEnabled}
              onCheckedChange={() => handleToggle(extension)}
              disabled={isToggling}
              variant="mono"
              aria-label={intl.formatMessage(i18n.toggleExtension, {
                name: getFriendlyTitle(extension, intl),
              })}
            />
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="px-4 overflow-hidden text-sm break-words text-text-secondary">
        {renderSubtitle()}
      </CardContent>
    </Card>
  );
}
