import { useLayoutEffect, useState } from "react";

/**
 * The whole seconds left until `endTime`, rounded up; zero from then on, and
 * while there is no end. It reads the clock before the first paint and again
 * whenever the second changes, so a screen opened midway is right at once.
 */
export function useCountdown(endTime = 0): number {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      const left = endTime - time;
      if (left > 0) timer = setTimeout(tick, left % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [endTime]);
  return Math.max(0, Math.ceil((endTime - now) / 1000));
}
