import { useEffect, useRef, useState } from 'react';

/**
 * 思考阶段的秒表：active=true 时开始计时，active 变 false（如思考结束、开始执行工具）
 * 就停在上一次的读数上；下一次进入思考阶段重新从 0 开始。
 */
export function useThinkingElapsed(active: boolean): number | null {
  const [elapsedSec, setElapsedSec] = useState<number | null>(null);
  const startedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) {
      startedRef.current = null;
      setElapsedSec(null);
      return undefined;
    }
    if (startedRef.current === null) startedRef.current = Date.now();
    const tick = () => {
      if (startedRef.current === null) return;
      setElapsedSec(Math.max(1, Math.floor((Date.now() - startedRef.current) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [active]);

  return elapsedSec;
}
