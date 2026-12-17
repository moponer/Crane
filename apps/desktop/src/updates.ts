// Update feed points at our own repository (moponer/Crane). The upstream goose
// feed must never be used, or users would be upgraded back to goose.
export const UPDATES_ENABLED = true;
export const ANNOUNCEMENTS_ENABLED = false;
export const CONFIGURATION_ENABLED = true;
export const TELEMETRY_UI_ENABLED = false;
export const DICTATION_ALLOWED_PROVIDERS: string[] | null = null;
