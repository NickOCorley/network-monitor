"use client";

/**
 * Overhead Zero design system · reveal (scroll-in motion) · v1
 * Source of truth: overhead-zero/design-system/modules/reveal.tsx. Copy verbatim to src/ui/reveal.tsx.
 *
 * Fades content up as it scrolls into view, with the Web Animations API (no keyframes stylesheet).
 * Content already on screen at load, and visitors who prefer reduced motion, see it immediately.
 * Server HTML is fully visible, so nothing is lost without JS or to crawlers.
 * Use for section content, not for the hero or anything above the fold.
 */
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

export function Reveal({ children, delay = 0, style }: { children: ReactNode; /** ms, for staggering cards: index * 80 */ delay?: number; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (el.getBoundingClientRect().top < window.innerHeight) return;

    el.style.opacity = "0";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        el.animate(
          [
            { opacity: 0, transform: "translateY(24px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 600, delay, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)", fill: "forwards" },
        ).finished.then(
          () => (el.style.opacity = ""),
          () => (el.style.opacity = ""),
        );
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.style.opacity = "";
    };
  }, [delay]);

  return (
    <div ref={ref} style={{ minWidth: 0, ...style }}>
      {children}
    </div>
  );
}
