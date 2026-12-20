import { useState, useEffect, useMemo, useCallback } from 'react';
import { AlertCircle, Zap } from 'lucide-react';
import { FeaturePage } from '../ui/feature-page';
import { ListRow } from '../ui/list-row';
import { Badge } from '../ui/badge';
import { EmptyState, ErrorState, LoadingState } from '../ui/state';
import { Switch } from '../ui/switch';
import { errorMessage } from '../../utils/conversionUtils';
import { getInitialWorkingDir } from '../../utils/workingDir';
import { stripWindowsExtendedPath } from '../../utils/pathUtils';
import { defineMessages, useIntl } from '../../i18n';
import { SearchView } from '../conversation/SearchView';
import { getSearchShortcutText } from '../../utils/keyboardShortcuts';
import { listSkillSources, peekSkillSources } from '../../acp/sources';
import type { SourceEntry } from '@aaif/goose-acp-client';

const i18n = defineMessages({
  errorLoadingSkills: { id: 'skillsView.errorLoadingSkills', defaultMessage: 'Error Loading Skills' },
  tryAgain: { id: 'skillsView.tryAgain', defaultMessage: 'Try Again' },
  noSkillsInstalled: { id: 'skillsView.noSkillsInstalled', defaultMessage: 'No skills installed' },
  noSkillsDescription: {
    id: 'skillsView.noSkillsDescription',
    defaultMessage:
      'Skills are loaded from SKILL.md files in ~/.config/agents/skills/, .crane/skills/, or other supported directories (legacy .goose/skills/ is still read).',
  },
  noMatchingSkills: { id: 'skillsView.noMatchingSkills', defaultMessage: 'No matching skills found' },
  adjustSearchTerms: { id: 'skillsView.adjustSearchTerms', defaultMessage: 'Try adjusting your search terms' },
  skillsTitle: { id: 'skillsView.skillsTitle', defaultMessage: 'Skills' },
  skillsDescription: {
    id: 'skillsView.skillsDescription',
    defaultMessage: 'View installed skills that extend Crane capabilities. {shortcut} to search.',
  },
  searchSkillsPlaceholder: { id: 'skillsView.searchSkillsPlaceholder', defaultMessage: 'Search skills...' },
  loadingSkills: { id: 'skillsView.loadingSkills', defaultMessage: 'Loading skills...' },
  groupBuiltin: { id: 'skillsView.groupBuiltin', defaultMessage: 'Built-in' },
  groupGlobal: { id: 'skillsView.groupGlobal', defaultMessage: 'Global' },
  groupProject: { id: 'skillsView.groupProject', defaultMessage: 'Project' },
  scopeBuiltin: { id: 'skillsView.scopeBuiltin', defaultMessage: 'Built-in' },
  scopeGlobal: { id: 'skillsView.scopeGlobal', defaultMessage: 'Global' },
  scopeProject: { id: 'skillsView.scopeProject', defaultMessage: 'Project' },
  groupDisabled: { id: 'skillsView.groupDisabled', defaultMessage: 'Disabled' },
  disableSkill: { id: 'skillsView.disableSkill', defaultMessage: 'Disable skill' },
  enableSkill: { id: 'skillsView.enableSkill', defaultMessage: 'Enable skill' },
});

/** 首字母图标的身份色（数据自带色，不随主题切换）。 */
const AVATAR_COLORS = ['#5b8def', '#2f9e8f', '#c27c2c', '#8d6bb8', '#3f8f4f', '#b4557a'];

