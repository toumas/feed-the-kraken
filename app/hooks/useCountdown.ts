import { useLayoutEffect, useState } from "react";
import { useGame } from "../context/GameContext";

/**
 * The whole seconds left until `endTime` by the table's clock, rounded up; zero
 * from then on, and while there is no end. It reads the clock before the first
 * paint and again whenever the second changes, so a screen opened midway is
 * right at once.
 */
export function useCountdown(endTime = 0): number {
  const { clockStart } = useGame();
  const [now, setNow] = useState(0);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = clockStart + performance.now();
      setNow(time);
      const left = endTime - time;
      if (left > 0) timer = setTimeout(tick, left % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [endTime, clockStart]);
  return Math.max(0, Math.ceil((endTime - now) / 1000));
}
