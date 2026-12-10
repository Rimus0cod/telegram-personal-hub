import { useEffect, useState } from 'react';

function computeElapsedSeconds(startedAt: string | null | undefined, nowMs: number): number {
  if (!startedAt) return 0;
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs)) return 0;
  return Math.max(0, Math.floor((nowMs - startedMs) / 1000));
}

export function formatElapsedDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function useElapsedSeconds(
  startedAt: string | null | undefined,
  isActive: boolean,
): number {
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(() =>
    computeElapsedSeconds(startedAt, Date.now()),
  );

  useEffect(() => {
    setElapsedSeconds(computeElapsedSeconds(startedAt, Date.now()));
    if (!isActive || !startedAt || !Number.isFinite(Date.parse(startedAt))) {
      return;
    }
    const id = window.setInterval(() => {
      setElapsedSeconds(computeElapsedSeconds(startedAt, Date.now()));
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [isActive, startedAt]);

  return elapsedSeconds;
}