function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function SkillAvatar({ name }: { name: string }) {
  const color = colorFor(name);
  const letter = name.replace(/^[^a-zA-Z0-9\u4e00-\u9fff]+/, '').charAt(0).toUpperCase() || 'S';
  return (
    <span
      aria-hidden="true"
      className="grid size-8 place-items-center rounded-md text-xs font-semibold"
      style={{ backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`, color }}
    >
      {letter}
    </span>
  );
}

type GroupKey = 'builtin' | 'global' | 'project';

/**
 * 路径太长会撑爆行宽：只保留末两段（如 `skills/bailian-cli`），
 * 完整路径仍放在 title 里供悬停查看。
 */
function shortPath(rawPath: string): string {
  const cleaned = stripWindowsExtendedPath(rawPath).replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? cleaned : `…/${parts.slice(-2).join('/')}`;
}

function groupOf(skill: SourceEntry): GroupKey {
  if (skill.type === 'builtinSkill') return 'builtin';
  return skill.global ? 'global' : 'project';
}

export default function SkillsView() {
  const intl = useIntl();
  const [skills, setSkills] = useState<SourceEntry[]>([]);
  const [disabledSkills, setDisabledSkills] = useState<
    Array<{ name: string; description: string; global: boolean; dir: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  const filteredSkills = useMemo(() => {
    if (!searchTerm) return skills;
    const q = searchTerm.toLowerCase();
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(q) ||
        (skill.description ?? '').toLowerCase().includes(q)
    );
  }, [skills, searchTerm]);

  const filteredDisabled = useMemo(() => {
    if (!searchTerm) return disabledSkills;
    const q = searchTerm.toLowerCase();
    return disabledSkills.filter(
      (record) =>
        record.name.toLowerCase().includes(q) ||
        (record.description ?? '').toLowerCase().includes(q)
    );
  }, [disabledSkills, searchTerm]);

  const loadSkills = useCallback(async (options: { refresh?: boolean } = {}) => {
    try {
      const cached = options.refresh ? undefined : peekSkillSources(getInitialWorkingDir());
      if (cached) {
        // Paint the cached list immediately, then revalidate below.
        setSkills(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      const [sources, disabled] = await Promise.all([
        listSkillSources(getInitialWorkingDir(), options),
        window.electron.skills.listDisabled(),
      ]);
      setSkills(sources);
      setDisabledSkills(disabled);
    } catch (err) {
      setError(errorMessage(err, 'Failed to load skills'));
    } finally {
      setLoading(false);
    }
  }, []);

  const setSkillEnabled = useCallback(
    async (
      skillPath: string,
      enabled: boolean,
      meta?: { name: string; description: string; global: boolean }
    ) => {
      try {
        await window.electron.skills.setEnabled(skillPath, enabled, meta);
        await loadSkills({ refresh: true });
      } catch (err) {
        setError(errorMessage(err, 'Failed to update skill'));
      }
    },
    [loadSkills]
  );

  useEffect(() => {
    loadSkills();
  }, [loadSkills]);

  const groups = useMemo(() => {
    const order: GroupKey[] = ['project', 'global', 'builtin'];
    return order
      .map((key) => ({
        key,
        label:
          key === 'builtin'
            ? intl.formatMessage(i18n.groupBuiltin)
            : key === 'global'
              ? intl.formatMessage(i18n.groupGlobal)
              : intl.formatMessage(i18n.groupProject),
        items: filteredSkills.filter((skill) => groupOf(skill) === key),
      }))
      .filter((group) => group.items.length > 0);
  }, [filteredSkills, intl]);

  const renderContent = () => {
    if (loading)
      return (
        <LoadingState variant="spinner" label={intl.formatMessage(i18n.loadingSkills)} />
      );

    if (error) {
      return (
        <ErrorState
          message={error}
          onRetry={loadSkills}
          retryLabel={intl.formatMessage(i18n.tryAgain)}
        />
      );
    }

    if (skills.length === 0) {
      return (
        <EmptyState
          icon={<Zap className="size-5" />}
          title={intl.formatMessage(i18n.noSkillsInstalled)}
          description={intl.formatMessage(i18n.noSkillsDescription)}
        />
      );
    }

    if (filteredSkills.length === 0) {
      return (
        <EmptyState
          icon={<AlertCircle className="size-5" />}
          title={intl.formatMessage(i18n.noMatchingSkills)}
          description={intl.formatMessage(i18n.adjustSearchTerms)}
        />
      );
    }

    return (
      <div className="flex flex-col gap-6 pb-6">
        {groups.map((group) => (
          <section key={group.key}>
            <div className="mb-1.5 flex items-center gap-2 px-3">
              <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-text-tertiary">
                {group.label}
              </h2>
              <span className="text-xs text-text-tertiary">{group.items.length}</span>
            </div>
            <div className="flex flex-col gap-1">
              {group.items.map((skill) => (
                <ListRow
                  key={`${skill.path}-${skill.name}`}
                  className="border border-border-primary bg-background-primary hover:border-border-secondary"
                  icon={<SkillAvatar name={skill.name} />}
                  title={skill.name}
                  subtitle={skill.description || '—'}
                  badges={
                    <Badge tone="neutral">
                      {group.key === 'builtin'
                        ? intl.formatMessage(i18n.scopeBuiltin)
                        : group.key === 'global'
                          ? intl.formatMessage(i18n.scopeGlobal)
                          : intl.formatMessage(i18n.scopeProject)}
                    </Badge>
                  }
                  meta={
                    <span className="truncate" title={stripWindowsExtendedPath(skill.path)}>
                      {shortPath(skill.path)}
                    </span>
                  }
                  showActions="always"
                  actions={
                    <Switch
                      checked
                      aria-label={`${intl.formatMessage(i18n.disableSkill)} ${skill.name}`}
                      onCheckedChange={() =>
                        void setSkillEnabled(skill.path, false, {
                          name: skill.name,
                          description: skill.description ?? '',
                          global: Boolean(skill.global),
                        })
                      }
                    />
                  }
                />
              ))}
            </div>
          </section>
        ))}

        {filteredDisabled.length > 0 && (
          <section>
            <div className="mb-1.5 flex items-center gap-2 px-3">
              <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-text-tertiary">
                {intl.formatMessage(i18n.groupDisabled)}
              </h2>
              <span className="text-xs text-text-tertiary">{filteredDisabled.length}</span>
            </div>
            <div className="flex flex-col gap-0.5">
              {filteredDisabled.map((record) => (
                <ListRow
                  key={record.dir}
                  title={<span className="text-text-tertiary">{record.name}</span>}
                  subtitle={record.description || '—'}
                  badges={<Badge tone="neutral">{intl.formatMessage(i18n.groupDisabled)}</Badge>}
                  meta={stripWindowsExtendedPath(record.dir)}
                  showActions="always"
                  actions={
                    <Switch
                      checked={false}
                      aria-label={`${intl.formatMessage(i18n.enableSkill)} ${record.name}`}
                      onCheckedChange={() =>
                        void setSkillEnabled(`${record.dir}/SKILL.md.disabled`, true)
                      }
                    />
                  }
                />
              ))}
            </div>
          </section>
        )}
      </div>
    );
  };

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.skillsTitle)}
      description={intl.formatMessage(i18n.skillsDescription, {
        shortcut: getSearchShortcutText(),
      })}
    >
      <SearchView
        onSearch={(term) => setSearchTerm(term)}
        placeholder={intl.formatMessage(i18n.searchSkillsPlaceholder)}
      >
        {renderContent()}
      </SearchView>
    </FeaturePage>
  );
}
