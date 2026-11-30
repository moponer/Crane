import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  acpGetPrompt,
  acpListPrompts,
  acpResetPrompt,
  acpSavePrompt,
  type PromptContent,
  type PromptTemplate,
} from '../../acp/prompts';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { AlertTriangle, RotateCcw, Search, Undo2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  failedToLoadPrompts: {
    id: 'promptsSettings.failedToLoadPrompts',
    defaultMessage: 'Failed to load prompts',
  },
  failedToLoadPrompt: {
    id: 'promptsSettings.failedToLoadPrompt',
    defaultMessage: 'Failed to load prompt',
  },
  confirmResetAll: {
    id: 'promptsSettings.confirmResetAll',
    defaultMessage:
      'Are you sure you want to reset all prompts to their defaults? This cannot be undone.',
  },
  allPromptsReset: {
    id: 'promptsSettings.allPromptsReset',
    defaultMessage: 'All prompts reset to defaults',
  },
  failedToResetPrompts: {
    id: 'promptsSettings.failedToResetPrompts',
    defaultMessage: 'Failed to reset prompts',
  },
  promptSaved: {
    id: 'promptsSettings.promptSaved',
    defaultMessage: 'Prompt saved',
  },
  failedToSavePrompt: {
    id: 'promptsSettings.failedToSavePrompt',
    defaultMessage: 'Failed to save prompt',
  },
  confirmResetOne: {
    id: 'promptsSettings.confirmResetOne',
    defaultMessage:
      'Are you sure you want to reset this prompt to its default? This cannot be undone.',
  },
  promptResetToDefault: {
    id: 'promptsSettings.promptResetToDefault',
    defaultMessage: 'Prompt reset to default',
  },
  failedToResetPrompt: {
    id: 'promptsSettings.failedToResetPrompt',
    defaultMessage: 'Failed to reset prompt',
  },
  confirmReplaceWithDefault: {
    id: 'promptsSettings.confirmReplaceWithDefault',
    defaultMessage: 'Replace current content with default? Your changes will be lost.',
  },
  confirmSwitchAway: {
    id: 'promptsSettings.confirmSwitchAway',
    defaultMessage: 'You have unsaved changes. Switch to another prompt anyway?',
  },
  resetToDefault: {
    id: 'promptsSettings.resetToDefault',
    defaultMessage: 'Reset to Default',
  },
  save: {
    id: 'promptsSettings.save',
    defaultMessage: 'Save',
  },
  customized: {
    id: 'promptsSettings.customized',
    defaultMessage: 'Customized',
  },
  templateTip: {
    id: 'promptsSettings.templateTip',
    defaultMessage:
      'Template variables like {extensionsExample} or {forExample} are replaced with actual values at runtime. Be careful not to remove required variables.',
  },
  restoreDefault: {
    id: 'promptsSettings.restoreDefault',
    defaultMessage: 'Restore Default',
  },
  enterPromptContent: {
    id: 'promptsSettings.enterPromptContent',
    defaultMessage: 'Enter prompt content...',
  },
  unsavedChanges: {
    id: 'promptsSettings.unsavedChanges',
    defaultMessage: 'You have unsaved changes',
  },
  promptEditingTitle: {
    id: 'promptsSettings.promptEditingTitle',
    defaultMessage: 'Prompt Editing',
  },
  promptEditingDescription: {
    id: 'promptsSettings.promptEditingDescription',
    defaultMessage:
      "Customize the prompts that define Crane's behavior in different contexts. These prompts use Jinja2 templating syntax, and incorrect changes can break functionality.",
  },
  resetAll: {
    id: 'promptsSettings.resetAll',
    defaultMessage: 'Reset All',
  },
  searchPlaceholder: {
    id: 'promptsSettings.searchPlaceholder',
    defaultMessage: 'Search prompts…',
  },
  noMatch: {
    id: 'promptsSettings.noMatch',
    defaultMessage: 'No prompts match "{query}"',
  },
  selectPromptHint: {
    id: 'promptsSettings.selectPromptHint',
    defaultMessage: 'Select a prompt on the left to view and edit it.',
  },
  contentLabel: {
    id: 'promptsSettings.contentLabel',
    defaultMessage: 'Content',
  },
  restoreDefaultContent: {
    id: 'promptsSettings.restoreDefaultContent',
    defaultMessage: 'Restore default content',
  },
  templateVariables: {
    id: 'promptsSettings.templateVariables',
    defaultMessage: 'Template variables',
  },
});

