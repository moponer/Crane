import { useState, useEffect, useMemo } from 'react';
import {
  convertToLocaleDateString,
  deleteRecipe,
  listSavedRecipes,
  recipeToYaml,
  scheduleRecipe,
  setRecipeSlashCommand,
} from '../../recipe/recipe_management';
import type { RecipeManifest } from '../../recipe';
import {
  FileText,
  Edit,
  Trash2,
  Play,
  Calendar,
  Link,
  Clock,
  Terminal,
  ExternalLink,
  Share2,
  Copy,
  Download,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { FeaturePage } from '../ui/feature-page';
import { ListRow } from '../ui/list-row';
import { EmptyState, ErrorState, LoadingState } from '../ui/state';
import { toastSuccess, toastError } from '../../toasts';
import { useEscapeKey } from '../../hooks/useEscapeKey';
import { createSession } from '../../sessions';
import { isRecipeDeclined, isRecipeParamsCancelled } from '../../acp/errors';
import ImportRecipeForm, { ImportRecipeButton } from './ImportRecipeForm';
import CreateEditRecipeModal from './CreateEditRecipeModal';
import { generateDeepLink } from '../../recipe';
import { useNavigation } from '../../hooks/useNavigation';
import { CronPicker } from '../schedule/CronPicker';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { SearchView } from '../conversation/SearchView';
import cronstrue from 'cronstrue';
import { getInitialWorkingDir } from '../../utils/workingDir';
import {
  trackRecipeDeleted,
  trackRecipeStarted,
  trackRecipeDeeplinkCopied,
  trackRecipeYamlCopied,
  trackRecipeExportedToFile,
  trackRecipeScheduled,
  trackRecipeSlashCommandSet,
  getErrorType,
} from '../../utils/analytics';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu';
import { getSearchShortcutText } from '../../utils/keyboardShortcuts';
import { errorMessage } from '../../utils/conversionUtils';
import { AppEvents } from '../../constants/events';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  deleteRecipeTitle: {
    id: 'recipesView.deleteRecipeTitle',
    defaultMessage: 'Delete Recipe',
  },
  deleteRecipeConfirm: {
    id: 'recipesView.deleteRecipeConfirm',
    defaultMessage: 'Are you sure you want to delete "{title}"?',
  },
  deleteRecipeDetail: {
    id: 'recipesView.deleteRecipeDetail',
    defaultMessage: 'Recipe file will be deleted.',
  },
  recipeDeletedSuccess: {
    id: 'recipesView.recipeDeletedSuccess',
    defaultMessage: 'Recipe deleted successfully',
  },
  deeplinkCopiedTitle: {
    id: 'recipesView.deeplinkCopiedTitle',
    defaultMessage: 'Deeplink copied',
  },
  deeplinkCopiedMsg: {
    id: 'recipesView.deeplinkCopiedMsg',
    defaultMessage: 'Recipe deeplink has been copied to clipboard',
  },
  copyFailedTitle: {
    id: 'recipesView.copyFailedTitle',
    defaultMessage: 'Copy failed',
  },
  copyDeeplinkFailedMsg: {
    id: 'recipesView.copyDeeplinkFailedMsg',
    defaultMessage: 'Failed to copy deeplink to clipboard',
  },
  yamlCopiedTitle: {
    id: 'recipesView.yamlCopiedTitle',
    defaultMessage: 'YAML copied',
  },
  yamlCopiedMsg: {
    id: 'recipesView.yamlCopiedMsg',
    defaultMessage: 'Recipe YAML has been copied to clipboard',
  },
  copyYamlFailedMsg: {
    id: 'recipesView.copyYamlFailedMsg',
    defaultMessage: 'Failed to copy recipe YAML to clipboard',
  },
  exportRecipeDialogTitle: {
    id: 'recipesView.exportRecipeDialogTitle',
    defaultMessage: 'Export Recipe',
  },
  yamlFiles: {
    id: 'recipesView.yamlFiles',
    defaultMessage: 'YAML Files',
  },
  allFiles: {
    id: 'recipesView.allFiles',
    defaultMessage: 'All Files',
  },
  recipeExportedTitle: {
    id: 'recipesView.recipeExportedTitle',
    defaultMessage: 'Recipe exported',
  },
  recipeExportedMsg: {
    id: 'recipesView.recipeExportedMsg',
    defaultMessage: 'Recipe saved to {filePath}',
  },
  exportFailedTitle: {
    id: 'recipesView.exportFailedTitle',
    defaultMessage: 'Export failed',
  },
  exportFailedMsg: {
    id: 'recipesView.exportFailedMsg',
    defaultMessage: 'Failed to export recipe to file',
  },
  scheduleSavedTitle: {
    id: 'recipesView.scheduleSavedTitle',
    defaultMessage: 'Schedule saved',
  },
  scheduleSavedMsg: {
    id: 'recipesView.scheduleSavedMsg',
    defaultMessage: 'Recipe will run {schedule}',
  },
  scheduleRemovedTitle: {
    id: 'recipesView.scheduleRemovedTitle',
    defaultMessage: 'Schedule removed',
  },
  scheduleRemovedMsg: {
    id: 'recipesView.scheduleRemovedMsg',
    defaultMessage: 'Recipe will no longer run automatically',
  },
  slashCommandSavedTitle: {
    id: 'recipesView.slashCommandSavedTitle',
    defaultMessage: 'Slash command saved',
  },
  slashCommandSavedMsg: {
    id: 'recipesView.slashCommandSavedMsg',
    defaultMessage: 'Use /{command} to run this recipe',
  },
  slashCommandRemovedTitle: {
    id: 'recipesView.slashCommandRemovedTitle',
    defaultMessage: 'Slash command removed',
  },
  slashCommandRemovedMsg: {
    id: 'recipesView.slashCommandRemovedMsg',
    defaultMessage: 'Recipe slash command has been removed',
  },
  runs: {
    id: 'recipesView.runs',
    defaultMessage: 'Runs {schedule}',
  },
  editSlashCommand: {
    id: 'recipesView.editSlashCommand',
    defaultMessage: 'Edit slash command',
  },
  addSlashCommand: {
    id: 'recipesView.addSlashCommand',
    defaultMessage: 'Add slash command',
  },
  useRecipe: {
    id: 'recipesView.useRecipe',
    defaultMessage: 'Use recipe',
  },
  openInNewWindow: {
    id: 'recipesView.openInNewWindow',
    defaultMessage: 'Open in new window',
  },
  editRecipe: {
    id: 'recipesView.editRecipe',
    defaultMessage: 'Edit recipe',
  },
  shareRecipe: {
    id: 'recipesView.shareRecipe',
    defaultMessage: 'Share recipe',
  },
  copyDeeplink: {
    id: 'recipesView.copyDeeplink',
    defaultMessage: 'Copy Deeplink',
  },
  copyYaml: {
    id: 'recipesView.copyYaml',
    defaultMessage: 'Copy YAML',
  },
  exportToFile: {
    id: 'recipesView.exportToFile',
    defaultMessage: 'Export to File',
  },
  editSchedule: {
    id: 'recipesView.editSchedule',
    defaultMessage: 'Edit schedule',
  },
  addSchedule: {
    id: 'recipesView.addSchedule',
    defaultMessage: 'Add schedule',
  },
  deleteRecipe: {
    id: 'recipesView.deleteRecipe',
    defaultMessage: 'Delete recipe',
  },
  errorLoadingRecipes: {
    id: 'recipesView.errorLoadingRecipes',
    defaultMessage: 'Error Loading Recipes',
  },
  tryAgain: {
    id: 'recipesView.tryAgain',
    defaultMessage: 'Try Again',
  },
  noSavedRecipes: {
    id: 'recipesView.noSavedRecipes',
    defaultMessage: 'No saved recipes',
  },
  noSavedRecipesDescription: {
    id: 'recipesView.noSavedRecipesDescription',
    defaultMessage: 'Saved recipes will show up here.',
  },
  noMatchingRecipes: {
    id: 'recipesView.noMatchingRecipes',
    defaultMessage: 'No matching recipes found',
  },
  adjustSearchTerms: {
    id: 'recipesView.adjustSearchTerms',
    defaultMessage: 'Try adjusting your search terms',
  },
  recipesTitle: {
    id: 'recipesView.recipesTitle',
    defaultMessage: 'Recipes',
  },
  createRecipe: {
    id: 'recipesView.createRecipe',
    defaultMessage: 'Create Recipe',
  },
  recipesDescription: {
    id: 'recipesView.recipesDescription',
    defaultMessage:
      'View and manage your saved recipes to quickly start new sessions with predefined configurations. {shortcut} to search.',
  },
  searchRecipesPlaceholder: {
    id: 'recipesView.searchRecipesPlaceholder',
    defaultMessage: 'Search recipes...',
  },
  scheduleDialogAddTitle: {
    id: 'recipesView.scheduleDialogAddTitle',
    defaultMessage: 'Add Schedule',
  },
  scheduleDialogEditTitle: {
    id: 'recipesView.scheduleDialogEditTitle',
    defaultMessage: 'Edit Schedule',
  },
  removeSchedule: {
    id: 'recipesView.removeSchedule',
    defaultMessage: 'Remove Schedule',
  },
  cancel: {
    id: 'recipesView.cancel',
    defaultMessage: 'Cancel',
  },
  save: {
    id: 'recipesView.save',
    defaultMessage: 'Save',
  },
  slashCommandTitle: {
    id: 'recipesView.slashCommandTitle',
    defaultMessage: 'Slash Command',
  },
  slashCommandDescription: {
    id: 'recipesView.slashCommandDescription',
    defaultMessage: 'Set a slash command to quickly run this recipe from any chat',
  },
  slashCommandPlaceholder: {
    id: 'recipesView.slashCommandPlaceholder',
    defaultMessage: 'command-name',
  },
  slashCommandUsageHint: {
    id: 'recipesView.slashCommandUsageHint',
    defaultMessage: 'Use /{command} in any chat to run this recipe',
  },
  remove: {
    id: 'recipesView.remove',
    defaultMessage: 'Remove',
  },
});

