import { useLayoutEffect, useRef, useState } from 'react';

/**
 * The rendered width of a chart's box, so the chart draws its geometry at the size it is
 * shown: its axis text stays at its true size on a phone and on a wide card alike. Before
 * the first measurement (and where there is no `ResizeObserver`) it is `fallback`.
 */
export function useBoxWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const next = Math.round(box.getBoundingClientRect().width);
      if (next > 0) setWidth((current) => (Math.abs(current - next) > 2 ? next : current));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}
