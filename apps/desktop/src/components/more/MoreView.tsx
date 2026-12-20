// 更多聚合页：技能 / 应用 / 扩展 / 会话历史 四个 Tab。
// 前三者是 FeaturePage 页面，直接内嵌；会话历史自带滚动容器，用 bodyOverflow=hidden 交接。

import { useCallback, useEffect, useState } from 'react';
import { AppWindow, History, Puzzle, Store, Zap } from 'lucide-react';
import { FeaturePage, EmbeddedPageProvider } from '../ui/feature-page';
import { PageTabs, type PageTabItem } from '../ui/page-tabs';
import SkillsView from '../skills/SkillsView';
import AppsView from '../apps/AppsView';
import ExtensionsView from '../extensions/ExtensionsView';
import MarketplaceView from '../marketplace/MarketplaceView';
import SessionListView from '../sessions/SessionListView';
import { useConfig } from '../ConfigContext';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: { id: 'moreView.title', defaultMessage: 'More' },
  description: {
    id: 'moreView.description',
    defaultMessage:
      'Skills, apps, extensions and past sessions. Skills are prompt documents; extensions add MCP tools.',
  },
  tabSkills: { id: 'moreView.tabSkills', defaultMessage: 'Skills' },
  tabApps: { id: 'moreView.tabApps', defaultMessage: 'Apps' },
  tabExtensions: { id: 'moreView.tabExtensions', defaultMessage: 'Extensions' },
  tabMarketplace: { id: 'moreView.tabMarketplace', defaultMessage: 'Marketplace' },
  tabSessions: { id: 'moreView.tabSessions', defaultMessage: 'Session History' },
});

export type MoreTab = 'skills' | 'apps' | 'extensions' | 'marketplace' | 'sessions';

const VALID_TABS: MoreTab[] = ['skills', 'apps', 'extensions', 'marketplace', 'sessions'];

function asTab(value: string | undefined): MoreTab {
  return VALID_TABS.includes(value as MoreTab) ? (value as MoreTab) : 'skills';
}

export default function MoreView({
  initialTab,
  onSelectSession,
}: {
  initialTab?: MoreTab;
  onSelectSession: (sessionId: string) => void;
}) {
  const intl = useIntl();
  const { extensionsList } = useConfig();
  const appsEnabled = !!extensionsList.find((ext) => ext.name === 'apps')?.enabled;
  const [tab, setTab] = useState<MoreTab>(asTab(initialTab));

  const tabs: PageTabItem[] = [
    { id: 'skills', label: intl.formatMessage(i18n.tabSkills), icon: Zap },
    { id: 'apps', label: intl.formatMessage(i18n.tabApps), icon: AppWindow },
    { id: 'extensions', label: intl.formatMessage(i18n.tabExtensions), icon: Puzzle },
    { id: 'marketplace', label: intl.formatMessage(i18n.tabMarketplace), icon: Store },
    { id: 'sessions', label: intl.formatMessage(i18n.tabSessions), icon: History },
  ];

  const handleTabChange = useCallback((id: string) => setTab(asTab(id)), []);

  // Keep visited tabs mounted (hidden) so switching back is instant and the
  // views' fetched data survives the round trip.
  const [mountedTabs, setMountedTabs] = useState<Record<MoreTab, boolean>>({
    [tab]: true,
  } as Record<MoreTab, boolean>);
  useEffect(() => {
    setMountedTabs((mounted) => {
      if (mounted[tab]) return mounted;
      return { ...mounted, [tab]: true };
    });
  }, [tab]);

  // Apps 扩展停用时不展示该 Tab（应用能力由该扩展提供）。
  const availableTabs = tabs.filter((item) => item.id !== 'apps' || appsEnabled);

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.title)}
      description={intl.formatMessage(i18n.description)}
      toolbar={<PageTabs items={availableTabs} value={tab} onChange={handleTabChange} />}
      bodyOverflow={tab === 'sessions' ? 'hidden' : 'auto'}
    >
      <EmbeddedPageProvider>
        <div style={{ display: tab === 'skills' ? undefined : 'none' }}>
          {mountedTabs.skills ? <SkillsView /> : null}
        </div>
        <div style={{ display: tab === 'apps' && appsEnabled ? undefined : 'none' }}>
          {mountedTabs.apps && appsEnabled ? <AppsView /> : null}
        </div>
        <div style={{ display: tab === 'extensions' ? undefined : 'none' }}>
          {mountedTabs.extensions ? (
            <ExtensionsView onClose={() => undefined} setView={() => undefined} viewOptions={{}} />
          ) : null}
        </div>
        <div style={{ display: tab === 'marketplace' ? undefined : 'none' }}>
          {mountedTabs.marketplace ? <MarketplaceView /> : null}
        </div>
      </EmbeddedPageProvider>
      <div style={{ display: tab === 'sessions' ? undefined : 'none' }}>
        {mountedTabs.sessions ? (
          <SessionListView embedded onSelectSession={onSelectSession} />
        ) : null}
      </div>
    </FeaturePage>
  );
}