export default function RecipesView() {
  const intl = useIntl();
  const setView = useNavigation();
  const [savedRecipes, setSavedRecipes] = useState<RecipeManifest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRecipe, setSelectedRecipe] = useState<RecipeManifest | null>(null);
  const [showEditor, setShowEditor] = useState(false);

  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);

  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [scheduleRecipeManifest, setScheduleRecipeManifest] = useState<RecipeManifest | null>(null);
  const [scheduleCron, setScheduleCron] = useState<string>('');

  const [showSlashCommandDialog, setShowSlashCommandDialog] = useState(false);
  const [slashCommandRecipeManifest, setSlashCommandRecipeManifest] =
    useState<RecipeManifest | null>(null);
  const [slashCommand, setSlashCommand] = useState<string>('');
  const [scheduleValid, setScheduleIsValid] = useState(true);

  const [searchTerm, setSearchTerm] = useState('');

  const filteredRecipes = useMemo(() => {
    if (!searchTerm) return savedRecipes;

    const searchLower = searchTerm.toLowerCase();
    return savedRecipes.filter((recipeManifest) => {
      const { recipe, slash_command } = recipeManifest;
      const title = recipe.title?.toLowerCase() || '';
      const description = recipe.description?.toLowerCase() || '';
      const slashCmd = slash_command?.toLowerCase() || '';

      return (
        title.includes(searchLower) ||
        description.includes(searchLower) ||
        slashCmd.includes(searchLower)
      );
    });
  }, [savedRecipes, searchTerm]);

  useEffect(() => {
    loadSavedRecipes();
  }, []);

  useEscapeKey(showEditor, () => setShowEditor(false));

  const loadSavedRecipes = async () => {
    try {
      setLoading(true);
      setError(null);
      const recipeManifestResponses = await listSavedRecipes();
      setSavedRecipes(recipeManifestResponses);
    } catch (err) {
      setError(errorMessage(err, 'Failed to load recipes'));
      console.error('Failed to load saved recipes:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleStartRecipeChat = async (recipeId: string) => {
    try {
      const session = await createSession(getInitialWorkingDir(), { recipeId });
      trackRecipeStarted(true, undefined, false);

      window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED, { detail: { session } }));

      setView('pair', {
        disableAnimation: true,
        resumeSessionId: session.id,
        initialMessage: session.recipe?.prompt
          ? { msg: session.recipe.prompt, images: [] }
          : undefined,
      });
    } catch (error) {
      if (isRecipeDeclined(error) || isRecipeParamsCancelled(error)) {
        setView('chat');
        return;
      }
      console.error('Failed to load recipe:', error);
      const errorMsg = errorMessage(error, 'Failed to load recipe');
      trackRecipeStarted(false, getErrorType(error), false);
      toastError({ title: intl.formatMessage(i18n.errorLoadingRecipes), msg: errorMsg });
    }
  };

  const handleStartRecipeChatInNewWindow = async (recipeId: string) => {
    try {
      window.electron.createChatWindow({
        dir: getInitialWorkingDir(),
        viewType: 'pair',
        recipeId,
      });
      trackRecipeStarted(true, undefined, true);
    } catch (error) {
      console.error('Failed to open recipe in new window:', error);
      trackRecipeStarted(false, getErrorType(error), true);
    }
  };

  const handleDeleteRecipe = async (recipeManifest: RecipeManifest) => {
    const result = await window.electron.showMessageBox({
      type: 'warning',
      buttons: [intl.formatMessage(i18n.cancel), 'Delete'],
      defaultId: 0,
      title: intl.formatMessage(i18n.deleteRecipeTitle),
      message: intl.formatMessage(i18n.deleteRecipeConfirm, { title: recipeManifest.recipe.title }),
      detail: intl.formatMessage(i18n.deleteRecipeDetail),
    });

    if (result.response !== 1) {
      return;
    }

    try {
      await deleteRecipe(recipeManifest.id);
      trackRecipeDeleted(true);
      await loadSavedRecipes();
      toastSuccess({
        title: recipeManifest.recipe.title,
        msg: intl.formatMessage(i18n.recipeDeletedSuccess),
      });
    } catch (err) {
      console.error('Failed to delete recipe:', err);
      const errorMsg = errorMessage(err, 'Failed to delete recipe');
      trackRecipeDeleted(false, getErrorType(err));
      setError(errorMsg);
    }
  };

  const handleEditRecipe = async (recipeManifest: RecipeManifest) => {
    setSelectedRecipe(recipeManifest);
    setShowEditor(true);
  };

  const handleEditorClose = (wasSaved?: boolean) => {
    setShowEditor(false);
    setSelectedRecipe(null);
    if (wasSaved) {
      loadSavedRecipes();
    }
  };

  const handleCopyDeeplink = async (recipeManifest: RecipeManifest) => {
    try {
      const deeplink = await generateDeepLink(recipeManifest.recipe);
      await navigator.clipboard.writeText(deeplink);
      trackRecipeDeeplinkCopied(true);
      toastSuccess({
        title: intl.formatMessage(i18n.deeplinkCopiedTitle),
        msg: intl.formatMessage(i18n.deeplinkCopiedMsg),
      });
    } catch (error) {
      console.error('Failed to copy deeplink:', error);
      trackRecipeDeeplinkCopied(false, getErrorType(error));
      toastError({
        title: intl.formatMessage(i18n.copyFailedTitle),
        msg: intl.formatMessage(i18n.copyDeeplinkFailedMsg),
      });
    }
  };

  const handleCopyYaml = async (recipeManifest: RecipeManifest) => {
    try {
      const yaml = await recipeToYaml(recipeManifest.recipe);

      if (!yaml) {
        throw new Error('No YAML data returned from API');
      }

      await navigator.clipboard.writeText(yaml);
      trackRecipeYamlCopied(true);
      toastSuccess({
        title: intl.formatMessage(i18n.yamlCopiedTitle),
        msg: intl.formatMessage(i18n.yamlCopiedMsg),
      });
    } catch (error) {
      console.error('Failed to copy YAML:', error);
      trackRecipeYamlCopied(false, getErrorType(error));
      toastError({
        title: intl.formatMessage(i18n.copyFailedTitle),
        msg: intl.formatMessage(i18n.copyYamlFailedMsg),
      });
    }
  };

  const handleExportFile = async (recipeManifest: RecipeManifest) => {
    try {
      const yaml = await recipeToYaml(recipeManifest.recipe);

      if (!yaml) {
        throw new Error('No YAML data returned from API');
      }

      const sanitizedTitle = (recipeManifest.recipe.title || 'recipe')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      const filename = `${sanitizedTitle}.yaml`;

      const result = await window.electron.showSaveDialog({
        title: intl.formatMessage(i18n.exportRecipeDialogTitle),
        defaultPath: filename,
        filters: [
          { name: intl.formatMessage(i18n.yamlFiles), extensions: ['yaml', 'yml'] },
          { name: intl.formatMessage(i18n.allFiles), extensions: ['*'] },
        ],
      });

      if (!result.canceled && result.filePath) {
        await window.electron.writeFile(result.filePath, yaml);
        trackRecipeExportedToFile(true);
        toastSuccess({
          title: intl.formatMessage(i18n.recipeExportedTitle),
          msg: intl.formatMessage(i18n.recipeExportedMsg, { filePath: result.filePath }),
        });
      }
    } catch (error) {
      console.error('Failed to export recipe:', error);
      trackRecipeExportedToFile(false, getErrorType(error));
      toastError({
        title: intl.formatMessage(i18n.exportFailedTitle),
        msg: intl.formatMessage(i18n.exportFailedMsg),
      });
    }
  };

  const handleOpenScheduleDialog = (recipeManifest: RecipeManifest) => {
    setScheduleRecipeManifest(recipeManifest);
    setScheduleCron(recipeManifest.schedule_cron || '0 0 14 * * *');
    setShowScheduleDialog(true);
  };

  const handleSaveSchedule = async () => {
    if (!scheduleRecipeManifest) return;

    const action = scheduleRecipeManifest.schedule_cron ? 'edit' : 'add';

    try {
      await scheduleRecipe(scheduleRecipeManifest.id, scheduleCron);

      trackRecipeScheduled(true, action);
      toastSuccess({
        title: intl.formatMessage(i18n.scheduleSavedTitle),
        msg: intl.formatMessage(i18n.scheduleSavedMsg, { schedule: getReadableCron(scheduleCron) }),
      });

      setShowScheduleDialog(false);
      setScheduleRecipeManifest(null);
      await loadSavedRecipes();
    } catch (error) {
      console.error('Failed to save schedule:', error);
      const errorMsg = errorMessage(error, 'Failed to save schedule');
      trackRecipeScheduled(false, action, getErrorType(error));
      setError(errorMsg);
    }
  };

  const handleRemoveSchedule = async () => {
    if (!scheduleRecipeManifest) return;

    try {
      await scheduleRecipe(scheduleRecipeManifest.id, null);

      trackRecipeScheduled(true, 'remove');
      toastSuccess({
        title: intl.formatMessage(i18n.scheduleRemovedTitle),
        msg: intl.formatMessage(i18n.scheduleRemovedMsg),
      });

      setShowScheduleDialog(false);
      setScheduleRecipeManifest(null);
      await loadSavedRecipes();
    } catch (error) {
      console.error('Failed to remove schedule:', error);
      const errorMsg = errorMessage(error, 'Failed to remove schedule');
      trackRecipeScheduled(false, 'remove', getErrorType(error));
      setError(errorMsg);
    }
  };

  const handleOpenSlashCommandDialog = (recipeManifest: RecipeManifest) => {
    setSlashCommandRecipeManifest(recipeManifest);
    setSlashCommand(recipeManifest.slash_command || '');
    setShowSlashCommandDialog(true);
  };

  const handleSaveSlashCommand = async () => {
    if (!slashCommandRecipeManifest) return;

    const action = slashCommand
      ? slashCommandRecipeManifest.slash_command
        ? 'edit'
        : 'add'
      : 'remove';

    try {
      await setRecipeSlashCommand(slashCommandRecipeManifest.id, slashCommand || null);

      trackRecipeSlashCommandSet(true, action);
      toastSuccess({
        title: intl.formatMessage(i18n.slashCommandSavedTitle),
        msg: slashCommand
          ? intl.formatMessage(i18n.slashCommandSavedMsg, { command: slashCommand })
          : intl.formatMessage(i18n.slashCommandRemovedMsg),
      });

      setShowSlashCommandDialog(false);
      setSlashCommandRecipeManifest(null);
      await loadSavedRecipes();
    } catch (error) {
      console.error('Failed to save slash command:', error);
      const errorMsg = errorMessage(error, 'Failed to save slash command');
      trackRecipeSlashCommandSet(false, action, getErrorType(error));
      setError(errorMsg);
    }
  };

  const handleRemoveSlashCommand = async () => {
    if (!slashCommandRecipeManifest) return;

    try {
      await setRecipeSlashCommand(slashCommandRecipeManifest.id, null);

      trackRecipeSlashCommandSet(true, 'remove');
      toastSuccess({
        title: intl.formatMessage(i18n.slashCommandRemovedTitle),
        msg: intl.formatMessage(i18n.slashCommandRemovedMsg),
      });

      setShowSlashCommandDialog(false);
      setSlashCommandRecipeManifest(null);
      await loadSavedRecipes();
    } catch (error) {
      console.error('Failed to remove slash command:', error);
      const errorMsg = errorMessage(error, 'Failed to remove slash command');
      trackRecipeSlashCommandSet(false, 'remove', getErrorType(error));
      setError(errorMsg);
    }
  };

  const getReadableCron = (cron: string): string => {
    try {
      const cronWithoutSeconds = cron.split(' ').slice(1).join(' ');
      return cronstrue.toString(cronWithoutSeconds).toLowerCase();
    } catch {
      return cron;
    }
  };

  const RecipeItem = ({
    recipeManifestResponse,
    recipeManifestResponse: { recipe, last_modified: lastModified, schedule_cron, slash_command },
  }: {
    recipeManifestResponse: RecipeManifest;
  }) => {
    const slashCommandLabel = slash_command
      ? intl.formatMessage(i18n.editSlashCommand)
      : intl.formatMessage(i18n.addSlashCommand);
    const scheduleLabel = schedule_cron
      ? intl.formatMessage(i18n.editSchedule)
      : intl.formatMessage(i18n.addSchedule);

    return (
      <ListRow
        icon={<FileText className="size-4" />}
        title={recipe.title}
        subtitle={recipe.description}
        meta={
          <>
            <span className="flex items-center gap-1">
              <Calendar className="size-3" />
              {convertToLocaleDateString(lastModified)}
            </span>
            {schedule_cron && (
              <span className="flex items-center gap-1 text-text-info">
                <Clock className="size-3" />
                {intl.formatMessage(i18n.runs, { schedule: getReadableCron(schedule_cron) })}
              </span>
            )}
            {slash_command && <span className="text-text-info">/{slash_command}</span>}
          </>
        }
        showActions="hover"
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              onClick={() => handleOpenSlashCommandDialog(recipeManifestResponse)}
              aria-label={slashCommandLabel}
              title={slashCommandLabel}
            >
              <Terminal className="size-4" />
            </Button>
            <Button
              size="sm"
              className="size-8 p-0"
              onClick={() => handleStartRecipeChat(recipeManifestResponse.id)}
              aria-label={intl.formatMessage(i18n.useRecipe)}
              title={intl.formatMessage(i18n.useRecipe)}
            >
              <Play className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              onClick={() => handleStartRecipeChatInNewWindow(recipeManifestResponse.id)}
              aria-label={intl.formatMessage(i18n.openInNewWindow)}
              title={intl.formatMessage(i18n.openInNewWindow)}
            >
              <ExternalLink className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              onClick={() => handleEditRecipe(recipeManifestResponse)}
              aria-label={intl.formatMessage(i18n.editRecipe)}
              title={intl.formatMessage(i18n.editRecipe)}
            >
              <Edit className="size-4" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="size-8 p-0"
                  aria-label={intl.formatMessage(i18n.shareRecipe)}
                  title={intl.formatMessage(i18n.shareRecipe)}
                >
                  <Share2 className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => handleCopyDeeplink(recipeManifestResponse)}>
                  <Link className="size-4" />
                  {intl.formatMessage(i18n.copyDeeplink)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleCopyYaml(recipeManifestResponse)}>
                  <Copy className="size-4" />
                  {intl.formatMessage(i18n.copyYaml)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => handleExportFile(recipeManifestResponse)}>
                  <Download className="size-4" />
                  {intl.formatMessage(i18n.exportToFile)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              onClick={() => handleOpenScheduleDialog(recipeManifestResponse)}
              aria-label={scheduleLabel}
              title={scheduleLabel}
            >
              <Clock className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="size-8 p-0 text-text-danger hover:bg-background-danger/10 hover:text-text-danger"
              onClick={() => handleDeleteRecipe(recipeManifestResponse)}
              aria-label={intl.formatMessage(i18n.deleteRecipe)}
              title={intl.formatMessage(i18n.deleteRecipe)}
            >
              <Trash2 className="size-4" />
            </Button>
          </>
        }
      />
    );
  };

  const renderContent = () => {
    if (loading) {
      return <LoadingState rows={4} label={intl.formatMessage(i18n.recipesTitle)} />;
    }

    if (error) {
      return (
        <ErrorState
          message={
            <span className="flex flex-col gap-1">
              <span>{intl.formatMessage(i18n.errorLoadingRecipes)}</span>
              <span className="text-xs text-text-secondary">{error}</span>
            </span>
          }
          onRetry={loadSavedRecipes}
          retryLabel={intl.formatMessage(i18n.tryAgain)}
        />
      );
    }

    if (savedRecipes.length === 0) {
      return (
        <EmptyState
          icon={<FileText className="size-5" />}
          title={intl.formatMessage(i18n.noSavedRecipes)}
          description={intl.formatMessage(i18n.noSavedRecipesDescription)}
          action={
            <Button variant="outline" size="sm" onClick={() => setShowCreateDialog(true)}>
              <FileText className="size-4" />
              {intl.formatMessage(i18n.createRecipe)}
            </Button>
          }
        />
      );
    }

    if (filteredRecipes.length === 0 && searchTerm) {
      return (
        <EmptyState
          icon={<FileText className="size-5" />}
          title={intl.formatMessage(i18n.noMatchingRecipes)}
          description={intl.formatMessage(i18n.adjustSearchTerms)}
        />
      );
    }

    return (
      <div className="flex flex-col gap-0.5">
        {filteredRecipes.map((recipeManifestResponse: RecipeManifest) => (
          <RecipeItem
            key={recipeManifestResponse.id}
            recipeManifestResponse={recipeManifestResponse}
          />
        ))}
      </div>
    );
  };

  return (
    <>
      <FeaturePage
        title={intl.formatMessage(i18n.recipesTitle)}
        description={intl.formatMessage(i18n.recipesDescription, {
          shortcut: getSearchShortcutText(),
        })}
        actions={
          <>
            <Button onClick={() => setShowCreateDialog(true)} variant="outline" size="sm">
              <FileText className="size-4" />
              {intl.formatMessage(i18n.createRecipe)}
            </Button>
            <ImportRecipeButton onClick={() => setShowImportDialog(true)} />
          </>
        }
      >
        <SearchView
          onSearch={(term) => setSearchTerm(term)}
          placeholder={intl.formatMessage(i18n.searchRecipesPlaceholder)}
        >
          {renderContent()}
        </SearchView>
      </FeaturePage>

      {showEditor && selectedRecipe && (
        <CreateEditRecipeModal
          isOpen={showEditor}
          onClose={handleEditorClose}
          recipe={selectedRecipe.recipe}
          recipeId={selectedRecipe.id}
        />
      )}

      <ImportRecipeForm
        isOpen={showImportDialog}
        onClose={() => setShowImportDialog(false)}
        onSuccess={loadSavedRecipes}
      />

      {showCreateDialog && (
        <CreateEditRecipeModal
          isOpen={showCreateDialog}
          onClose={() => {
            setShowCreateDialog(false);
            loadSavedRecipes();
          }}
          isCreateMode={true}
        />
      )}

      {showScheduleDialog && scheduleRecipeManifest && (
        <Dialog open={showScheduleDialog} onOpenChange={setShowScheduleDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                {intl.formatMessage(
                  scheduleRecipeManifest.schedule_cron
                    ? i18n.scheduleDialogEditTitle
                    : i18n.scheduleDialogAddTitle
                )}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <CronPicker
                schedule={
                  scheduleRecipeManifest.schedule_cron
                    ? {
                        id: scheduleRecipeManifest.id,
                        source: '',
                        cron: scheduleRecipeManifest.schedule_cron,
                        lastRun: null,
                        currentlyRunning: false,
                        paused: false,
                      }
                    : null
                }
                onChange={setScheduleCron}
                isValid={setScheduleIsValid}
              />
              <div className="flex gap-2 justify-end">
                {scheduleRecipeManifest.schedule_cron && (
                  <Button variant="outline" onClick={handleRemoveSchedule}>
                    {intl.formatMessage(i18n.removeSchedule)}
                  </Button>
                )}
                <Button variant="outline" onClick={() => setShowScheduleDialog(false)}>
                  {intl.formatMessage(i18n.cancel)}
                </Button>
                <Button onClick={handleSaveSchedule} disabled={!scheduleValid}>
                  {intl.formatMessage(i18n.save)}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {showSlashCommandDialog && slashCommandRecipeManifest && (
        <Dialog open={showSlashCommandDialog} onOpenChange={setShowSlashCommandDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{intl.formatMessage(i18n.slashCommandTitle)}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-text-secondary mb-3">
                  {intl.formatMessage(i18n.slashCommandDescription)}
                </p>
                <div className="flex gap-2 items-center">
                  <span className="text-text-tertiary">/</span>
                  <Input
                    type="text"
                    value={slashCommand}
                    onChange={(e) => setSlashCommand(e.target.value)}
                    placeholder={intl.formatMessage(i18n.slashCommandPlaceholder)}
                    className="flex-1"
                  />
                </div>
                {slashCommand && (
                  <p className="text-xs text-text-tertiary mt-2">
                    {intl.formatMessage(i18n.slashCommandUsageHint, { command: slashCommand })}
                  </p>
                )}
              </div>

              <div className="flex gap-2 justify-end">
                {slashCommandRecipeManifest.slash_command && (
                  <Button variant="outline" onClick={handleRemoveSlashCommand}>
                    {intl.formatMessage(i18n.remove)}
                  </Button>
                )}
                <Button variant="outline" onClick={() => setShowSlashCommandDialog(false)}>
                  {intl.formatMessage(i18n.cancel)}
                </Button>
                <Button onClick={handleSaveSlashCommand}>{intl.formatMessage(i18n.save)}</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
