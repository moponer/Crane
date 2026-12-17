/** 取文件路径的所在目录（兼容 / 与 \）。 */
export function dirName(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (index < 0) return filePath;
  if (index === 2 && filePath[1] === ':') return filePath.slice(0, 3); // C:\file → C:\
  return filePath.slice(0, index);
}
