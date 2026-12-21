import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getPayload: vi.fn(),
  onPayload: vi.fn(
    (_callback: (p: import('../../screenshot/types').ScreenshotDisplayPayload | null) => void) =>
      () => {}
  ),
  windowAt: vi.fn(),
  ready: vi.fn(),
  cancel: vi.fn(),
  complete: vi.fn(),
}));

vi.mock('../../i18n', () => ({
  defineMessages: (messages: Record<string, { id: string; defaultMessage: string }>) => messages,
  useIntl: () => ({
    formatMessage: ({ defaultMessage }: { defaultMessage: string }) => defaultMessage,
  }),
}));

vi.mock('../../utils', () => ({ cn: (...args: unknown[]) => args.filter(Boolean).join(' ') }));
vi.mock('../../utils/analytics', () => ({}));

// Attach the `window.electron.screenshot` bridge the overlay uses, keeping the
// real jsdom window (event listeners, Image, canvas) and the global test
// window.electron stub intact.
beforeEach(() => {
  // jsdom has no 2D canvas: give buildExportCanvas enough to reach complete().
  const ctx = new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'imageSmoothingEnabled' ? true : typeof prop === 'symbol' ? undefined : vi.fn(),
      set: () => true,
    }
  );
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => ctx
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AAA');

  Object.assign(window.electron as Record<string, unknown>, {
    screenshot: {
      getPayload: mocks.getPayload,
      onPayload: mocks.onPayload,
      windowAt: mocks.windowAt,
      ready: mocks.ready,
      cancel: mocks.cancel,
      complete: mocks.complete,
      start: vi.fn(),
    },
  });
  vi.clearAllMocks();
  mocks.onPayload.mockReturnValue(() => {});
  mocks.getPayload.mockResolvedValue(makePayload());
  mocks.windowAt.mockResolvedValue(WINDOW_HIT);
});

import ScreenshotOverlay from './ScreenshotOverlay';
import type { ScreenshotDisplayPayload } from '../../screenshot/types';

function makePayload(): ScreenshotDisplayPayload {
  return {
    displayId: 1,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    scaleFactor: 1,
    // 1x1 transparent PNG — enough for `new Image()` to decode.
    imageDataUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    cursor: { x: 400, y: 300 },
    isPrimary: true,
  };
}

const WINDOW_HIT = { x: 32, y: 40, width: 300, height: 200, title: 'Hit window' };

async function renderOverlay() {
  const utils = render(<ScreenshotOverlay />);
  // The preselect effect runs once the payload resolves and the component
  // re-renders — a plain timer flush is enough for it to have fired.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 100));
  });
  return utils;
}

describe('ScreenshotOverlay cursor-window preselect', () => {
  it('preselects the window under the cursor for the first capture', async () => {
    const { container } = await renderOverlay();
    expect(container.querySelector('canvas')).toBeTruthy();
    // The preselect effect fired windowAt with the local cursor coordinates.
    expect(mocks.windowAt).toHaveBeenCalledWith(400, 300);
  });

  it('re-runs the preselect when a reused overlay window receives a second frame', async () => {
    // Simulates a prewarmed overlay window: onPayload delivers a second frame
    // (the main process hides but does not destroy these windows).
    let deliverPayload: ((payload: ScreenshotDisplayPayload) => void) | undefined;
    mocks.onPayload.mockImplementation((callback: (p: ScreenshotDisplayPayload) => void) => {
      deliverPayload = callback;
      return () => {};
    });

    await renderOverlay();
    expect(mocks.windowAt).toHaveBeenCalledTimes(1);

    // Second capture on the same (reused) window.
    mocks.windowAt.mockClear();
    await act(async () => {
      deliverPayload?.(makePayload());
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });

    // Before the fix, autoSelectedRef stayed true and windowAt was never
    // called again for the second frame.
    expect(mocks.windowAt).toHaveBeenCalledWith(400, 300);
  });
});

describe('ScreenshotOverlay copy after a reused frame', () => {
  it('re-enables Copy when the prewarmed window receives the next frame', async () => {
    // jsdom does not decode images; drive image.onload synchronously so
    // imageRef.current is set and buildExportCanvas can produce a canvas.
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 1;
      naturalHeight = 1;
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    vi.stubGlobal('Image', FakeImage);

    let deliverPayload: ((payload: ScreenshotDisplayPayload) => void) | undefined;
    mocks.onPayload.mockImplementation((callback: (p: ScreenshotDisplayPayload) => void) => {
      deliverPayload = callback;
      return () => {};
    });
    // The copy invoke never settles here: busy stays true from this call, and
    // only the next payload may clear it.
    mocks.complete.mockReturnValue(new Promise(() => {}));

    await renderOverlay();
    const copyButton = await screen.findByRole('button', { name: 'Copy' });
    expect(copyButton).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(copyButton);
    });
    await waitFor(() => expect(mocks.complete).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();

    await act(async () => {
      deliverPayload?.(makePayload());
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });

    expect(screen.getByRole('button', { name: 'Copy' })).not.toBeDisabled();
  });
});
