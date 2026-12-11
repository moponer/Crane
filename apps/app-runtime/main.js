// Crane App Runtime — 精简 Electron 运行时主进程。
// 目标：把单个 Crane 应用（MCP server + UI）作为独立可执行程序运行，不依赖 Crane/引擎。
// - 以子进程方式启动应用自带的 MCP server（打包在 resources/app-server.exe，stdio JSON-RPC）。
// - 开一个无边框窗口，由渲染层自绘「应用自己的」标题栏，加载应用 UI。
// - 渲染层通过 IPC 把 UI 的 MCP 请求（initialize / tools/call / resources/read…）转给 MCP server。

const { app, BrowserWindow, ipcMain, nativeTheme, shell, dialog } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

function logline(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try {
    fs.appendFileSync(path.join(require('node:os').tmpdir(), 'crane-app-runtime.log'), line);
  } catch {
    /* ignore */
  }
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'runtime.log'), line);
  } catch {
    /* ignore */
  }
}
process.on('uncaughtException', (e) => logline('uncaughtException: ' + (e && e.stack ? e.stack : e)));
process.on('unhandledRejection', (e) => logline('unhandledRejection: ' + (e && e.stack ? e.stack : e)));
logline('--- runtime start, packaged=' + app.isPackaged + ' resourcesPath=' + process.resourcesPath);

const isDev = !app.isPackaged;

function resourcePath(name) {
  return isDev
    ? path.join(__dirname, 'resources', name)
    : path.join(process.resourcesPath, name);
}

function readManifest() {
  const candidates = [resourcePath('manifest.json'), path.join(__dirname, 'resources', 'manifest.json')];
  for (const p of candidates) {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      /* try next */
    }
  }
  return { appName: 'Crane App', width: 900, height: 680 };
}

const manifest = readManifest();

// ---- 极简 MCP stdio JSON-RPC 客户端 ----
let nextId = 1;
const pending = new Map();
let child = null;
let stdoutBuf = '';

function startServer() {
  const bin = resourcePath('app-server.exe');
  logline('startServer bin=' + bin + ' exists=' + fs.existsSync(bin));
  child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', (e) => logline('server spawn error: ' + e.message));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
        else resolve(msg.result);
      }
    }
  });
  child.on('exit', (code) => {
    for (const { reject } of pending.values()) reject(new Error(`MCP server exited (${code})`));
    pending.clear();
  });
}

function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!child) return reject(new Error('MCP server not started'));
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

let initialized = null;
async function ensureInitialized() {
  if (!initialized) {
    initialized = rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'crane-app-runtime', version: '1.0.0' },
    }).then(() => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return true;
    });
  }
  return initialized;
}

// ---- 窗口 ----
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: manifest.width ?? 900,
    height: manifest.height ?? 680,
    resizable: manifest.resizable ?? true,
    frame: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191919' : '#ffffff',
    icon: resourcePath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  logline('createWindow done; loading renderer');
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => logline('did-fail-load ' + code + ' ' + desc));
  mainWindow.on('closed', () => logline('window closed'));
}

// ---- IPC ----
ipcMain.handle('crane:manifest', () => ({
  appName: manifest.appName || manifest.name || 'Crane App',
  theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  splash: manifest.splash ?? null,
  titleBar: manifest.titleBar === 'app' ? 'app' : 'host',
}));

ipcMain.handle('crane:ui-html', () => {
  const htmlName = manifest.uiHtml || 'ui.html';
  try {
    return fs.readFileSync(resourcePath(htmlName), 'utf8');
  } catch {
    return '<html><body style="font-family:sans-serif;padding:24px;color:#888">未找到应用界面资源 (ui.html)</body></html>';
  }
});

ipcMain.handle('crane:rpc', async (_event, { method, params }) => {
  await ensureInitialized();
  if (method === 'tools/list') return rpc('tools/list', params);
  if (method === 'resources/list') return rpc('resources/list', params);
  if (method === 'resources/read') return rpc('resources/read', params);
  return rpc(method, params);
});

ipcMain.handle('crane:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url);
});

// ---- 本地文件 / 对话框 / 路径能力（应用 UI 经桥调用）----
ipcMain.handle('crane:fs', async (_event, { op, ...args }) => {
  switch (op) {
    case 'read': {
      const encoding = args.encoding === 'base64' ? null : args.encoding || 'utf8';
      if (encoding === null) return { data: (await fsp.readFile(args.path)).toString('base64') };
      return { data: await fsp.readFile(args.path, encoding) };
    }
    case 'write':
      await fsp.writeFile(args.path, args.data ?? '', args.encoding === 'base64' ? undefined : args.encoding || 'utf8');
      return {};
    case 'append':
      await fsp.appendFile(args.path, args.data ?? '');
      return {};
    case 'readdir': {
      const entries = await fsp.readdir(args.path, { withFileTypes: true });
      return {
        entries: entries.map((e) => ({
          name: e.name,
          isFile: e.isFile(),
          isDirectory: e.isDirectory(),
        })),
      };
    }
    case 'mkdir':
      await fsp.mkdir(args.path, { recursive: args.recursive !== false });
      return {};
    case 'remove':
      await fsp.rm(args.path, { recursive: args.recursive !== false, force: args.force !== false });
      return {};
    case 'rename':
      await fsp.rename(args.from, args.to);
      return {};
    case 'copy':
      await fsp.cp(args.from, args.to, { recursive: args.recursive !== false });
      return {};
    case 'stat': {
      const s = await fsp.stat(args.path);
      return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs };
    }
    case 'exists':
      return { exists: fs.existsSync(args.path) };
    default:
      throw new Error('未知 fs 操作: ' + op);
  }
});

ipcMain.handle('crane:dialog', async (_event, { op, options }) => {
  const opts = options || {};
  if (op === 'open') {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: opts.title,
      defaultPath: opts.defaultPath,
      filters: opts.filters,
      properties: opts.properties || (opts.directory ? ['openDirectory'] : ['openFile']),
    });
    return { canceled: res.canceled, paths: res.filePaths };
  }
  if (op === 'save') {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: opts.title,
      defaultPath: opts.defaultPath,
      filters: opts.filters,
    });
    return { canceled: res.canceled, path: res.filePath };
  }
  throw new Error('未知 dialog 操作: ' + op);
});

ipcMain.handle('crane:path', (_event, { op, ...args }) => {
  switch (op) {
    case 'home':
      return { value: app.getPath('home') };
    case 'cwd':
      return { value: process.cwd() };
    case 'sep':
      return { value: path.sep };
    case 'join':
      return { value: path.join(...(args.parts || [])) };
    case 'dirname':
      return { value: path.dirname(args.path) };
    case 'basename':
      return { value: path.basename(args.path) };
    case 'appPath':
      return { value: app.getPath(args.name || 'userData') };
    default:
      throw new Error('未知 path 操作: ' + op);
  }
});


ipcMain.on('window-controls:minimize', () => mainWindow?.minimize());
ipcMain.on('window-controls:maximize-toggle', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('window-controls:close', () => mainWindow?.close());

app.whenReady().then(() => {
  logline('app ready');
  startServer();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((e) => logline('whenReady error: ' + (e && e.stack ? e.stack : e)));

app.on('window-all-closed', () => {
  logline('window-all-closed');
  if (child) child.kill();
  if (process.platform !== 'darwin') app.quit();
});
