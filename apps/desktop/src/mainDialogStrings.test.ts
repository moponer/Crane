import { describe, expect, it } from 'vitest';
import { getMainDialogStrings, mainDialogLanguage } from './mainDialogStrings';

describe('mainDialogLanguage', () => {
  it('treats any simplified Chinese tag as zh-CN', () => {
    expect(mainDialogLanguage('zh-CN')).toBe('zh-CN');
    expect(mainDialogLanguage('zh')).toBe('zh-CN');
    expect(mainDialogLanguage('zh_Hans_CN')).toBe('zh-CN');
  });

  it('detects traditional Chinese tags', () => {
    expect(mainDialogLanguage('zh-TW')).toBe('zh-TW');
    expect(mainDialogLanguage('zh_Hant')).toBe('zh-TW');
    expect(mainDialogLanguage('zh-HK')).toBe('zh-TW');
  });

  it('falls back to English for other locales and missing values', () => {
    expect(mainDialogLanguage('pt-BR')).toBe('en');
    expect(mainDialogLanguage('en-US')).toBe('en');
    expect(mainDialogLanguage(null)).toBe('en');
    expect(mainDialogLanguage(undefined)).toBe('en');
  });
});

describe('getMainDialogStrings', () => {
  it('returns English strings for unsupported locales', () => {
    const strings = getMainDialogStrings('fr');
    expect(strings.quit).toBe('Quit');
    expect(strings.selectWorkflowTitle).toBe('Select a workflow');
  });

  it('returns simplified Chinese strings and keeps placeholders dynamic', () => {
    const strings = getMainDialogStrings('zh-CN');
    expect(strings.selectWorkflowTitle).toBe('选择工作流');
    expect(strings.externalBackendUnreachableMessage('https://example.test')).toBe(
      '无法连接到外部后端：https://example.test'
    );
    expect(strings.failedToCreateMainWindow('boom')).toBe('创建主窗口失败：boom');
  });

  it('returns traditional Chinese strings for zh-TW', () => {
    const strings = getMainDialogStrings('zh-TW');
    expect(strings.selectWorkflowTitle).toBe('選擇工作流程');
    expect(strings.couldNotOpenDirectory('C:\\tmp')).toBe('無法開啟目錄：C:\\tmp');
  });

  it('localizes update-ready notifications and keeps the version dynamic', () => {
    expect(getMainDialogStrings('zh-CN').updateReadyTitle).toBe('更新已就绪');
    expect(getMainDialogStrings('zh-CN').updateReadyBody('1.61.20')).toContain('1.61.20');
    expect(getMainDialogStrings('en').updateReadyTitle).toBe('Update Ready');
    expect(getMainDialogStrings('en').updateReadyBody('1.61.20')).toContain('1.61.20');
  });
});
