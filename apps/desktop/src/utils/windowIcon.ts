import fsSync from 'fs';
import path from 'path';

export function getWindowIconFilename(platform: typeof process.platform): string {
  if (platform === 'darwin') {
    return 'icon.icns';
  }
  if (platform === 'win32') {
    return 'icon.ico';
  }
  return 'icon.png';
}

/**
 * 托盘图标按平台取不同素材：
 * - win32：icon.ico（白底圆角 + 墨鸟，多尺寸；透明模板图标在 Windows 上只有黑色剪影）
 * - darwin：iconTemplate.png（macOS 模板图标，系统自动反色）
 * - linux：icon.png
 */
export function getTrayIconFilename(platform: typeof process.platform): string {
  if (platform === 'win32') {
    return 'icon.ico';
  }
  if (platform === 'darwin') {
    return 'iconTemplate.png';
  }
  return 'icon.png';
}

/**
 * 在候选目录里找第一个存在的图标。目录顺序 = 优先级。
 *
 * 踩过的坑：图标实际位于打包后的 `resources/images/`（extraResource）和开发态的
 * `src/images/`，而 `__dirname/../images` 在 dev 指向 `.vite/images`、打包后指向
 * `app.asar/.vite/images`，两处都不存在 —— Windows 于是回退到默认图标。
 */
export function resolveIconPath(filename: string, dirs: string[]): string | undefined {
  return dirs.map((dir) => path.join(dir, filename)).find((p) => fsSync.existsSync(p));
}
