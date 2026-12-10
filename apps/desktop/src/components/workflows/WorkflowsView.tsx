// 工作流聚合页：把「配方」和「定时任务」放在同一页的两个 Tab 里。
// 子页通过 EmbeddedPageProvider 内嵌，自身不再渲染标题栏。

import { useCallback, useState } from 'react';
import { Clock, FileText } from 'lucide-react';
import { FeaturePage, EmbeddedPageProvider } from '../ui/feature-page';
import { PageTabs, type PageTabItem } from '../ui/page-tabs';
import RecipesView from '../recipes/RecipesView';
import SchedulesView from '../schedule/SchedulesView';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: { id: 'workflowsView.title', defaultMessage: 'Workflow' },
  description: {
    id: 'workflowsView.description',
    defaultMessage:
      'Workflows are reusable task templates; a schedule gives a workflow a run time. Author workflows here and manage when they run.',
  },
  tabWorkflows: { id: 'workflowsView.tabWorkflows', defaultMessage: 'Workflows' },
  tabSchedules: { id: 'workflowsView.tabSchedules', defaultMessage: 'Schedules' },
});

export type WorkflowTab = 'recipes' | 'schedules';

export default function WorkflowsView({ initialTab }: { initialTab?: WorkflowTab }) {
  const intl = useIntl();
  const [tab, setTab] = useState<WorkflowTab>(initialTab ?? 'recipes');

  const tabs: PageTabItem[] = [
    { id: 'recipes', label: intl.formatMessage(i18n.tabWorkflows), icon: FileText },
    { id: 'schedules', label: intl.formatMessage(i18n.tabSchedules), icon: Clock },
  ];

  const handleTabChange = useCallback((id: string) => {
    setTab(id === 'schedules' ? 'schedules' : 'recipes');
  }, []);

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.title)}
      description={intl.formatMessage(i18n.description)}
      toolbar={<PageTabs items={tabs} value={tab} onChange={handleTabChange} />}
    >
      <EmbeddedPageProvider>
        {tab === 'recipes' ? <RecipesView /> : <SchedulesView />}
      </EmbeddedPageProvider>
    </FeaturePage>
  );
}
