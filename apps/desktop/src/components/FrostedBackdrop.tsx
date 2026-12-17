import React, { useCallback, useEffect, useRef, useState } from 'react';
import backgroundVideo from '../assets/background.mp4';
import galaxyVideo from '../assets/background-galaxy.mp4';
import { useOptionalTheme } from '../contexts/ThemeContext';
import type {
  FrostedBackgroundState,
  FrostedBuiltinBackground,
} from '../types/frostedBackground';

// Windows that share the renderer but should not play the video wallpaper:
// the command launcher is a small frameless bar, standalone app windows are
// owned by the hosted app, and the screenshot overlay freezes a frame.
// They still get a solid frosted base so translucent surfaces never fall back
// to the window's white background.
const ROUTES_WITHOUT_VIDEO = ['launcher', 'standalone-app', 'screenshot'];

/**
 * Background video for the frosted theme.
 *
 * Renders a fixed, pointer-transparent video layer plus a tinted frost layer.
 * The app shell sits above it with translucent token surfaces, so the soft
 * rain footage reads through the panes like light through frosted glass.
 *
 * Only mounted while the frosted theme is active, so the video is never
 * fetched for the light or dark themes. The video is paused when the window is
 * hidden and is replaced by a static backdrop when the user prefers reduced
 * motion, so a background wallpaper never keeps the decoder busy for nothing.
 */
export function FrostedBackdrop(): React.ReactElement | null {
  const theme = useOptionalTheme();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  );
  const [customSrc, setCustomSrc] = useState<string | null>(null);
  const [builtin, setBuiltin] = useState<FrostedBuiltinBackground>('rain');
  const customSrcRef = useRef<string | null>(null);

  const active = theme?.resolvedThemeId === 'frosted';

  const clearCustomSrc = useCallback(() => {
    if (customSrcRef.current) {
      URL.revokeObjectURL(customSrcRef.current);
      customSrcRef.current = null;
    }
    setCustomSrc(null);
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;

    const apply = async (state: FrostedBackgroundState | undefined) => {
      if (cancelled) return;
      setBuiltin(state?.builtin === 'galaxy' ? 'galaxy' : 'rain');
      if (!state || state.mode !== 'custom') {
        clearCustomSrc();
        return;
      }
      try {
        const result = await window.electron?.frostedBackground?.read();
        if (cancelled || !result) {
          if (!cancelled) clearCustomSrc();
          return;
        }
        const bytes = result.data;
        const buffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        const blob = new Blob([buffer], { type: result.mimeType });
        const url = URL.createObjectURL(blob);
        if (customSrcRef.current) URL.revokeObjectURL(customSrcRef.current);
        customSrcRef.current = url;
        setCustomSrc(url);
      } catch {
        if (!cancelled) clearCustomSrc();
      }
    };

    void window.electron?.frostedBackground
      ?.get()
      .then(apply)
      .catch(() => apply(undefined));
    const handler = (_event: unknown, ...args: unknown[]) => {
      void apply(args[0] as FrostedBackgroundState | undefined);
    };
    window.electron?.on('frosted-background-changed', handler);
    return () => {
      cancelled = true;
      window.electron?.off('frosted-background-changed', handler);
      clearCustomSrc();
    };
  }, [active, clearCustomSrc]);

  // HashRouter paths look like `#/launcher?x=1`; take the first segment only.
  const route = window.location.hash.replace(/^#/, '').split('?')[0].split('/')[1] ?? '';
  const hidden = ROUTES_WITHOUT_VIDEO.includes(route);
  // 系统关了「显示动画」(prefers-reduced-motion) 时仍然显示壁纸：只展示静止首帧、
  // 不自动播放，而不是把整个背景换成一版看不出壁纸的纯色渐变。
  const showVideo = active && !hidden;
  const videoSrc =
    customSrc ?? (builtin === 'galaxy' ? galaxyVideo : backgroundVideo);

  // Electron may create the window in the background; autoplay can then be
  // deferred. Retry on focus and park the decoder while the window is hidden.
  useEffect(() => {
    if (!showVideo) return;
    if (reducedMotion) return;
    const video = videoRef.current;
    if (!video) return;
    const play = () => {
      void video.play().catch(() => {});
    };
    const pause = () => video.pause();
    const handleVisibility = () => {
      if (document.hidden) pause();
      else play();
    };
    play();
    window.addEventListener('focus', play);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', play);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [showVideo, videoSrc, reducedMotion]);

  if (!active) {
    return null;
  }

  if (!showVideo) {
    return <div className="frosted-backdrop frosted-backdrop--solid" aria-hidden="true" />;
  }

  return (
    <div
      className={`frosted-backdrop${customSrc ? ' frosted-backdrop--custom' : ''}`}
      aria-hidden="true"
    >
      <video
        ref={videoRef}
        className="frosted-backdrop__video"
        src={videoSrc}
        onError={clearCustomSrc}
        autoPlay={!reducedMotion}
        loop
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        tabIndex={-1}
      />
      <div className="frosted-backdrop__frost" />
      <div className="frosted-backdrop__vignette" />
    </div>
  );
}
