import { net } from 'electron';

export interface LatestRelease {
  version: string;
  url: string;
  name: string;
}

const RELEASES_API = 'https://api.github.com/repos/moponer/Crane/releases/latest';

/** Parse `1.2.3` / `v1.2.3` into comparable numeric segments. */
export function parseVersion(version: string): number[] {
  const core = version.trim().replace(/^v/i, '').split(/[+-]/, 1)[0];
  return core
    .split('.')
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

/** True when `candidate` is newer than `current` (numeric comparison). */
export function isNewerVersion(current: string, candidate: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(candidate);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (right !== left) return right > left;
  }
  return false;
}

/** Read the latest published release from the Crane GitHub repository. */
export async function fetchLatestRelease(): Promise<LatestRelease | null> {
  try {
    const response = await net.fetch(RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Crane-Update-Check',
      },
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      tag_name?: string;
      html_url?: string;
      name?: string;
    };
    if (!payload.tag_name || !payload.html_url) return null;
    return {
      version: payload.tag_name.replace(/^v/i, ''),
      url: payload.html_url,
      name: payload.name ?? payload.tag_name,
    };
  } catch {
    return null;
  }
}
