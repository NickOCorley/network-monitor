"use client";

/**
 * Full-screen workspaces (the packet explorer, the SSH terminal): the same elements, restyled to
 * cover the window, so nothing remounts (a terminal keeps its session). The page under it stops
 * scrolling; the workspace lays itself out to the window's height and scrolls inside.
 * Remembered per workspace, so it opens the way it was last left.
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { color, z } from "@/ui/theme";

export function useFullScreen(storageKey: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);

  useEffect(() => {
    setOn(localStorage.getItem(storageKey) === "on");
  }, [storageKey]);

  const set = useCallback(
    (next: boolean) => {
      localStorage.setItem(storageKey, next ? "on" : "off");
      setOn(next);
    },
    [storageKey],
  );

  // The page behind doesn't scroll while the workspace covers it.
  useEffect(() => {
    if (!on) return;
    const html = document.documentElement.style.overflow;
    const body = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = html;
      document.body.style.overflow = body;
    };
  }, [on]);

  return [on, set];
}

/**
 * The covering layer: the whole window (the browser's visible height on phones, keyboard and all),
 * above the header but under dialogs and dropdowns, so those still open over it.
 */
export const fullScreenStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  height: "100dvh",
  zIndex: z.menu + 10,
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  padding: "max(10px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left))",
  gap: 10,
  background: color.subtle,
  overflow: "hidden",
};
