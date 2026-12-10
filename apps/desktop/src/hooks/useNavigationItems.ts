import { MessageSquarePlus, Shapes, Workflow } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { IntlShape, MessageDescriptor } from 'react-intl';
import { defineMessages } from '../i18n';

export interface NavItem {
  id: string;
  path: string;
  label: string;
  icon: LucideIcon;
}

// 一级导航只有三项：新对话、工作流、更多。
// 后两项各自是一个聚合页（页内 Tab 切换子功能），不是下拉菜单。
const ALL_NAV_ITEMS: NavItem[] = [
  { id: 'home', path: '/', label: 'New Chat', icon: MessageSquarePlus },
  { id: 'workflow', path: '/workflows', label: 'Workflow', icon: Workflow },
  { id: 'more', path: '/more', label: 'More', icon: Shapes },
];

/** 一级入口（设置固定在底部，不在此列）。 */
export const NAV_ITEMS: NavItem[] = ALL_NAV_ITEMS;

/**
 * 归入各聚合页的子页路径。
 * 这些子页仍保留独立路由（deeplink、旧入口、返回导航都依赖它们），
 * 只是侧栏高亮时算作父级的激活态。
 */
export const WORKFLOW_PATHS = ['/workflows', '/recipes', '/schedules'];
export const MORE_PATHS = ['/more', '/skills', '/apps', '/extensions', '/sessions'];

// Translation descriptors. Kept here next to the item list so the two stay in sync.
const navItemMessages = defineMessages({
  home: {
    id: 'navigation.itemHome',
    defaultMessage: 'New Chat',
  },
  workflow: {
    id: 'navigation.itemWorkflow',
    defaultMessage: 'Workflow',
  },
  more: {
    id: 'navigation.itemMore',
    defaultMessage: 'More',
  },
  // 子页标题仍由各自页面渲染，这些 label 只用于面包屑/工具提示等场景。
  recipes: {
    id: 'navigation.itemRecipes',
    defaultMessage: 'Recipes',
  },
  skills: {
    id: 'navigation.itemSkills',
    defaultMessage: 'Skills',
  },
  apps: {
    id: 'navigation.itemApps',
    defaultMessage: 'Apps',
  },
  scheduler: {
    id: 'navigation.itemScheduler',
    defaultMessage: 'Scheduler',
  },
  extensions: {
    id: 'navigation.itemExtensions',
    defaultMessage: 'Extensions',
  },
  sessions: {
    id: 'navigation.itemSessions',
    defaultMessage: 'Session History',
  },
});

const NAV_ITEM_MESSAGES: Record<string, MessageDescriptor> = navItemMessages;

/** Format a NavItem's label using the provided intl instance, falling back to `item.label`. */
export function getNavItemLabel(item: NavItem, intl: IntlShape): string {
  const descriptor = NAV_ITEM_MESSAGES[item.id];
  return descriptor ? intl.formatMessage(descriptor) : item.label;
}
