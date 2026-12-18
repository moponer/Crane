export async function safeJsonParse<T>(
  response: Response,
  errorMessage: string = 'Failed to parse server response'
): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(errorMessage, { cause: error });
    }
    throw error;
  }
}

export function errorMessage(err: Error | unknown, default_value?: string) {
  const acpData = acpErrorData(err);
  if (typeof acpData === 'string') {
    return acpData;
  }

  if (err instanceof Error) {
    return err.message;
  } else if (typeof err === 'object' && err !== null && 'message' in err) {
    return String(err.message);
  } else {
    return default_value || String(err);
  }
}

function acpErrorData(err: unknown): unknown {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }

  const candidate = 'error' in err && isRecord(err.error) ? err.error : err;
  return isRecord(candidate) ? candidate.data : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function formatErrorForLogging(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ''}`;
  }
  if (typeof error === 'object' && error !== null) {
    try {
      return JSON.stringify(error, null, 2);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

export async function compressImageDataUrl(dataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new globalThis.Image();
    img.onload = () => {
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const width = Math.floor(img.width * scale);
      const height = Math.floor(img.height * scale);

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Failed to get canvas context'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);

      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = dataUrl;
  });
}

export function formatAppName(name: string): string {
  const words = name.split(/[-_\s]+/).filter((word) => word.length > 0);
  let out = '';
  words.forEach((word, i) => {
    // PDF / API / PDF全能王 这类不含小写的缩写词原样保留；紧跟其后的连接符保留为 "-"
    const isAcronym = /[A-Z]/.test(word) && !/[a-z]/.test(word);
    const display = isAcronym ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    if (i === 0) out = display;
    else out += (isAcronym ? '-' : ' ') + display;
  });
  return out;
}
