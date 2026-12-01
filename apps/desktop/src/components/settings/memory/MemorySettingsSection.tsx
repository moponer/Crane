import { useCallback, useEffect, useState, useRef, type ChangeEvent } from 'react';
import { Trash2, RefreshCw, Download, Upload, Plus, Save, Pencil } from 'lucide-react';
import { toast } from 'react-toastify';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Badge } from '../../ui/badge';
import { Switch } from '../../ui/switch';
import { Tabs, TabsList, TabsTrigger } from '../../ui/tabs';
import { defineMessages, useIntl } from '../../../i18n';
import { useConfig } from '../../ConfigContext';
import { nameToKey } from '../extensions/utils';
import {
  parseMemoryFile,
  parseMemoryTags,
  removeMemoryEntry,
  replaceMemoryEntry,
  serializeMemoryFile,
  type MemoryEntry,
} from '../../../utils/memoryFiles';
import { searchMemories, type MemorySearchResult } from '../../../utils/memorySearch';
import { auditMemories, type MemoryAuditIssue } from '../../../utils/memoryAudit';
import { buildMemoryExport, memoryExportFileName, parseMemoryExport } from '../../../utils/memoryExport';
import MemoryEpisodesSection from './MemoryEpisodesSection';

type Scope = 'global' | 'local';

interface CategoryInfo {
  name: string;
  scope: Scope;
  entryCount: number;
  filePath: string;
}

