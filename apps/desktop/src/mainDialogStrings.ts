// Native dialogs and notifications in the main process cannot reach the renderer
// i18n catalogs, so they get a small table of their own. Locales without an entry
// fall back to English, matching the menu translation behavior.

export type MainDialogLanguage = 'zh-CN' | 'zh-TW' | 'en';

export interface MainDialogStrings {
  quit: string;
  ok: string;
  externalBackendMisconfiguredTitle: string;
  externalBackendInvalidEnvironment: string;
  externalBackendFingerprintRequiresHttps: string;
  externalBackendFingerprintHttpsDetail: string;
  disableExternalBackendAndRetry: string;
  externalBackendUnreachableTitle: string;
  externalBackendUnreachableMessage: (url: string) => string;
  externalBackendInvalidUrl: string;
  craneFailedToStartTitle: string;
  backendFailedToStart: string;
  backendDetailLabel: string;
  backendName: string;
  readinessCheckDetailLabel: string;
  startupErrorDetailLabel: string;
  selectWorkflowTitle: string;
  workflowFileFilter: string;
  importSessionTitle: string;
  sessionFileFilter: string;
  allFilesFilter: string;
  craneErrorTitle: string;
  failedToCreateMainWindow: (reason: string) => string;
  couldNotOpenDirectory: (name: string) => string;
  updateReadyTitle: string;
  updateReadyBody: (version: string) => string;
}

const en: MainDialogStrings = {
  quit: 'Quit',
  ok: 'OK',
  externalBackendMisconfiguredTitle: 'External Backend Misconfigured',
  externalBackendInvalidEnvironment: 'The external backend environment is invalid.',
  externalBackendFingerprintRequiresHttps:
    'Certificate fingerprint requires an HTTPS external backend URL.',
  externalBackendFingerprintHttpsDetail:
    'Use an https:// URL or remove the configured certificate fingerprint.',
  disableExternalBackendAndRetry: 'Disable External Backend & Retry',
  externalBackendUnreachableTitle: 'External Backend Unreachable',
  externalBackendUnreachableMessage: (url) => `Could not connect to external backend at ${url}`,
  externalBackendInvalidUrl: 'The external backend URL is invalid.',
  craneFailedToStartTitle: 'Crane Failed to Start',
  backendFailedToStart: 'The backend server failed to start.',
  backendDetailLabel: 'Backend',
  backendName: 'Crane engine',
  readinessCheckDetailLabel: 'Readiness check',
  startupErrorDetailLabel: 'Startup error',
  selectWorkflowTitle: 'Select a workflow',
  workflowFileFilter: 'Workflow files (YAML)',
  importSessionTitle: 'Import session',
  sessionFileFilter: 'Session files',
  allFilesFilter: 'All files',
  craneErrorTitle: 'Crane Error',
  failedToCreateMainWindow: (reason) => `Failed to create main window: ${reason}`,
  couldNotOpenDirectory: (name) => `Could not open directory: ${name}`,
  updateReadyTitle: 'Update Ready',
  updateReadyBody: (version) =>
    `Version ${version} will be installed when you quit Crane. Click to install now.`,
};

const zhCN: MainDialogStrings = {
  quit: '退出',
  ok: '确定',
  externalBackendMisconfiguredTitle: '外部后端配置有误',
  externalBackendInvalidEnvironment: '外部后端的环境配置无效。',
  externalBackendFingerprintRequiresHttps: '设置证书指纹时，外部后端必须使用 HTTPS 地址。',
  externalBackendFingerprintHttpsDetail: '请改用 https:// 地址，或移除已配置的证书指纹。',
  disableExternalBackendAndRetry: '停用外部后端并重试',
  externalBackendUnreachableTitle: '无法连接外部后端',
  externalBackendUnreachableMessage: (url) => `无法连接到外部后端：${url}`,
  externalBackendInvalidUrl: '外部后端的 URL 无效。',
  craneFailedToStartTitle: 'Crane 启动失败',
  backendFailedToStart: '后端服务启动失败。',
  backendDetailLabel: '后端',
  backendName: 'Crane 引擎',
  readinessCheckDetailLabel: '就绪检查',
  startupErrorDetailLabel: '启动错误',
  selectWorkflowTitle: '选择工作流',
  workflowFileFilter: '工作流文件（YAML）',
  importSessionTitle: '导入会话',
  sessionFileFilter: '会话文件',
  allFilesFilter: '所有文件',
  craneErrorTitle: 'Crane 出错',
  failedToCreateMainWindow: (reason) => `创建主窗口失败：${reason}`,
  couldNotOpenDirectory: (name) => `无法打开目录：${name}`,
  updateReadyTitle: '更新已就绪',
  updateReadyBody: (version) => `退出 Crane 时将安装 ${version} 版本。点击即可立即安装。`,
};

const zhTW: MainDialogStrings = {
  quit: '結束',
  ok: '確定',
  externalBackendMisconfiguredTitle: '外部後端設定有誤',
  externalBackendInvalidEnvironment: '外部後端的環境設定無效。',
  externalBackendFingerprintRequiresHttps: '設定憑證指紋時，外部後端必須使用 HTTPS 位址。',
  externalBackendFingerprintHttpsDetail: '請改用 https:// 位址，或移除已設定的憑證指紋。',
  disableExternalBackendAndRetry: '停用外部後端並重試',
  externalBackendUnreachableTitle: '無法連線外部後端',
  externalBackendUnreachableMessage: (url) => `無法連線到外部後端：${url}`,
  externalBackendInvalidUrl: '外部後端的 URL 無效。',
  craneFailedToStartTitle: 'Crane 啟動失敗',
  backendFailedToStart: '後端服務啟動失敗。',
  backendDetailLabel: '後端',
  backendName: 'Crane 引擎',
  readinessCheckDetailLabel: '就緒檢查',
  startupErrorDetailLabel: '啟動錯誤',
  selectWorkflowTitle: '選擇工作流程',
  workflowFileFilter: '工作流程檔案（YAML）',
  importSessionTitle: '匯入工作階段',
  sessionFileFilter: '工作階段檔案',
  allFilesFilter: '所有檔案',
  craneErrorTitle: 'Crane 發生錯誤',
  failedToCreateMainWindow: (reason) => `建立主視窗失敗：${reason}`,
  couldNotOpenDirectory: (name) => `無法開啟目錄：${name}`,
  updateReadyTitle: '更新已就緒',
  updateReadyBody: (version) => `結束 Crane 時將安裝 ${version} 版本。點擊即可立即安裝。`,
};

/** Maps a locale tag such as `zh-TW`, `zh_Hant` or `pt-BR` to a supported dialog language. */
export function mainDialogLanguage(locale: string | null | undefined): MainDialogLanguage {
  const lower = (locale ?? '').replace(/_/g, '-').toLowerCase();
  if (/(^|-)hant($|-)/.test(lower) || /^zh-(tw|hk|mo)($|-)/.test(lower)) {
    return 'zh-TW';
  }
  if (lower === 'zh' || lower.startsWith('zh-')) {
    return 'zh-CN';
  }
  return 'en';
}

export function getMainDialogStrings(locale: string | null | undefined): MainDialogStrings {
  switch (mainDialogLanguage(locale)) {
    case 'zh-CN':
      return zhCN;
    case 'zh-TW':
      return zhTW;
    default:
      return en;
  }
}
