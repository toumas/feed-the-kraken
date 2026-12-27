import { useCallback, useState } from "react";

/**
 * The table's time, whatever the phone's own clock says: when it was that this
 * page's stopwatch, performance.now(), began. Each message says what time it
 * is, and took a while to arrive, so the latest start that any of them gives
 * is the closest. A stopwatch that stood still while the phone slept is put
 * right by the next message.
 */
export function useTableClock() {
  const [clockStart, setClockStart] = useState(0);
  const hearTime = useCallback((time: number) => {
    const start = time - performance.now();
    setClockStart((known) => Math.max(known, start));
  }, []);
  return { clockStart, hearTime };
}