export default function PromptsSettingsSection() {
  const intl = useIntl();
  const [prompts, setPrompts] = useState<PromptTemplate[]>([]);
  const [selectedPrompt, setSelectedPrompt] = useState<string | null>(null);
  const [promptData, setPromptData] = useState<PromptContent | null>(null);
  const [content, setContent] = useState('');
  const [hasChanges, setHasChanges] = useState(false);
  const [search, setSearch] = useState('');

  const fetchPrompts = useCallback(async () => {
    try {
      const listed = await acpListPrompts();
      setPrompts(listed);
    } catch (error) {
      console.error('Failed to fetch prompts:', error);
      toast.error(intl.formatMessage(i18n.failedToLoadPrompts));
    }
  }, [intl]);

  useEffect(() => {
    fetchPrompts();
  }, [fetchPrompts]);

  useEffect(() => {
    if (!selectedPrompt) return;
    const fetchPrompt = async () => {
      try {
        const prompt = await acpGetPrompt(selectedPrompt);
        setPromptData(prompt);
        setContent(prompt.content);
      } catch (error) {
        console.error('Failed to fetch prompt:', error);
        toast.error(intl.formatMessage(i18n.failedToLoadPrompt));
      }
    };
    fetchPrompt();
  }, [selectedPrompt, intl]);

  // 加载完成后默认打开第一条，省掉「先选一条」这一步。
  useEffect(() => {
    if (!selectedPrompt && prompts.length > 0) {
      setSelectedPrompt(prompts[0].name);
    }
  }, [prompts, selectedPrompt]);

  useEffect(() => {
    if (promptData) {
      setHasChanges(content !== promptData.content);
    }
  }, [content, promptData]);

  const handleResetAll = async () => {
    if (!window.confirm(intl.formatMessage(i18n.confirmResetAll))) {
      return;
    }

    try {
      const customizedPrompts = prompts.filter((prompt) => prompt.isCustomized);
      for (const prompt of customizedPrompts) {
        await acpResetPrompt(prompt.name);
      }
      toast.success(intl.formatMessage(i18n.allPromptsReset));
      fetchPrompts();
      if (selectedPrompt) {
        const prompt = await acpGetPrompt(selectedPrompt);
        setPromptData(prompt);
        setContent(prompt.content);
      }
    } catch (error) {
      console.error('Failed to reset all prompts:', error);
      toast.error(intl.formatMessage(i18n.failedToResetPrompts));
    }
  };

  const handleSave = async () => {
    if (!selectedPrompt) return;
    try {
      await acpSavePrompt(selectedPrompt, content);
      toast.success(intl.formatMessage(i18n.promptSaved));
      setPromptData((prev) => (prev ? { ...prev, content, isCustomized: true } : null));
      fetchPrompts();
    } catch (error) {
      console.error('Failed to save prompt:', error);
      toast.error(intl.formatMessage(i18n.failedToSavePrompt));
    }
  };

  const handleReset = async () => {
    if (!selectedPrompt) return;
    if (!window.confirm(intl.formatMessage(i18n.confirmResetOne))) {
      return;
    }

    try {
      await acpResetPrompt(selectedPrompt);
      if (promptData) {
        setContent(promptData.defaultContent);
        setPromptData({ ...promptData, content: promptData.defaultContent, isCustomized: false });
      }
      fetchPrompts();
      toast.success(intl.formatMessage(i18n.promptResetToDefault));
    } catch (error) {
      console.error('Failed to reset prompt:', error);
      toast.error(intl.formatMessage(i18n.failedToResetPrompt));
    }
  };

  const handleRestoreDefault = () => {
    if (!promptData) return;
    if (hasChanges && !window.confirm(intl.formatMessage(i18n.confirmReplaceWithDefault))) {
      return;
    }
    setContent(promptData.defaultContent);
  };

  const handleSelectPrompt = (name: string) => {
    if (name === selectedPrompt) return;
    if (hasChanges && !window.confirm(intl.formatMessage(i18n.confirmSwitchAway))) {
      return;
    }
    setSelectedPrompt(name);
  };

  const query = search.trim().toLowerCase();
  const visiblePrompts = useMemo(
    () =>
      query
        ? prompts.filter(
            (prompt) =>
              prompt.name.toLowerCase().includes(query) ||
              prompt.description.toLowerCase().includes(query)
          )
        : prompts,
    [prompts, query]
  );

  const hasCustomizedPrompts = prompts.some((prompt) => prompt.isCustomized);
  const selectedMeta = prompts.find((prompt) => prompt.name === selectedPrompt);

  return (
    <div className="space-y-4 pr-4 pb-8">
      {/* 一句说明 + 全局恢复，不再用整块黄色告警卡压住整个页面 */}
      <div className="flex flex-col gap-3 rounded-lg border border-border-primary bg-background-secondary/40 p-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-text-warning" />
          <div>
            <p className="text-sm font-medium text-text-primary">
              {intl.formatMessage(i18n.promptEditingTitle)}
            </p>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.promptEditingDescription)}
            </p>
          </div>
        </div>
        {hasCustomizedPrompts && (
          <Button variant="outline" size="sm" onClick={handleResetAll}>
            <RotateCcw />
            {intl.formatMessage(i18n.resetAll)}
          </Button>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
        {/* 左：提示词列表 */}
        <div className="space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={intl.formatMessage(i18n.searchPlaceholder)}
              className="pl-9"
            />
          </div>

          <div className="max-h-[560px] space-y-1 overflow-y-auto pr-1">
            {visiblePrompts.map((prompt) => {
              const isSelected = prompt.name === selectedPrompt;
              return (
                <button
                  key={prompt.name}
                  type="button"
                  onClick={() => handleSelectPrompt(prompt.name)}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? 'border-border-info/60 bg-background-info/5'
                      : 'border-border-primary hover:bg-background-secondary/60'
                  }`}
                  data-testid={`prompt-row-${prompt.name}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-text-primary">
                      {prompt.name}
                    </span>
                    {prompt.isCustomized && (
                      <Badge tone="info">{intl.formatMessage(i18n.customized)}</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-xs text-text-secondary">
                    {prompt.description}
                  </p>
                </button>
              );
            })}
            {visiblePrompts.length === 0 && query && (
              <div className="rounded-lg border border-dashed border-border-primary px-3 py-6 text-center text-sm text-text-secondary">
                {intl.formatMessage(i18n.noMatch, { query: search.trim() })}
              </div>
            )}
          </div>
        </div>

        {/* 右：编辑器 */}
        <div className="min-w-0">
          {!selectedPrompt ? (
            <div className="flex min-h-[240px] items-center justify-center rounded-xl border border-dashed border-border-primary px-6 text-center text-sm text-text-secondary">
              {intl.formatMessage(i18n.selectPromptHint)}
            </div>
          ) : (
            <div className="flex flex-col rounded-xl border border-border-primary bg-background-primary">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-primary px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-base font-semibold text-text-primary">
                      {selectedPrompt}
                    </h3>
                    {promptData?.isCustomized && (
                      <Badge tone="info">{intl.formatMessage(i18n.customized)}</Badge>
                    )}
                    {hasChanges && (
                      <Badge tone="warning" dot>
                        {intl.formatMessage(i18n.unsavedChanges)}
                      </Badge>
                    )}
                  </div>
                  {selectedMeta?.description && (
                    <p className="mt-0.5 text-xs text-text-secondary">{selectedMeta.description}</p>
                  )}
                </div>
                <div className="flex shrink-0 gap-2">
                  {promptData?.isCustomized && (
                    <Button variant="outline" size="sm" onClick={handleReset}>
                      <RotateCcw />
                      {intl.formatMessage(i18n.resetToDefault)}
                    </Button>
                  )}
                  <Button size="sm" onClick={handleSave} disabled={!hasChanges}>
                    {intl.formatMessage(i18n.save)}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wide text-text-secondary">
                    {intl.formatMessage(i18n.contentLabel)}
                  </span>
                  {promptData?.isCustomized && content !== promptData.defaultContent && (
                    <button
                      type="button"
                      onClick={handleRestoreDefault}
                      className="inline-flex items-center gap-1 text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                    >
                      <Undo2 className="h-3 w-3" />
                      {intl.formatMessage(i18n.restoreDefaultContent)}
                    </button>
                  )}
                </div>

                <textarea
                  value={content}
                  className="min-h-[420px] w-full resize-y rounded-lg border border-border-primary bg-background-primary p-3 font-mono text-[13px] leading-relaxed text-text-primary focus:border-border-info focus:outline-none"
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={intl.formatMessage(i18n.enterPromptContent)}
                  spellCheck={false}
                  data-testid="prompt-editor"
                />

                <details className="rounded-lg bg-background-secondary/50 px-3 py-2 text-xs text-text-secondary">
                  <summary className="cursor-pointer select-none">
                    {intl.formatMessage(i18n.templateVariables)}
                  </summary>
                  <p className="mt-1.5">
                    {intl.formatMessage(i18n.templateTip, {
                      extensionsExample: '{{ extensions }}',
                      forExample: '{% for item in list %}',
                    })}
                  </p>
                </details>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