const i18n = defineMessages({
  title: { id: 'memorySettings.title', defaultMessage: 'Memory' },
  description: {
    id: 'memorySettings.description',
    defaultMessage:
      'View and edit what Crane remembers. Global memories apply everywhere; local memories apply only to this project.',
  },
  scopeGlobal: { id: 'memorySettings.scopeGlobal', defaultMessage: 'Global' },
  scopeLocal: { id: 'memorySettings.scopeLocal', defaultMessage: 'This project' },
  noMemories: {
    id: 'memorySettings.noMemories',
    defaultMessage: 'No memories yet. Crane will create them as you teach it your preferences.',
  },
  selectCategory: {
    id: 'memorySettings.selectCategory',
    defaultMessage: 'Select a category to view its entries.',
  },
  entries: { id: 'memorySettings.entries', defaultMessage: '{count} entries' },
  untagged: { id: 'memorySettings.untagged', defaultMessage: 'Untagged' },
  newCategory: { id: 'memorySettings.newCategory', defaultMessage: 'New category' },
  categoryPlaceholder: {
    id: 'memorySettings.categoryPlaceholder',
    defaultMessage: 'category name',
  },
  add: { id: 'memorySettings.add', defaultMessage: 'Add' },
  save: { id: 'memorySettings.save', defaultMessage: 'Save' },
  delete: { id: 'memorySettings.delete', defaultMessage: 'Delete' },
  export: { id: 'memorySettings.export', defaultMessage: 'Export' },
  refresh: { id: 'memorySettings.refresh', defaultMessage: 'Refresh' },
  raw: { id: 'memorySettings.raw', defaultMessage: 'Raw file' },
  confirmDelete: {
    id: 'memorySettings.confirmDelete',
    defaultMessage: 'Delete the "{name}" memory category? This cannot be undone.',
  },
  invalidCategory: {
    id: 'memorySettings.invalidCategory',
    defaultMessage: 'Category must be a simple name (letters, numbers, dots, dashes).',
  },
  saved: { id: 'memorySettings.saved', defaultMessage: 'Memory saved' },
  deleted: { id: 'memorySettings.deleted', defaultMessage: 'Memory category deleted' },
  exportFailed: { id: 'memorySettings.exportFailed', defaultMessage: 'Export failed' },
  loadFailed: { id: 'memorySettings.loadFailed', defaultMessage: 'Failed to load memories' },
  rawHint: {
    id: 'memorySettings.rawHint',
    defaultMessage: 'Each entry is an optional "# tag" line, its content, then a blank line.',
  },
  capabilities: { id: 'memorySettings.capabilities', defaultMessage: 'Memory capabilities' },
  memoryExtension: { id: 'memorySettings.memoryExtension', defaultMessage: 'Remember preferences' },
  memoryExtensionDesc: {
    id: 'memorySettings.memoryExtensionDesc',
    defaultMessage:
      'Lets Crane save your preferences and project facts so it can recall them later.',
  },
  recallExtension: { id: 'memorySettings.recallExtension', defaultMessage: 'Cross-session recall' },
  recallExtensionDesc: {
    id: 'memorySettings.recallExtensionDesc',
    defaultMessage: 'Lets Crane search earlier conversations to recall past work.',
  },
  extensionToggled: {
    id: 'memorySettings.extensionToggled',
    defaultMessage: 'Setting updated. It will apply to new sessions.',
  },
  extensionToggleFailed: {
    id: 'memorySettings.extensionToggleFailed',
    defaultMessage: 'Failed to update the setting',
  },
  autoSaveEpisodes: {
    id: 'memorySettings.autoSaveEpisodes',
    defaultMessage: 'Auto-save session episodes',
  },
  autoSaveDesc: {
    id: 'memorySettings.autoSaveDesc',
    defaultMessage:
      'After each completed turn, update one compact episode for the session under “This project”.',
  },
  autoSaveFailed: {
    id: 'memorySettings.autoSaveFailed',
    defaultMessage: 'Failed to update the auto-save setting',
  },
  searchTitle: { id: 'memorySettings.searchTitle', defaultMessage: 'Search memories' },
  searchPlaceholder: {
    id: 'memorySettings.searchPlaceholder',
    defaultMessage: 'Search saved memories and recent work',
  },
  searchEmpty: { id: 'memorySettings.searchEmpty', defaultMessage: 'No matches.' },
  searchFailed: { id: 'memorySettings.searchFailed', defaultMessage: 'Search failed' },
  searchKindMemory: { id: 'memorySettings.searchKindMemory', defaultMessage: 'Memory' },
  searchKindEpisode: {
    id: 'memorySettings.searchKindEpisode',
    defaultMessage: 'Recent work',
  },
  openCategory: {
    id: 'memorySettings.openCategory',
    defaultMessage: 'Open this category',
  },
  exportAll: {
    id: 'memorySettings.exportAll',
    defaultMessage: 'Export all memories',
  },
  exportAllFailed: {
    id: 'memorySettings.exportAllFailed',
    defaultMessage: 'Could not export memories',
  },
  importAll: {
    id: 'memorySettings.importAll',
    defaultMessage: 'Import memories',
  },
  importFailed: {
    id: 'memorySettings.importFailed',
    defaultMessage: 'Import failed: the file is not a valid Crane memory backup.',
  },
  imported: {
    id: 'memorySettings.imported',
    defaultMessage: 'Memory import complete',
  },
  auditTitle: { id: 'memorySettings.auditTitle', defaultMessage: 'Memory check' },
  auditRun: { id: 'memorySettings.auditRun', defaultMessage: 'Run check' },
  auditEmpty: {
    id: 'memorySettings.auditEmpty',
    defaultMessage: 'No obvious issues found.',
  },
  auditNote: {
    id: 'memorySettings.auditNote',
    defaultMessage:
      'Expiry uses first-seen time from a sidecar file; goose memory files are not changed.',
  },
  auditExpiryDays: {
    id: 'memorySettings.auditExpiryDays',
    defaultMessage: 'Stale after (days)',
  },
  auditStaleMemory: {
    id: 'memorySettings.auditStaleMemory',
    defaultMessage: 'Category "{category}" has {count} entries older than {days} days.',
  },
  auditEmptyCategory: {
    id: 'memorySettings.auditEmptyCategory',
    defaultMessage: 'Category "{category}" is empty.',
  },
  auditShortEntry: {
    id: 'memorySettings.auditShortEntry',
    defaultMessage: 'Category "{category}" has {count} very short entries.',
  },
  auditDuplicateMemory: {
    id: 'memorySettings.auditDuplicateMemory',
    defaultMessage: '{count} identical memories found in {categories}.',
  },
  auditDuplicateEpisode: {
    id: 'memorySettings.auditDuplicateEpisode',
    defaultMessage: '{count} identical episodes found for "{title}".',
  },
  auditContradiction: {
    id: 'memorySettings.auditContradiction',
    defaultMessage: 'Potential conflict: "{first}" vs "{second}".',
  },
  auditContradictionNote: {
    id: 'memorySettings.auditContradictionNote',
    defaultMessage:
      'Conflicts are reported only for explicit opposing claims; ambiguous wording is not guessed.',
  },
  auditFailed: { id: 'memorySettings.auditFailed', defaultMessage: 'Memory check failed' },
  memoryDisabledNotice: {
    id: 'memorySettings.memoryDisabledNotice',
    defaultMessage:
      'The memory extension is off, so the engine will not read or write these memories.',
  },
  editEntry: { id: 'memorySettings.editEntry', defaultMessage: 'Edit' },
  addEntry: { id: 'memorySettings.addEntry', defaultMessage: 'Add memory' },
  newEntryContent: {
    id: 'memorySettings.newEntryContent',
    defaultMessage: 'What should Crane remember?',
  },
  entryAdded: { id: 'memorySettings.entryAdded', defaultMessage: 'Memory added' },
  deleteEntry: { id: 'memorySettings.deleteEntry', defaultMessage: 'Delete entry' },
  entryTags: { id: 'memorySettings.entryTags', defaultMessage: 'Tags' },
  entryTagsPlaceholder: {
    id: 'memorySettings.entryTagsPlaceholder',
    defaultMessage: 'Space or comma separated',
  },
  entryContent: { id: 'memorySettings.entryContent', defaultMessage: 'Memory text' },
  entryContentRequired: {
    id: 'memorySettings.entryContentRequired',
    defaultMessage: 'A memory needs some text before it can be saved.',
  },
  saveEntryEdit: { id: 'memorySettings.saveEntryEdit', defaultMessage: 'Save' },
  cancelEntryEdit: { id: 'memorySettings.cancelEntryEdit', defaultMessage: 'Cancel' },
  entryUpdated: { id: 'memorySettings.entryUpdated', defaultMessage: 'Memory updated' },
  entryDeleted: { id: 'memorySettings.entryDeleted', defaultMessage: 'Memory deleted' },
  entrySaveFailed: {
    id: 'memorySettings.entrySaveFailed',
    defaultMessage: 'Could not update this memory',
  },
  confirmDeleteEntry: {
    id: 'memorySettings.confirmDeleteEntry',
    defaultMessage: 'Delete this memory?',
  },
});

