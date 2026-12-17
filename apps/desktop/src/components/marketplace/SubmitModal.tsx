// 账号投稿弹窗：收集本地扩展目录与元数据，主进程打包附 Bearer 提交云端审核。
// token 全程留在主进程；本组件只收集用户输入与展示结果。

import { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { BaseModal } from '../ui/BaseModal';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { toastService } from '../../toasts';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: { id: 'marketplaceSubmit.title', defaultMessage: 'Submit extension' },
  description: {
    id: 'marketplaceSubmit.description',
    defaultMessage:
      'Upload a local extension directory for review. After approval it appears in the marketplace.',
  },
  signInRequired: {
    id: 'marketplaceSubmit.signInRequired',
    defaultMessage: 'Sign in with your Crane account (Settings → Remote) before submitting.',
  },
  dirLabel: { id: 'marketplaceSubmit.dirLabel', defaultMessage: 'Extension directory' },
  idLabel: { id: 'marketplaceSubmit.idLabel', defaultMessage: 'ID' },
  nameLabel: { id: 'marketplaceSubmit.nameLabel', defaultMessage: 'Name' },
  versionLabel: { id: 'marketplaceSubmit.versionLabel', defaultMessage: 'Version' },
  titleLabel: { id: 'marketplaceSubmit.titleLabel', defaultMessage: 'Title' },
  descriptionLabel: {
    id: 'marketplaceSubmit.descriptionLabel',
    defaultMessage: 'Description',
  },
  authorLabel: { id: 'marketplaceSubmit.authorLabel', defaultMessage: 'Author (optional)' },
  tagsLabel: { id: 'marketplaceSubmit.tagsLabel', defaultMessage: 'Tags (comma separated)' },
  cmdLabel: { id: 'marketplaceSubmit.cmdLabel', defaultMessage: 'Command' },
  argsLabel: {
    id: 'marketplaceSubmit.argsLabel',
    defaultMessage: 'Args template (comma separated)',
  },
  installDeps: {
    id: 'marketplaceSubmit.installDeps',
    defaultMessage: 'Run npm install after download',
  },
  submit: { id: 'marketplaceSubmit.submit', defaultMessage: 'Submit for review' },
  submitting: { id: 'marketplaceSubmit.submitting', defaultMessage: 'Submitting…' },
  cancel: { id: 'marketplaceSubmit.cancel', defaultMessage: 'Cancel' },
  success: {
    id: 'marketplaceSubmit.success',
    defaultMessage: 'Submitted for review',
  },
  failed: { id: 'marketplaceSubmit.failed', defaultMessage: 'Submit failed' },
});

export interface SubmitModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitted?: () => void;
}

export default function SubmitModal({ isOpen, onClose, onSubmitted }: SubmitModalProps) {
  const intl = useIntl();
  const [signedIn, setSignedIn] = useState(false);
  const [dir, setDir] = useState('');
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [version, setVersion] = useState('0.1.0');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [author, setAuthor] = useState('');
  const [tags, setTags] = useState('');
  const [cmd, setCmd] = useState('node');
  const [argsTemplate, setArgsTemplate] = useState('${EXTENSION_DIR}/index.js');
  const [installDeps, setInstallDeps] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    window.electron.account
      .status()
      .then((status) => {
        if (!cancelled) setSignedIn(status.isLoggedIn);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const canSubmit =
    signedIn &&
    !submitting &&
    dir.trim() !== '' &&
    /^[a-z][a-z0-9._-]*$/.test(id.trim()) &&
    name.trim() !== '' &&
    version.trim() !== '' &&
    title.trim() !== '' &&
    description.trim() !== '';

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      await window.electron.marketplaceSubmit({
        dir: dir.trim(),
        id: id.trim(),
        name: name.trim(),
        version: version.trim(),
        title: title.trim(),
        description: description.trim(),
        ...(author.trim() ? { author: author.trim() } : {}),
        ...(tags.trim()
          ? { tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) }
          : {}),
        ...(cmd.trim() ? { cmd: cmd.trim() } : {}),
        ...(argsTemplate.trim()
          ? { argsTemplate: argsTemplate.split(',').map((arg) => arg.trim()) }
          : {}),
        ...(installDeps ? { installDeps: true } : {}),
      });
      toastService.success({
        title: intl.formatMessage(i18n.success),
        msg: intl.formatMessage(i18n.success),
      });
      onClose();
      onSubmitted?.();
    } catch (error) {
      toastService.handleError(
        intl.formatMessage(i18n.failed),
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BaseModal
      isOpen={isOpen}
      widthClassName="w-[760px] max-w-[calc(100vw-32px)]"
      title={intl.formatMessage(i18n.title)}
      actions={
        <div className="flex items-center justify-end gap-2 border-t border-border-secondary px-8 py-4">
          <Button variant="outline" onClick={onClose} disabled={submitting}>
            {intl.formatMessage(i18n.cancel)}
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={!canSubmit}>
            <Upload className="size-4" />
            {submitting
              ? intl.formatMessage(i18n.submitting)
              : intl.formatMessage(i18n.submit)}
          </Button>
        </div>
      }
    >
      <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
        <p className="text-xs leading-5 text-text-secondary">
          {intl.formatMessage(i18n.description)}
        </p>
        {!signedIn ? (
          <p className="rounded-md border border-border-danger/40 bg-background-info/10 px-3 py-2 text-xs leading-5 text-text-danger">
            {intl.formatMessage(i18n.signInRequired)}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          {(
            [
              [i18n.dirLabel, dir, setDir, 'D:\\extensions\\my-ext'],
              [i18n.idLabel, id, setId, 'my-ext'],
              [i18n.nameLabel, name, setName, 'my-ext'],
              [i18n.versionLabel, version, setVersion, '0.1.0'],
              [i18n.titleLabel, title, setTitle, ''],
              [i18n.authorLabel, author, setAuthor, ''],
              [i18n.tagsLabel, tags, setTags, 'tools, example'],
              [i18n.cmdLabel, cmd, setCmd, 'node'],
              [i18n.argsLabel, argsTemplate, setArgsTemplate, '${EXTENSION_DIR}/index.js'],
            ] as const
          ).map(([label, value, setter, placeholder]) => {
            const wide = label.id === i18n.dirLabel.id || label.id === i18n.argsLabel.id;
            return (
              <div key={label.id} className={wide ? 'col-span-2 space-y-1' : 'space-y-1'}>
                <label
                  className="text-sm font-medium text-text-primary"
                  htmlFor={`submit-${label.id}`}
                >
                  {intl.formatMessage(label)}
                </label>
                <Input
                  id={`submit-${label.id}`}
                  value={value}
                  onChange={(event) => setter(event.target.value)}
                  placeholder={placeholder}
                  spellCheck={false}
                />
              </div>
            );
          })}
        </div>

        <div className="space-y-1">
          <label
            className="text-sm font-medium text-text-primary"
            htmlFor="submit-description"
          >
            {intl.formatMessage(i18n.descriptionLabel)}
          </label>
          <Input
            id="submit-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            spellCheck={false}
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            checked={installDeps}
            onChange={(event) => setInstallDeps(event.target.checked)}
          />
          {intl.formatMessage(i18n.installDeps)}
        </label>
      </div>
    </BaseModal>
  );
}
