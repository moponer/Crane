/**
 * Extensions that shipped in earlier Crane builds but whose backing feature is
 * gone. They can survive in user configs and session snapshots, so both the
 * config sync and the session loader prune them and the UI filters them out.
 */
const RETIRED_EXTENSION_NAMES = new Set([
  'hx-modules',
  'hx-model',
  'computercontroller',
  'crane-desktop-ops',
  'open-computer-use',
]);

export function normalizeExtensionName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

export function isRetiredExtensionName(name: string | undefined | null): boolean {
  return !!name && RETIRED_EXTENSION_NAMES.has(normalizeExtensionName(name));
}