export default function MemorySettingsSection() {
  const intl = useIntl();
  const { extensionsList, setExtensionEnabled } = useConfig();
  const importInputRef = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<Scope>('global');
  const [categories, setCategories] = useState<CategoryInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [raw, setRaw] = useState('');
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingTags, setEditingTags] = useState('');
  const [editingContent, setEditingContent] = useState('');
  const [newEntryTags, setNewEntryTags] = useState('');
  const [newEntryContent, setNewEntryContent] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [loading, setLoading] = useState(false);
  const [autoSaveEpisodes, setAutoSaveEpisodes] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MemorySearchResult[]>([]);
  const [auditIssues, setAuditIssues] = useState<MemoryAuditIssue[] | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [expiryDays, setExpiryDays] = useState(30);
  const [expiryDaysInput, setExpiryDaysInput] = useState('30');
  const [pendingSelection, setPendingSelection] = useState<{
    scope: Scope;
    category: string;
  } | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [autoSave, expiry] = await Promise.all([
          window.electron.getSetting('autoSaveEpisodes'),
          window.electron.getSetting('memoryExpiryDays'),
        ]);
        setAutoSaveEpisodes(autoSave === true);
        if (typeof expiry === 'number' && Number.isFinite(expiry)) {
          const days = Math.min(365, Math.max(1, Math.floor(expiry)));
          setExpiryDays(days);
          setExpiryDaysInput(String(days));
        }
      } catch (error) {
        console.error(error);
      }
    })();
  }, []);

  const handleAutoSaveChange = useCallback(
    async (checked: boolean) => {
      try {
        await window.electron.setSetting('autoSaveEpisodes', checked);
        setAutoSaveEpisodes(checked);
      } catch (error) {
        console.error(error);
        toast.error(intl.formatMessage(i18n.autoSaveFailed));
      }
    },
    [intl]
  );

  const handleExpiryDaysBlur = useCallback(async () => {
    const parsed = Number.parseInt(expiryDaysInput, 10);
    const days = Math.min(365, Math.max(1, Number.isFinite(parsed) ? parsed : 30));
    setExpiryDays(days);
    setExpiryDaysInput(String(days));
    try {
      await window.electron.setSetting('memoryExpiryDays', days);
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.auditFailed));
    }
  }, [expiryDaysInput, intl]);

  const loadSearchData = useCallback(async () => {
    const [globalCategories, localCategories, globalEpisodes, localEpisodes] = await Promise.all([
      window.electron.memory.list('global'),
      window.electron.memory.list('local'),
      window.electron.memory.listEpisodes('global'),
      window.electron.memory.listEpisodes('local'),
    ]);
    const tagged = [
      ...globalCategories.map((info) => ({ scope: 'global' as const, info })),
      ...localCategories.map((info) => ({ scope: 'local' as const, info })),
    ];
    const categories = await Promise.all(
      tagged.map(async ({ scope, info }) => ({
        scope,
        category: info.name,
        entries: parseMemoryFile((await window.electron.memory.read(info.name, scope)) ?? ''),
      }))
    );
    return {
      categories,
      episodes: [
        { scope: 'global' as const, episodes: globalEpisodes },
        { scope: 'local' as const, episodes: localEpisodes },
      ],
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const data = await loadSearchData();
          if (!cancelled) {
            setSearchResults(searchMemories(searchQuery, data.categories, data.episodes));
          }
        } catch (error) {
          console.error(error);
          if (!cancelled) toast.error(intl.formatMessage(i18n.searchFailed));
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, loadSearchData, intl]);

  const handleAudit = useCallback(async () => {
    setAuditing(true);
    try {
      const [data, globalMeta, localMeta] = await Promise.all([
        loadSearchData(),
        window.electron.memory.ensureMeta('global'),
        window.electron.memory.ensureMeta('local'),
      ]);
      setAuditIssues(
        auditMemories(data.categories, data.episodes, {
          meta: { global: globalMeta, local: localMeta },
          expiryDays,
        })
      );
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.auditFailed));
    } finally {
      setAuditing(false);
    }
  }, [loadSearchData, expiryDays, intl]);

  const describeIssue = useCallback(
    (issue: MemoryAuditIssue) => {
      switch (issue.kind) {
        case 'emptyCategory':
          return intl.formatMessage(i18n.auditEmptyCategory, { category: issue.labels[0] ?? '' });
        case 'shortEntry':
          return intl.formatMessage(i18n.auditShortEntry, {
            category: issue.labels[0] ?? '',
            count: issue.count,
          });
        case 'duplicateMemory':
          return intl.formatMessage(i18n.auditDuplicateMemory, {
            count: issue.count,
            categories: issue.labels.join(', '),
          });
        case 'duplicateEpisode':
          return intl.formatMessage(i18n.auditDuplicateEpisode, {
            count: issue.count,
            title: issue.labels[0] ?? '',
          });
        case 'contradiction':
          return intl.formatMessage(i18n.auditContradiction, {
            first: issue.labels[0] ?? '',
            second: issue.labels[1] ?? '',
          });
        case 'staleMemory':
          return intl.formatMessage(i18n.auditStaleMemory, {
            category: issue.labels[0] ?? '',
            count: issue.count,
            days: expiryDays,
          });
      }
    },
    [expiryDays, intl]
  );

  const loadCategories = useCallback(async () => {
    setLoading(true);
    try {
      const list = await window.electron.memory.list(scope);
      setCategories(list);
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.loadFailed));
    } finally {
      setLoading(false);
    }
  }, [scope, intl]);

  useEffect(() => {
    setSelected(null);
    setRaw('');
    setEntries([]);
    void loadCategories();
  }, [loadCategories]);

  const selectCategory = useCallback(
    async (name: string) => {
      const content = await window.electron.memory.read(name, scope);
      setSelected(name);
      setRaw(content ?? '');
      setEntries(parseMemoryFile(content ?? ''));
      setEditingEntryId(null);
    },
    [scope]
  );

  // Search spans both scopes; when a hit lives in the other scope we switch tabs
  // first and open the category once the new scope is active.
  const openSearchResult = useCallback(
    (result: MemorySearchResult) => {
      if (result.kind !== 'memory' || !result.category) return;
      const category = result.category;
      if (result.scope !== scope) {
        setPendingSelection({ scope: result.scope, category });
        setScope(result.scope);
        return;
      }
      void selectCategory(category);
    },
    [scope, selectCategory]
  );

  useEffect(() => {
    if (!pendingSelection || pendingSelection.scope !== scope) return;
    const pending = pendingSelection;
    setPendingSelection(null);
    void selectCategory(pending.category);
  }, [pendingSelection, scope, selectCategory]);

  const openCategory = useCallback(
    (targetScope: Scope, category: string) => {
      if (targetScope !== scope) {
        setPendingSelection({ scope: targetScope, category });
        setScope(targetScope);
        return;
      }
      void selectCategory(category);
    },
    [scope, selectCategory]
  );

  const handleSave = useCallback(async () => {
    if (!selected) return;
    const ok = await window.electron.memory.write(selected, scope, raw);
    if (ok) {
      setEntries(parseMemoryFile(raw));
      toast.success(intl.formatMessage(i18n.saved));
      void loadCategories();
    }
  }, [selected, scope, raw, intl, loadCategories]);

  const handleDelete = useCallback(
    async (name: string) => {
      if (!window.confirm(intl.formatMessage(i18n.confirmDelete, { name }))) return;
      const ok = await window.electron.memory.delete(name, scope);
      if (ok) {
        toast.success(intl.formatMessage(i18n.deleted));
        if (selected === name) {
          setSelected(null);
          setRaw('');
          setEntries([]);
        }
        void loadCategories();
      }
    },
    [scope, selected, intl, loadCategories]
  );

  const handleAdd = useCallback(async () => {
    const name = newCategory.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      toast.error(intl.formatMessage(i18n.invalidCategory));
      return;
    }
    const ok = await window.electron.memory.write(name, scope, '');
    if (ok) {
      setNewCategory('');
      void loadCategories();
      await selectCategory(name);
    }
  }, [newCategory, scope, intl, loadCategories, selectCategory]);

  const handleExport = useCallback(() => {
    if (!selected) return;
    try {
      const blob = new Blob([raw], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selected}.txt`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.exportFailed));
    }
  }, [selected, raw, intl]);

  // Rewriting a single entry still goes through the category file: the goose memory
  // format is a flat list, so we serialize the edited list back and let the engine
  // pick it up on the next turn.
  const persistEntries = useCallback(
    async (next: MemoryEntry[]): Promise<boolean> => {
      if (!selected) return false;
      const content = serializeMemoryFile(next);
      const ok = await window.electron.memory.write(selected, scope, content);
      if (!ok) {
        toast.error(intl.formatMessage(i18n.entrySaveFailed));
        return false;
      }
      setRaw(content);
      setEntries(parseMemoryFile(content));
      void loadCategories();
      return true;
    },
    [selected, scope, intl, loadCategories]
  );

  const handleAddEntry = useCallback(async () => {
    const content = newEntryContent.trim();
    if (!content) {
      toast.error(intl.formatMessage(i18n.entryContentRequired));
      return;
    }
    const next = [
      ...entries,
      {
        id: `entry-${entries.length}`,
        tags: parseMemoryTags(newEntryTags),
        content,
      },
    ];
    if (await persistEntries(next)) {
      setNewEntryTags('');
      setNewEntryContent('');
      toast.success(intl.formatMessage(i18n.entryAdded));
    }
  }, [entries, newEntryTags, newEntryContent, persistEntries, intl]);

  const startEditEntry = useCallback((entry: MemoryEntry) => {
    setEditingEntryId(entry.id);
    setEditingTags(entry.tags.join(' '));
    setEditingContent(entry.content);
  }, []);

  const handleSaveEntry = useCallback(async () => {
    if (!editingEntryId) return;
    const content = editingContent.trim();
    if (!content) {
      toast.error(intl.formatMessage(i18n.entryContentRequired));
      return;
    }
    const next = replaceMemoryEntry(entries, editingEntryId, {
      tags: parseMemoryTags(editingTags),
      content,
    });
    if (await persistEntries(next)) {
      setEditingEntryId(null);
      toast.success(intl.formatMessage(i18n.entryUpdated));
    }
  }, [editingEntryId, editingContent, editingTags, entries, persistEntries, intl]);

  const handleDeleteEntry = useCallback(
    async (entry: MemoryEntry) => {
      if (!window.confirm(intl.formatMessage(i18n.confirmDeleteEntry))) return;
      const next = removeMemoryEntry(entries, entry.id);
      if (await persistEntries(next)) {
        if (editingEntryId === entry.id) setEditingEntryId(null);
        toast.success(intl.formatMessage(i18n.entryDeleted));
      }
    },
    [entries, editingEntryId, persistEntries, intl]
  );

  // One backup file for both scopes: raw category files plus the episode index,
  // so users can snapshot memories before pruning them.
  const handleExportAll = useCallback(async () => {
    try {
      const scopes: Scope[] = ['global', 'local'];
      const inputs = await Promise.all(
        scopes.map(async (targetScope) => {
          const list = await window.electron.memory.list(targetScope);
          const categories: Record<string, string> = {};
          for (const info of list) {
            categories[info.name] =
              (await window.electron.memory.read(info.name, targetScope)) ?? '';
          }
          const episodes = await window.electron.memory.listEpisodes(targetScope);
          return { scope: targetScope, categories, episodes };
        })
      );
      const data = buildMemoryExport(inputs);
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = memoryExportFileName();
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.exportAllFailed));
    }
  }, [intl]);

  // Import merges by category name and episode id; memories not present in the
  // backup are kept, so restoring an old snapshot never silently deletes newer work.
  const handleImportFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        const parsed = parseMemoryExport(await file.text());
        if (!parsed) {
          toast.error(intl.formatMessage(i18n.importFailed));
          return;
        }
        let failed = false;
        for (const targetScope of ['global', 'local'] as Scope[]) {
          const { categories: categoryFiles, episodes } = parsed.scopes[targetScope];
          for (const [name, content] of Object.entries(categoryFiles)) {
            if (!(await window.electron.memory.write(name, targetScope, content))) failed = true;
          }
          for (const episode of episodes) {
            if (!(await window.electron.memory.upsertEpisode(episode, targetScope))) failed = true;
          }
        }
        if (failed) {
          toast.error(intl.formatMessage(i18n.importFailed));
          return;
        }
        toast.success(intl.formatMessage(i18n.imported));
        await loadCategories();
      } catch (error) {
        console.error(error);
        toast.error(intl.formatMessage(i18n.importFailed));
      }
    },
    [intl, loadCategories]
  );

  const handleToggleExtension = useCallback(
    async (name: string, enabled: boolean) => {
      const extension = extensionsList.find((ext) => ext.name === name);
      const configKey = extension?.configKey ?? nameToKey(name);
      try {
        await setExtensionEnabled(configKey, enabled);
        toast.success(intl.formatMessage(i18n.extensionToggled));
      } catch (error) {
        console.error(error);
        toast.error(intl.formatMessage(i18n.extensionToggleFailed));
      }
    },
    [extensionsList, setExtensionEnabled, intl]
  );

  const isExtensionEnabled = useCallback(
    (name: string) => Boolean(extensionsList.find((ext) => ext.name === name)?.enabled),
    [extensionsList]
  );

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-text-primary">
          {intl.formatMessage(i18n.title)}
        </h2>
        <p className="mt-1 text-sm text-text-secondary">
          {intl.formatMessage(i18n.description)}
        </p>
      </div>

      <div className="space-y-1 rounded-lg border border-border-primary p-4">
        <h3 className="text-sm font-medium text-text-primary">
          {intl.formatMessage(i18n.capabilities)}
        </h3>
        <div className="flex items-center justify-between gap-4 py-2">
          <div className="min-w-0">
            <h4 className="text-sm text-text-primary">
              {intl.formatMessage(i18n.memoryExtension)}
            </h4>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.memoryExtensionDesc)}
            </p>
          </div>
          <Switch
            checked={isExtensionEnabled('memory')}
            onCheckedChange={(checked) => void handleToggleExtension('memory', checked)}
            aria-label={intl.formatMessage(i18n.memoryExtension)}
            variant="mono"
          />
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-border-primary py-2">
          <div className="min-w-0">
            <h4 className="text-sm text-text-primary">
              {intl.formatMessage(i18n.recallExtension)}
            </h4>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.recallExtensionDesc)}
            </p>
          </div>
          <Switch
            checked={isExtensionEnabled('chatrecall')}
            onCheckedChange={(checked) => void handleToggleExtension('chatrecall', checked)}
            aria-label={intl.formatMessage(i18n.recallExtension)}
            variant="mono"
          />
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-border-primary py-2">
          <div className="min-w-0">
            <h4 className="text-sm text-text-primary">
              {intl.formatMessage(i18n.autoSaveEpisodes)}
            </h4>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.autoSaveDesc)}
            </p>
          </div>
          <Switch
            checked={autoSaveEpisodes}
            onCheckedChange={(checked) => void handleAutoSaveChange(checked)}
            aria-label={intl.formatMessage(i18n.autoSaveEpisodes)}
            variant="mono"
          />
        </div>
      </div>

      {extensionsList.some((ext) => ext.name === 'memory' && !ext.enabled) && (
        <p className="rounded-md border border-border-primary bg-background-secondary px-3 py-2 text-xs text-text-secondary">
          {intl.formatMessage(i18n.memoryDisabledNotice)}
        </p>
      )}

      <section className="space-y-3 rounded-lg border border-border-primary p-4">
        <h3 className="text-sm font-medium text-text-primary">
          {intl.formatMessage(i18n.searchTitle)}
        </h3>
        <Input
          value={searchQuery}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setSearchQuery(event.target.value)}
          aria-label={intl.formatMessage(i18n.searchTitle)}
          placeholder={intl.formatMessage(i18n.searchPlaceholder)}
        />
        {searchQuery.trim() &&
          (searchResults.length === 0 ? (
            <p className="text-sm text-text-secondary" role="status" aria-live="polite">
              {intl.formatMessage(i18n.searchEmpty)}
            </p>
          ) : (
            <div className="space-y-2" role="status" aria-live="polite">
              {searchResults.map((result) => {
                const isMemory = result.kind === 'memory';
                const content = (
                  <>
                    <div className="mb-1 flex flex-wrap items-center gap-1">
                      <Badge>
                        {result.scope === 'global'
                          ? intl.formatMessage(i18n.scopeGlobal)
                          : intl.formatMessage(i18n.scopeLocal)}
                      </Badge>
                      <Badge>
                        {isMemory
                          ? intl.formatMessage(i18n.searchKindMemory)
                          : intl.formatMessage(i18n.searchKindEpisode)}
                      </Badge>
                      <span className="font-medium">{result.title}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-text-secondary">{result.snippet}</p>
                  </>
                );
                return isMemory ? (
                  <button
                    key={result.id}
                    type="button"
                    onClick={() => openSearchResult(result)}
                    aria-label={`${intl.formatMessage(i18n.openCategory)}: ${result.category ?? result.title}`}
                    className="w-full rounded-md bg-background-tertiary p-3 text-left text-sm text-text-primary transition-colors hover:bg-background-secondary"
                  >
                    {content}
                  </button>
                ) : (
                  <div
                    key={result.id}
                    className="rounded-md bg-background-tertiary p-3 text-sm text-text-primary"
                  >
                    {content}
                  </div>
                );
              })}
            </div>
          ))}
      </section>

      <section className="space-y-3 rounded-lg border border-border-primary p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-text-primary">
            {intl.formatMessage(i18n.auditTitle)}
          </h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleAudit()}
            disabled={auditing}
          >
            {intl.formatMessage(i18n.auditRun)}
          </Button>
        </div>
        <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.auditNote)}</p>
        <p className="text-xs text-text-secondary">
          {intl.formatMessage(i18n.auditContradictionNote)}
        </p>
        <div className="flex items-center gap-2">
          <label htmlFor="memory-expiry-days" className="text-xs text-text-secondary">
            {intl.formatMessage(i18n.auditExpiryDays)}
          </label>
          <Input
            id="memory-expiry-days"
            type="number"
            min={1}
            max={365}
            value={expiryDaysInput}
            onChange={(event) => setExpiryDaysInput(event.target.value)}
            onBlur={() => void handleExpiryDaysBlur()}
            className="w-20"
          />
        </div>
        {auditIssues && (
          <div className="space-y-2">
            {auditIssues.length === 0 ? (
              <p className="text-sm text-text-secondary">
                {intl.formatMessage(i18n.auditEmpty)}
              </p>
            ) : (
              auditIssues.map((issue) => {
                const category = issue.category;
                const issueContent = (
                  <>
                    <Badge>
                      {issue.scope === 'global'
                        ? intl.formatMessage(i18n.scopeGlobal)
                        : intl.formatMessage(i18n.scopeLocal)}
                    </Badge>
                    <span>{describeIssue(issue)}</span>
                  </>
                );
                return category ? (
                  <button
                    key={issue.id}
                    type="button"
                    onClick={() => openCategory(issue.scope, category)}
                    aria-label={`${intl.formatMessage(i18n.openCategory)}: ${category}`}
                    className="flex w-full items-center gap-2 rounded-md bg-background-tertiary px-3 py-2 text-left text-sm text-text-primary transition-colors hover:bg-background-secondary"
                  >
                    {issueContent}
                  </button>
                ) : (
                  <div
                    key={issue.id}
                    className="flex items-center gap-2 rounded-md bg-background-tertiary px-3 py-2 text-sm text-text-primary"
                  >
                    {issueContent}
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      <div className="flex justify-end gap-2">
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(event) => void handleImportFile(event)}
        />
        <Button
          size="sm"
          variant="outline"
          onClick={() => importInputRef.current?.click()}
        >
          <Upload className="h-4 w-4" />
          {intl.formatMessage(i18n.importAll)}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void handleExportAll()}>
          <Download className="h-4 w-4" />
          {intl.formatMessage(i18n.exportAll)}
        </Button>
      </div>

      <Tabs value={scope} onValueChange={(value) => setScope(value as Scope)}>
        <TabsList>
          <TabsTrigger value="global">{intl.formatMessage(i18n.scopeGlobal)}</TabsTrigger>
          <TabsTrigger value="local">{intl.formatMessage(i18n.scopeLocal)}</TabsTrigger>
        </TabsList>
      </Tabs>

      <MemoryEpisodesSection scope={scope} />

      <div className="flex items-center gap-2">
        <Input
          value={newCategory}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            setNewCategory(event.target.value)
          }
          aria-label={intl.formatMessage(i18n.categoryPlaceholder)}
          placeholder={intl.formatMessage(i18n.categoryPlaceholder)}
          className="max-w-xs"
        />
        <Button size="sm" onClick={handleAdd}>
          <Plus className="h-4 w-4" />
          {intl.formatMessage(i18n.add)}
        </Button>
        <Button size="sm" variant="ghost" onClick={loadCategories} disabled={loading}>
          <RefreshCw className="h-4 w-4" />
          {intl.formatMessage(i18n.refresh)}
        </Button>
      </div>

      <div className="grid grid-cols-[220px_1fr] gap-4">
        <div className="space-y-1 rounded-lg border border-border-primary p-2">
          {categories.length === 0 ? (
            <p className="px-2 py-3 text-sm text-text-secondary">
              {intl.formatMessage(i18n.noMemories)}
            </p>
          ) : (
            categories.map((category) => (
              <button
                key={category.name}
                type="button"
                aria-pressed={selected === category.name}
                onClick={() => void selectCategory(category.name)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-background-tertiary ${
                  selected === category.name ? 'bg-background-tertiary' : ''
                }`}
              >
                <span className="truncate text-text-primary">{category.name}</span>
                <Badge>{category.entryCount}</Badge>
              </button>
            ))
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-border-primary p-4">
          {!selected ? (
            <p className="text-sm text-text-secondary">
              {intl.formatMessage(i18n.selectCategory)}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-text-primary">{selected}</span>
                  <Badge>
                    {intl.formatMessage(i18n.entries, { count: entries.length })}
                  </Badge>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={handleExport}>
                    <Download className="h-4 w-4" />
                    {intl.formatMessage(i18n.export)}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleDelete(selected)}
                  >
                    <Trash2 className="h-4 w-4" />
                    {intl.formatMessage(i18n.delete)}
                  </Button>
                </div>
              </div>

              <div className="space-y-2 rounded-md border border-border-primary p-3">
                <Input
                  value={newEntryTags}
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setNewEntryTags(event.target.value)
                  }
                  aria-label={intl.formatMessage(i18n.entryTags)}
                  placeholder={intl.formatMessage(i18n.entryTagsPlaceholder)}
                />
                <textarea
                  value={newEntryContent}
                  onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                    setNewEntryContent(event.target.value)
                  }
                  aria-label={intl.formatMessage(i18n.newEntryContent)}
                  placeholder={intl.formatMessage(i18n.newEntryContent)}
                  rows={2}
                  className="w-full rounded-md border border-border-primary bg-background-primary p-2 text-sm text-text-primary"
                />
                <Button size="sm" onClick={() => void handleAddEntry()}>
                  <Plus className="h-4 w-4" />
                  {intl.formatMessage(i18n.addEntry)}
                </Button>
              </div>

              <div className="space-y-2">
                {entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-md bg-background-tertiary p-3 text-sm text-text-primary"
                  >
                    {editingEntryId === entry.id ? (
                      <div className="space-y-2">
                        <label className="block text-xs text-text-secondary">
                          {intl.formatMessage(i18n.entryTags)}
                          <Input
                            className="mt-1"
                            value={editingTags}
                            onChange={(event: ChangeEvent<HTMLInputElement>) =>
                              setEditingTags(event.target.value)
                            }
                            placeholder={intl.formatMessage(i18n.entryTagsPlaceholder)}
                          />
                        </label>
                        <label className="block text-xs text-text-secondary">
                          {intl.formatMessage(i18n.entryContent)}
                          <textarea
                            value={editingContent}
                            onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                              setEditingContent(event.target.value)
                            }
                            rows={4}
                            className="mt-1 w-full rounded-md border border-border-primary bg-background-primary p-2 font-sans text-sm text-text-primary"
                          />
                        </label>
                        <div className="flex gap-2">
                          <Button size="sm" onClick={() => void handleSaveEntry()}>
                            <Save className="h-4 w-4" />
                            {intl.formatMessage(i18n.saveEntryEdit)}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditingEntryId(null)}
                          >
                            {intl.formatMessage(i18n.cancelEntryEdit)}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            {entry.tags.length > 0 && (
                              <div className="mb-1 flex flex-wrap gap-1">
                                {entry.tags.map((tag) => (
                                  <Badge key={tag}>{tag}</Badge>
                                ))}
                              </div>
                            )}
                            <pre className="whitespace-pre-wrap font-sans">
                              {entry.content}
                            </pre>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <Button
                              size="xs"
                              variant="ghost"
                              shape="round"
                              aria-label={intl.formatMessage(i18n.editEntry)}
                              onClick={() => startEditEntry(entry)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              shape="round"
                              aria-label={intl.formatMessage(i18n.deleteEntry)}
                              onClick={() => void handleDeleteEntry(entry)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>

              <div className="space-y-1 border-t border-border-primary pt-3">
                <label htmlFor="memory-raw-editor" className="text-xs text-text-secondary">
                  {intl.formatMessage(i18n.raw)}
                </label>
                <textarea
                  id="memory-raw-editor"
                  value={raw}
                  onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                    setRaw(event.target.value)
                  }
                  rows={6}
                  className="w-full rounded-md border border-border-primary bg-background-primary p-2 font-mono text-xs text-text-primary"
                />
                <p className="text-xs text-text-secondary">
                  {intl.formatMessage(i18n.rawHint)}
                </p>
                <Button size="sm" onClick={handleSave}>
                  <Save className="h-4 w-4" />
                  {intl.formatMessage(i18n.save)}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
