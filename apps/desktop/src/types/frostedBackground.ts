export type FrostedBuiltinBackground = 'rain' | 'galaxy';

export interface FrostedBackgroundSetting {
  mode: 'default' | 'custom';
  builtin?: FrostedBuiltinBackground;
  fileName?: string;
  originalName?: string;
  size?: number;
  updatedAt?: number;
}

export type FrostedBackgroundState = FrostedBackgroundSetting;

export interface FrostedBackgroundReadResult {
  data: Uint8Array;
  mimeType: string;
  fileName: string;
}

export type PickFrostedBackgroundResult =
  | { ok: true; state: FrostedBackgroundState }
  | {
      ok: false;
      reason: 'canceled' | 'unsupported' | 'too-large' | 'copy-failed';
      maxBytes?: number;
    };
