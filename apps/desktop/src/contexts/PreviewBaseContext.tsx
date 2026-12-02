import { createContext, useContext } from 'react';

/** 当前会话的工作目录：用于解析消息里的相对文件路径。 */
export const PreviewBaseContext = createContext<string | undefined>(undefined);

export function usePreviewBase(): string | undefined {
  return useContext(PreviewBaseContext);
}
