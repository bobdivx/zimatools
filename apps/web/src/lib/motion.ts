import { useEffect, useRef, useState } from "preact/hooks";

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Valeur qui glisse en douceur vers `target` (désactivé si prefers-reduced-motion). */
export function useAnimatedNumber(target: number | null | undefined, duration = 700): number | null {
  const [value, setValue] = useState<number | null>(target ?? null);
  const from = useRef<number>(target ?? 0);
  const raf = useRef<number>(0);

  useEffect(() => {
    if (target == null || !Number.isFinite(target)) {
      setValue(null);
      return;
    }
    if (prefersReducedMotion() || duration <= 0) {
      from.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    const delta = target - origin;
    cancelAnimationFrame(raf.current);
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = origin + delta * eased;
      from.current = next;
      setValue(next);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [target, duration]);

  return value;
}

/** Appelle `fn` immédiatement puis toutes les `ms` ; se met en pause quand l'onglet est caché. */
export function usePolling(fn: () => void | Promise<void>, ms: number) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    let id: ReturnType<typeof setInterval> | undefined;
    const run = () => void saved.current();
    const start = () => {
      run();
      id = setInterval(run, ms);
    };
    const onVis = () => {
      if (document.hidden) {
        if (id) clearInterval(id);
        id = undefined;
      } else if (!id) {
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (id) clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ms]);
}
