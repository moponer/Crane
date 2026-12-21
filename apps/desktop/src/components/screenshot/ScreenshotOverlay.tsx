/**
 * Screenshot overlay: one window per display shows the frozen frame and lets the
 * user pick a region, annotate it, then copy or save the result.
 *
 * Rendered by the `screenshot` route in App.tsx.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Circle,
  Copy,
  Download,
  Grid2x2,
  MousePointer2,
  PenLine,
  Redo2,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { defineMessages, useIntl } from '../../i18n';
import {
  ANNOTATION_COLORS,
  DEFAULT_ANNOTATION_COLOR,
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_WIDTH,
  MOSAIC_BLOCK_SIZE,
  drawAnnotation,
  drawSelectionFrame,
  type Annotation,
  type ScreenshotTool,
} from '../../screenshot/annotations';
import {
  clampRectToBounds,
  formatSelectionSize,
  hitTestHandle,
  moveRect,
  pointInRect,
  rectFromPoints,
  resizeRect,
  type Point,
  type Rect,
  type ResizeHandle,
} from '../../screenshot/geometry';
import type { ScreenshotDisplayPayload } from '../../screenshot/types';
import { cn } from '../../utils';

const i18n = defineMessages({
  hint: {
    id: 'screenshot.hint',
    defaultMessage: 'Drag to select an area, click a window to capture it · Enter to copy · Esc to cancel',
  },
  hintSelected: {
    id: 'screenshot.hintSelected',
    defaultMessage: 'Drag to adjust · draw to annotate · Enter to copy · Esc to deselect',
  },
  toolSelect: { id: 'screenshot.tool.select', defaultMessage: 'Select area' },
  toolRect: { id: 'screenshot.tool.rect', defaultMessage: 'Rectangle' },
  toolEllipse: { id: 'screenshot.tool.ellipse', defaultMessage: 'Ellipse' },
  toolArrow: { id: 'screenshot.tool.arrow', defaultMessage: 'Arrow' },
  toolPen: { id: 'screenshot.tool.pen', defaultMessage: 'Pen' },
  toolText: { id: 'screenshot.tool.text', defaultMessage: 'Text' },
  toolMosaic: { id: 'screenshot.tool.mosaic', defaultMessage: 'Mosaic' },
  undo: { id: 'screenshot.undo', defaultMessage: 'Undo' },
  redo: { id: 'screenshot.redo', defaultMessage: 'Redo' },
  copy: { id: 'screenshot.copy', defaultMessage: 'Copy' },
  save: { id: 'screenshot.save', defaultMessage: 'Save' },
  cancel: { id: 'screenshot.cancel', defaultMessage: 'Cancel' },
  color: { id: 'screenshot.color', defaultMessage: 'Color' },
  textPlaceholder: { id: 'screenshot.textPlaceholder', defaultMessage: 'Type, Enter to confirm' },
  failed: { id: 'screenshot.failed', defaultMessage: 'Screenshot failed: {error}' },
});

type Interaction =
  | { kind: 'idle' }
  | { kind: 'create'; start: Point; current: Point }
  | { kind: 'move'; start: Point; current: Point; origin: Rect }
  | { kind: 'resize'; handle: ResizeHandle; origin: Rect; current: Point }
  | {
      kind: 'draw';
      tool: ScreenshotTool;
      start: Point;
      current: Point;
      points: Point[];
    };

interface ThemeColors {
  mask: string;
  border: string;
  handleFill: string;
  handleStroke: string;
}

function readThemeColors(): ThemeColors {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    mask: 'rgba(0, 0, 0, 0.2)',
    border: read('--color-background-info', '#2383e2'),
    handleFill: read('--color-background-primary', '#ffffff'),
    handleStroke: read('--color-background-info', '#2383e2'),
  };
}

function annotationForInteraction(
  interaction: Interaction,
  color: string
): Annotation | null {
  if (interaction.kind !== 'draw') return null;
  if (interaction.tool === 'rect' || interaction.tool === 'ellipse') {
    const rect = rectFromPoints(interaction.current, interaction.start);
    if (interaction.tool === 'rect') {
      return { type: 'rect', rect, color, lineWidth: DEFAULT_LINE_WIDTH };
    }
    return { type: 'ellipse', rect, color, lineWidth: DEFAULT_LINE_WIDTH };
  }
  if (interaction.tool === 'mosaic') {
    return { type: 'mosaic', rect: rectFromPoints(interaction.current, interaction.start) };
  }
  if (interaction.tool === 'arrow') {
    return { type: 'arrow', from: interaction.start, to: interaction.current, color, lineWidth: DEFAULT_LINE_WIDTH };
  }
  if (interaction.tool === 'pen') {
    return { type: 'pen', points: interaction.points, color, lineWidth: DEFAULT_LINE_WIDTH };
  }
  return null;
}

function toolCursor(tool: ScreenshotTool, hoveringSelection: boolean): string {
  if (tool !== 'select') return 'crosshair';
  return hoveringSelection ? 'move' : 'crosshair';
}

export default function ScreenshotOverlay() {
  const intl = useIntl();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [imageReady, setImageReady] = useState(false);
  const [payload, setPayload] = useState<ScreenshotDisplayPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [redoStack, setRedoStack] = useState<Annotation[]>([]);
  const [tool, setTool] = useState<ScreenshotTool>('select');
  const [color, setColor] = useState<string>(DEFAULT_ANNOTATION_COLOR);
  const [interaction, setInteraction] = useState<Interaction>({ kind: 'idle' });
  const [textDraft, setTextDraft] = useState<{ position: Point; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState('crosshair');
  const [hoverWindow, setHoverWindow] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
    title: string;
  } | null>(null);
  const hoverQueryRef = useRef(0);
  const hoverSeqRef = useRef(0);
  const payloadSeqRef = useRef(0);
  const readySentRef = useRef(false);
  // One-shot guard for the cursor-window preselect; applyPayload resets it so a
  // reused (prewarmed) overlay window re-runs the preselect for every capture.
  const autoSelectedRef = useRef(false);
  const themeColors = useMemo(() => readThemeColors(), []);

  const applyPayload = useCallback((nextPayload: ScreenshotDisplayPayload | null) => {
    const sequence = ++payloadSeqRef.current;
    setLoadError(null);
    setImageReady(false);
    setSelection(null);
    setAnnotations([]);
    setRedoStack([]);
    setTool('select');
    setTextDraft(null);
    setHoverWindow(null);
    // Prewarmed overlay windows are reused: a successful copy leaves busy
    // true, so the next frame would open with Copy disabled unless reset here.
    setBusy(false);
    imageRef.current = null;
    readySentRef.current = false;
    // Prewarmed overlay windows are reused across captures, so the one-shot
    // auto-select guard must reset for each new frame.
    autoSelectedRef.current = false;

    if (!nextPayload) {
      setPayload(null);
      return;
    }

    setPayload(nextPayload);
    const image = new Image();
    image.onload = () => {
      if (payloadSeqRef.current !== sequence) return;
      imageRef.current = image;
      setImageReady(true);
    };
    image.onerror = () => {
      if (payloadSeqRef.current === sequence) setLoadError('image-load-failed');
    };
    image.src = nextPayload.imageDataUrl;
  }, []);

  // Load the frozen frame from the main process, and listen for new frames from
  // prewarmed overlays.
  useEffect(() => {
    let cancelled = false;
    window.electron.screenshot
      .getPayload()
      .then((nextPayload) => {
        if (!cancelled) applyPayload(nextPayload);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    const unsubscribe = window.electron.screenshot.onPayload((nextPayload) => {
      applyPayload(nextPayload);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applyPayload]);

  // Preselect the window under the cursor so the common case (grab a window)
  // does not require dragging a region first. Manual selection still works.
  useEffect(() => {
    if (!payload || autoSelectedRef.current) return;
    autoSelectedRef.current = true;
    const cursorPoint = payload.cursor;
    if (!cursorPoint) return;
    const localX = cursorPoint.x - payload.bounds.x;
    const localY = cursorPoint.y - payload.bounds.y;
    if (
      localX < 0 ||
      localY < 0 ||
      localX > payload.bounds.width ||
      localY > payload.bounds.height
    ) {
      return;
    }
    let cancelled = false;
    window.electron.screenshot
      .windowAt(localX, localY)
      .then((hit) => {
        if (cancelled || !hit) return;
        setSelection((current) => current ?? hit);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const liveSelection = useMemo<Rect | null>(() => {
    if (!payload) return null;
    const bounds = { width: payload.bounds.width, height: payload.bounds.height };
    if (interaction.kind === 'create') {
      return clampRectToBounds(rectFromPoints(interaction.start, interaction.current), bounds);
    }
    if (interaction.kind === 'move') {
      return moveRect(
        interaction.origin,
        interaction.current.x - interaction.start.x,
        interaction.current.y - interaction.start.y,
        bounds
      );
    }
    if (interaction.kind === 'resize') {
      return resizeRect(interaction.origin, interaction.handle, interaction.current, bounds);
    }
    return selection;
  }, [interaction, payload, selection]);

  const draftAnnotation = useMemo(
    () => annotationForInteraction(interaction, color),
    [interaction, color]
  );

  // Redraw the canvas whenever any visual input changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = payload;
    if (!canvas || !frame) return;

    const dpr = frame.scaleFactor || window.devicePixelRatio || 1;
    const cssWidth = frame.bounds.width;
    const cssHeight = frame.bounds.height;
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.imageSmoothingEnabled = true;

    const image = imageReady ? imageRef.current : null;
    if (image) {
      ctx.drawImage(image, 0, 0, cssWidth, cssHeight);
    } else {
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, cssWidth, cssHeight);
    }

    const activeSelection = liveSelection;
    if (activeSelection) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        activeSelection.x,
        activeSelection.y,
        activeSelection.width,
        activeSelection.height
      );
      ctx.clip();
      for (const annotation of annotations) {
        drawAnnotation(ctx, annotation, { mosaicBlockSize: MOSAIC_BLOCK_SIZE });
      }
      if (draftAnnotation) {
        drawAnnotation(ctx, draftAnnotation, { mosaicBlockSize: MOSAIC_BLOCK_SIZE });
      }
      ctx.restore();
    }

    drawSelectionFrame(
      ctx,
      { width: cssWidth, height: cssHeight },
      activeSelection,
      {
        maskColor: themeColors.mask,
        borderColor: themeColors.border,
        handleFill: themeColors.handleFill,
        handleStroke: themeColors.handleStroke,
      }
    );

    if (!activeSelection && hoverWindow) {
      ctx.save();
      ctx.strokeStyle = themeColors.border;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(hoverWindow.x, hoverWindow.y, hoverWindow.width, hoverWindow.height);
      ctx.restore();
    }

    if (imageReady && !readySentRef.current) {
      readySentRef.current = true;
      // Give the compositor one frame to present the painted canvas before the
      // main process shows the window; otherwise the first visible frame is black.
      setTimeout(() => window.electron.screenshot.ready(), 30);
    }
  }, [annotations, draftAnnotation, hoverWindow, imageReady, liveSelection, payload, themeColors]);

  const pointFromEvent = useCallback((event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, []);

  const cancel = useCallback(() => {
    window.electron.screenshot.cancel();
  }, []);

  const undo = useCallback(() => {
    setAnnotations((current) => {
      if (current.length === 0) return current;
      const removed = current[current.length - 1];
      setRedoStack((stack) => [...stack, removed]);
      return current.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack((current) => {
      if (current.length === 0) return current;
      const restored = current[current.length - 1];
      setAnnotations((list) => [...list, restored]);
      return current.slice(0, -1);
    });
  }, []);

  const buildExportCanvas = useCallback((): HTMLCanvasElement | null => {
    const frame = payload;
    const image = imageRef.current;
    const area = selection;
    if (!frame || !image || !area) return null;
    const dpr = frame.scaleFactor || window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(area.width * dpr));
    canvas.height = Math.max(1, Math.round(area.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(
      image,
      area.x * dpr,
      area.y * dpr,
      area.width * dpr,
      area.height * dpr,
      0,
      0,
      area.width,
      area.height
    );

    ctx.translate(-area.x, -area.y);
    ctx.beginPath();
    ctx.rect(area.x, area.y, area.width, area.height);
    ctx.clip();
    for (const annotation of annotations) {
      drawAnnotation(ctx, annotation, { mosaicBlockSize: MOSAIC_BLOCK_SIZE });
    }
    return canvas;
  }, [annotations, payload, selection]);

  const finish = useCallback(
    async (action: 'copy' | 'save') => {
      if (busy) return;
      const canvas = buildExportCanvas();
      if (!canvas) return;
      setBusy(true);
      try {
        const result = await window.electron.screenshot.complete({
          imageDataUrl: canvas.toDataURL('image/png'),
          action,
        });
        setBusy(false);
        if (result?.ok) return;
        if (result?.error !== 'canceled') {
          setLoadError(result?.error ?? 'unknown');
        }
      } catch (error) {
        setBusy(false);
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    },
    [buildExportCanvas, busy]
  );

  const commitText = useCallback(() => {
    if (!textDraft) return;
    const text = textDraft.value.trim();
    if (text) {
      setAnnotations((current) => [
        ...current,
        {
          type: 'text',
          position: textDraft.position,
          text,
          color,
          fontSize: DEFAULT_FONT_SIZE,
        },
      ]);
      setRedoStack([]);
    }
    setTextDraft(null);
  }, [color, textDraft]);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (textDraft) {
          setTextDraft(null);
        } else {
          cancel();
        }
        return;
      }
      const inTextInput = document.activeElement?.tagName === 'TEXTAREA';
      if (inTextInput) return;

      if (event.key === 'Enter') {
        event.preventDefault();
        if (selection) void finish('copy');
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (mod && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        if (selection) void finish('copy');
        return;
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (selection) void finish('save');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [cancel, finish, redo, selection, textDraft, undo]);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !payload) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    setTextDraft(null);

    if (!selection) {
      setHoverWindow(null);
      setInteraction({ kind: 'create', start: point, current: point });
      return;
    }

    if (tool === 'select') {
      const handle = hitTestHandle(selection, point);
      if (handle) {
        setInteraction({ kind: 'resize', handle, origin: selection, current: point });
        return;
      }
      if (pointInRect(selection, point)) {
        setInteraction({ kind: 'move', start: point, current: point, origin: selection });
        return;
      }
      // Clicking outside starts a fresh selection.
      setAnnotations([]);
      setRedoStack([]);
      setSelection(null);
      setInteraction({ kind: 'create', start: point, current: point });
      return;
    }

    if (tool === 'text') {
      if (!pointInRect(selection, point)) return;
      setTextDraft({ position: point, value: '' });
      return;
    }

    setInteraction({
      kind: 'draw',
      tool,
      start: point,
      current: point,
      points: tool === 'pen' ? [point] : [],
    });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointFromEvent(event);

    if (interaction.kind === 'idle') {
      if (!selection && tool === 'select' && payload) {
        const now = Date.now();
        if (now - hoverQueryRef.current > 120) {
          hoverQueryRef.current = now;
          const sequence = ++hoverSeqRef.current;
          void window.electron.screenshot
            .windowAt(point.x, point.y)
            .then((hit) => {
              if (hoverSeqRef.current === sequence) setHoverWindow(hit);
            })
            .catch(() => {
              if (hoverSeqRef.current === sequence) setHoverWindow(null);
            });
        }
      }
      if (selection && tool === 'select') {
        const handle = hitTestHandle(selection, point);
        if (handle) {
          const cursors: Record<ResizeHandle, string> = {
            nw: 'nwse-resize',
            n: 'ns-resize',
            ne: 'nesw-resize',
            e: 'ew-resize',
            se: 'nwse-resize',
            s: 'ns-resize',
            sw: 'nesw-resize',
            w: 'ew-resize',
          };
          setCursor(cursors[handle]);
        } else {
          setCursor(toolCursor(tool, pointInRect(selection, point)));
        }
      } else {
        setCursor(toolCursor(tool, false));
      }
      return;
    }

    if (interaction.kind === 'create') {
      setInteraction({ ...interaction, current: point });
      return;
    }
    if (interaction.kind === 'move') {
      setInteraction({ ...interaction, current: point });
      return;
    }
    if (interaction.kind === 'resize') {
      setInteraction({ ...interaction, current: point });
      return;
    }
    if (interaction.kind === 'draw') {
      setInteraction({
        ...interaction,
        current: point,
        points: interaction.tool === 'pen' ? [...interaction.points, point] : interaction.points,
      });
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (interaction.kind === 'idle') return;
    const point = pointFromEvent(event);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (interaction.kind === 'create') {
      const rect = rectFromPoints(interaction.start, point);
      if (rect.width >= 4 && rect.height >= 4) {
        setSelection(rect);
        setAnnotations([]);
        setRedoStack([]);
      } else if (hoverWindow) {
        // A plain click picks the window under the cursor; dragging still
        // selects an arbitrary region.
        setSelection(hoverWindow);
        setAnnotations([]);
        setRedoStack([]);
      }
      setHoverWindow(null);
      setInteraction({ kind: 'idle' });
      return;
    }

    if (interaction.kind === 'move' || interaction.kind === 'resize') {
      if (liveSelection) setSelection(liveSelection);
      setInteraction({ kind: 'idle' });
      return;
    }

    if (interaction.kind === 'draw') {
      const annotation = annotationForInteraction(
        { ...interaction, current: point },
        color
      );
      if (annotation) {
        const tooSmall =
          (annotation.type === 'rect' ||
            annotation.type === 'ellipse' ||
            annotation.type === 'mosaic') &&
          (annotation.rect.width < 3 || annotation.rect.height < 3);
        const arrowTooShort =
          annotation.type === 'arrow' &&
          Math.hypot(
            annotation.to.x - annotation.from.x,
            annotation.to.y - annotation.from.y
          ) < 6;
        const penTooShort =
          annotation.type === 'pen' && annotation.points.length < 2;
        if (!tooSmall && !arrowTooShort && !penTooShort) {
          setAnnotations((current) => [...current, annotation]);
          setRedoStack([]);
        }
      }
      setInteraction({ kind: 'idle' });
    }
  };

  const tools: Array<{ id: ScreenshotTool; icon: React.ReactNode; label: string }> = [
    { id: 'select', icon: <MousePointer2 className="h-4 w-4" />, label: intl.formatMessage(i18n.toolSelect) },
    { id: 'rect', icon: <Square className="h-4 w-4" />, label: intl.formatMessage(i18n.toolRect) },
    { id: 'ellipse', icon: <Circle className="h-4 w-4" />, label: intl.formatMessage(i18n.toolEllipse) },
    { id: 'arrow', icon: <ArrowUpRight className="h-4 w-4" />, label: intl.formatMessage(i18n.toolArrow) },
    { id: 'pen', icon: <PenLine className="h-4 w-4" />, label: intl.formatMessage(i18n.toolPen) },
    { id: 'text', icon: <Type className="h-4 w-4" />, label: intl.formatMessage(i18n.toolText) },
    { id: 'mosaic', icon: <Grid2x2 className="h-4 w-4" />, label: intl.formatMessage(i18n.toolMosaic) },
  ];

  if (loadError) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-black/80 text-text-inverse">
        <div className="flex flex-col items-center gap-3 text-sm">
          <span>{intl.formatMessage(i18n.failed, { error: loadError })}</span>
          <button
            type="button"
            className="rounded-md border border-white/30 px-3 py-1 hover:bg-white/10"
            onClick={cancel}
          >
            {intl.formatMessage(i18n.cancel)}
          </button>
        </div>
      </div>
    );
  }

  if (!payload) {
    return <div className="fixed inset-0 bg-black" />;
  }

  const viewport = { width: payload.bounds.width, height: payload.bounds.height };
  const toolbarStyle = (() => {
    if (!selection) return undefined;
    const approxWidth = 640;
    const left = Math.min(
      Math.max(selection.x + selection.width / 2, approxWidth / 2 + 8),
      viewport.width - approxWidth / 2 - 8
    );
    const above = selection.y > 64;
    const top = above ? selection.y - 52 : Math.min(selection.y + selection.height + 12, viewport.height - 52);
    return { left, top };
  })();

  return (
    <div
      className="fixed inset-0 select-none overflow-hidden bg-black"
      onContextMenu={(event) => event.preventDefault()}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 block"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => setInteraction({ kind: 'idle' })}
        onPointerLeave={() => {
          hoverSeqRef.current += 1;
          setHoverWindow(null);
        }}
      />

      {/* Hint bar */}
      <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs text-white/90 shadow-sm">
        {intl.formatMessage(selection ? i18n.hintSelected : i18n.hint)}
      </div>

      {/* Hovered window title */}
      {!selection && hoverWindow && (
        <div
          className="pointer-events-none absolute max-w-[360px] truncate rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white"
          style={{
            left: Math.min(Math.max(hoverWindow.x, 4), Math.max(4, viewport.width - 120)),
            top: Math.max(4, hoverWindow.y - 22),
          }}
        >
          {hoverWindow.title || formatSelectionSize(hoverWindow)}
        </div>
      )}

      {/* Selection size badge */}
      {liveSelection && (
        <div
          className="pointer-events-none absolute rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white"
          style={{
            left: Math.min(
              Math.max(liveSelection.x, 4),
              viewport.width - 90
            ),
            top: Math.max(4, liveSelection.y - 22),
          }}
        >
          {formatSelectionSize(liveSelection)}
        </div>
      )}

      {/* Text input */}
      {textDraft && (
        <textarea
          autoFocus
          value={textDraft.value}
          onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })}
          onBlur={commitText}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              commitText();
            }
          }}
          placeholder={intl.formatMessage(i18n.textPlaceholder)}
          className="absolute min-h-[28px] min-w-[140px] resize rounded-sm border px-1 py-0.5 text-sm outline-none"
          style={{
            left: textDraft.position.x,
            top: textDraft.position.y,
            color,
            borderColor: color,
            background: 'rgba(0,0,0,0.45)',
            fontSize: DEFAULT_FONT_SIZE,
          }}
        />
      )}

      {/* Toolbar */}
      {selection && (
        <div
          className="absolute z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-white/15 bg-black/75 px-1.5 py-1 text-white shadow-lg backdrop-blur"
          style={toolbarStyle}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {tools.map((item) => (
            <button
              key={item.id}
              type="button"
              title={item.label}
              aria-label={item.label}
              onClick={() => setTool(item.id)}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-white/15',
                tool === item.id && 'bg-white/25'
              )}
            >
              {item.icon}
            </button>
          ))}

          <span className="mx-1 h-5 w-px bg-white/20" />

          {ANNOTATION_COLORS.map((swatch) => (
            <button
              key={swatch}
              type="button"
              title={intl.formatMessage(i18n.color)}
              aria-label={`${intl.formatMessage(i18n.color)} ${swatch}`}
              onClick={() => setColor(swatch)}
              className={cn(
                'h-4 w-4 rounded-full border transition-transform hover:scale-110',
                color === swatch ? 'border-white' : 'border-white/30'
              )}
              style={{ backgroundColor: swatch }}
            />
          ))}

          <span className="mx-1 h-5 w-px bg-white/20" />

          <button
            type="button"
            title={intl.formatMessage(i18n.undo)}
            aria-label={intl.formatMessage(i18n.undo)}
            disabled={annotations.length === 0}
            onClick={undo}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-white/15 disabled:opacity-30"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={intl.formatMessage(i18n.redo)}
            aria-label={intl.formatMessage(i18n.redo)}
            disabled={redoStack.length === 0}
            onClick={redo}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-white/15 disabled:opacity-30"
          >
            <Redo2 className="h-4 w-4" />
          </button>

          <span className="mx-1 h-5 w-px bg-white/20" />

          <button
            type="button"
            title={intl.formatMessage(i18n.copy)}
            aria-label={intl.formatMessage(i18n.copy)}
            disabled={busy}
            onClick={() => void finish('copy')}
            className="flex h-7 items-center gap-1 rounded-md bg-background-info px-2 text-xs font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            {intl.formatMessage(i18n.copy)}
          </button>
          <button
            type="button"
            title={intl.formatMessage(i18n.save)}
            aria-label={intl.formatMessage(i18n.save)}
            disabled={busy}
            onClick={() => void finish('save')}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-white/15 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={intl.formatMessage(i18n.cancel)}
            aria-label={intl.formatMessage(i18n.cancel)}
            onClick={cancel}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-white/15"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
