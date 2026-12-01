import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Badge } from '../../ui/badge';
import { defineMessages, useIntl } from '../../../i18n';
import { createEpisode, type MemoryEpisode } from '../../../utils/memoryEpisodes';

type Scope = 'global' | 'local';

const i18n = defineMessages({
  title: { id: 'memoryEpisodes.title', defaultMessage: 'Recent work (episodes)' },
  description: {
    id: 'memoryEpisodes.description',
    defaultMessage:
      'Keep short notes about what was done so future sessions can recall it. Episodes stay in this scope.',
  },
  titlePlaceholder: {
    id: 'memoryEpisodes.titlePlaceholder',
    defaultMessage: 'What did you work on?',
  },
  summaryPlaceholder: {
    id: 'memoryEpisodes.summaryPlaceholder',
    defaultMessage: 'One-line summary of the outcome',
  },
  tagsPlaceholder: {
    id: 'memoryEpisodes.tagsPlaceholder',
    defaultMessage: 'tags, comma separated',
  },
  add: { id: 'memoryEpisodes.add', defaultMessage: 'Add episode' },
  empty: { id: 'memoryEpisodes.empty', defaultMessage: 'No episodes recorded yet.' },
  delete: { id: 'memoryEpisodes.delete', defaultMessage: 'Delete episode' },
  confirmDelete: {
    id: 'memoryEpisodes.confirmDelete',
    defaultMessage: 'Delete the episode "{title}"? This cannot be undone.',
  },
  added: { id: 'memoryEpisodes.added', defaultMessage: 'Episode added' },
  deleted: { id: 'memoryEpisodes.deleted', defaultMessage: 'Episode deleted' },
  failed: { id: 'memoryEpisodes.failed', defaultMessage: 'Failed to update episodes' },
  invalid: {
    id: 'memoryEpisodes.invalid',
    defaultMessage: 'Add a title and a summary first.',
  },
});

export default function MemoryEpisodesSection({ scope }: { scope: Scope }) {
  const intl = useIntl();
  const [episodes, setEpisodes] = useState<MemoryEpisode[]>([]);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [tags, setTags] = useState('');

  const loadEpisodes = useCallback(async () => {
    try {
      setEpisodes(await window.electron.memory.listEpisodes(scope));
    } catch (error) {
      console.error(error);
      toast.error(intl.formatMessage(i18n.failed));
    }
  }, [scope, intl]);

  useEffect(() => {
    setEpisodes([]);
    void loadEpisodes();
  }, [loadEpisodes]);

  const handleAdd = useCallback(async () => {
    if (!title.trim() || !summary.trim()) {
      toast.error(intl.formatMessage(i18n.invalid));
      return;
    }
    const episode = createEpisode({
      title,
      summary,
      tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      source: 'manual',
    });
    const ok = await window.electron.memory.addEpisode(episode, scope);
    if (!ok) {
      toast.error(intl.formatMessage(i18n.failed));
      return;
    }
    setTitle('');
    setSummary('');
    setTags('');
    toast.success(intl.formatMessage(i18n.added));
    await loadEpisodes();
  }, [title, summary, tags, scope, intl, loadEpisodes]);

  const handleDelete = useCallback(
    async (episode: MemoryEpisode) => {
      if (!window.confirm(intl.formatMessage(i18n.confirmDelete, { title: episode.title }))) {
        return;
      }
      const ok = await window.electron.memory.deleteEpisode(episode.id, scope);
      if (!ok) {
        toast.error(intl.formatMessage(i18n.failed));
        return;
      }
      toast.success(intl.formatMessage(i18n.deleted));
      await loadEpisodes();
    },
    [scope, intl, loadEpisodes]
  );

  return (
    <section className="space-y-3 rounded-lg border border-border-primary p-4">
      <div>
        <h3 className="text-sm font-medium text-text-primary">
          {intl.formatMessage(i18n.title)}
        </h3>
        <p className="mt-1 text-xs text-text-secondary">
          {intl.formatMessage(i18n.description)}
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          value={title}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setTitle(event.target.value)}
          aria-label={intl.formatMessage(i18n.titlePlaceholder)}
          placeholder={intl.formatMessage(i18n.titlePlaceholder)}
        />
        <Input
          value={tags}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setTags(event.target.value)}
          aria-label={intl.formatMessage(i18n.tagsPlaceholder)}
          placeholder={intl.formatMessage(i18n.tagsPlaceholder)}
        />
      </div>
      <textarea
        value={summary}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setSummary(event.target.value)}
        aria-label={intl.formatMessage(i18n.summaryPlaceholder)}
        placeholder={intl.formatMessage(i18n.summaryPlaceholder)}
        rows={2}
        className="w-full rounded-md border border-border-primary bg-background-primary p-2 text-sm text-text-primary"
      />
      <Button size="sm" onClick={handleAdd}>
        <Plus className="h-4 w-4" />
        {intl.formatMessage(i18n.add)}
      </Button>

      <div className="space-y-2">
        {episodes.length === 0 ? (
          <p className="text-sm text-text-secondary">{intl.formatMessage(i18n.empty)}</p>
        ) : (
          [...episodes].reverse().map((episode) => (
            <div
              key={episode.id}
              className="rounded-md bg-background-tertiary p-3 text-sm text-text-primary"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{episode.title}</div>
                  <div className="text-xs text-text-secondary">
                    {new Date(episode.createdAt).toLocaleString()}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleDelete(episode)}
                  aria-label={intl.formatMessage(i18n.delete)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <p className="mt-1 whitespace-pre-wrap">{episode.summary}</p>
              {episode.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {episode.tags.map((tag) => (
                    <Badge key={tag}>{tag}</Badge>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
