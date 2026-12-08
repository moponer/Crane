import React, { useState, useRef, useEffect, useCallback } from 'react';
import { toast } from 'react-toastify';
import { errorMessage } from '../../utils/conversionUtils';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  enterText: {
    id: 'inlineEditText.enterText',
    defaultMessage: 'Enter text',
  },
  failedToSave: {
    id: 'inlineEditText.failedToSave',
    defaultMessage: 'Failed to save',
  },
  clickToEdit: {
    id: 'inlineEditText.clickToEdit',
    defaultMessage: 'Click to edit',
  },
  doubleClickToEdit: {
    id: 'inlineEditText.doubleClickToEdit',
    defaultMessage: 'Double-click to edit',
  },
});

interface InlineEditTextProps {
  value: string;
  onSave: (newValue: string) => Promise<void>;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  editClassName?: string;
  onEditStart: () => void;
  onEditEnd: () => void;
  allowEmpty?: boolean;
  singleClickEdit?: boolean;
  /**
   * 外部触发进入编辑（2026-12-08）：每次数值递增就进入编辑态。
   * 让「⋯ → 重命名」这类菜单项能复用同一个行内编辑，而不用再造一个弹窗。
   */
  editSignal?: number;
}

export const InlineEditText: React.FC<InlineEditTextProps> = ({
  value,
  onSave,
  maxLength = 200,
  placeholder,
  disabled = false,
  className = '',
  editClassName = '',
  onEditStart,
  onEditEnd,
  allowEmpty = false,
  singleClickEdit = true,
  editSignal,
}) => {
  const intl = useIntl();
  const resolvedPlaceholder = placeholder ?? intl.formatMessage(i18n.enterText);
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(value);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const originalValue = useRef(value);

  useEffect(() => {
    if (!isEditing) {
      setEditValue(value);
      originalValue.current = value;
    }
  }, [value, isEditing]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const handleStartEdit = useCallback(() => {
    if (disabled || isSaving) return;
    setIsEditing(true);
    setEditValue(value);
    onEditStart();
  }, [disabled, isSaving, value, onEditStart]);

  /** 外部 editSignal 递增 → 进入编辑（菜单「重命名」复用行内编辑用） */
  const lastEditSignal = useRef<number | undefined>(editSignal);
  useEffect(() => {
    if (editSignal === undefined) return;
    if (lastEditSignal.current === undefined) {
      lastEditSignal.current = editSignal;
      return;
    }
    if (editSignal !== lastEditSignal.current) {
      lastEditSignal.current = editSignal;
      handleStartEdit();
    }
  }, [editSignal, handleStartEdit]);

  const handleCancel = useCallback(() => {
    setIsEditing(false);
    setEditValue(originalValue.current);
    onEditEnd();
  }, [onEditEnd]);

  const handleSave = useCallback(async () => {
    if (isSaving) return;

    const trimmedValue = editValue.trim();

    // Check if value unchanged
    if (trimmedValue === originalValue.current) {
      handleCancel();
      return;
    }

    // Check if empty when not allowed
    if (!allowEmpty && !trimmedValue) {
      handleCancel();
      return;
    }

    setIsSaving(true);
    try {
      await onSave(trimmedValue);
      originalValue.current = trimmedValue;
      setIsEditing(false);
      onEditEnd();
    } catch (error) {
      const errMsg = errorMessage(error, intl.formatMessage(i18n.failedToSave));
      console.error('InlineEditText save error:', errMsg);
      toast.error(errMsg);
      setEditValue(originalValue.current);
      handleCancel();
    } finally {
      setIsSaving(false);
    }
  }, [editValue, isSaving, allowEmpty, onSave, handleCancel, onEditEnd, intl]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !isSaving) {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape' && !isSaving) {
        e.preventDefault();
        handleCancel();
      }
    },
    [handleSave, handleCancel, isSaving]
  );

  const handleBlur = useCallback(() => {
    if (!isSaving) {
      handleSave();
    }
  }, [handleSave, isSaving]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setEditValue(e.target.value);
  }, []);

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (singleClickEdit) {
        e.stopPropagation();
        handleStartEdit();
      }
    },
    [singleClickEdit, handleStartEdit]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (!singleClickEdit) {
        e.stopPropagation();
        handleStartEdit();
      }
    },
    [singleClickEdit, handleStartEdit]
  );

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        value={editValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        maxLength={maxLength}
        placeholder={resolvedPlaceholder}
        disabled={isSaving}
        className={`
          w-full px-2 py-1 border rounded
          bg-background-primary text-text-primary
          border-border-info ring-2 ring-ring-info/20
          focus:outline-none focus:ring-2 focus:ring-ring-info/40
          disabled:opacity-50 disabled:cursor-not-allowed
          ${editClassName}
        `}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }

  return (
    <div
      className={`
        cursor-pointer px-2 py-1 rounded
        hover:bg-background-secondary
        transition-colors
        ${disabled ? 'opacity-50 cursor-not-allowed' : ''}
        ${className}
      `}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      title={
        disabled
          ? ''
          : singleClickEdit
            ? intl.formatMessage(i18n.clickToEdit)
            : intl.formatMessage(i18n.doubleClickToEdit)
      }
    >
      {value || <span className="text-text-tertiary italic">{resolvedPlaceholder}</span>}
    </div>
  );
};
