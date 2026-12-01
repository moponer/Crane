/**
 * Shared types for the built-in screenshot tool.
 *
 * These types cross the main → renderer boundary (via IPC) and are also used by
 * the overlay UI, so they must not import anything from `electron`.
 */

export interface ScreenshotBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Everything the overlay needs to show one display's frozen frame. */
export interface ScreenshotDisplayPayload {
  /** Electron display id; overlays are one-per-display. */
  displayId: number;
  /** Display bounds in DIP (CSS pixels for the overlay window). */
  bounds: ScreenshotBounds;
  /** Device pixel ratio of the display, used to keep the capture crisp. */
  scaleFactor: number;
  /** Frozen screen image (PNG data URL) at physical resolution. */
  imageDataUrl: string;
  /** Global cursor position in DIP when the capture started. */
  cursor: { x: number; y: number };
  /** True when the display is the primary monitor (hint/preview ordering). */
  isPrimary: boolean;
}

export type ScreenshotCompleteAction = 'copy' | 'save';

export interface ScreenshotCompleteRequest {
  /** Cropped, annotated image as a PNG data URL. */
  imageDataUrl: string;
  action: ScreenshotCompleteAction;
}

/** A top-level OS window under the cursor, in overlay-local CSS pixels. */
export interface ScreenshotWindowHit {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
}
