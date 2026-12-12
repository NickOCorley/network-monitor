import type { CSSProperties } from "react";
import { color, mix } from "@/ui/theme";

/**
 * Scrollbars follow the theme, never the browser's default gray bars.
 *
 * The root layout sets `scrollbarColor` on <html>. It's inherited, so every scrolling element gets
 * the theme's colors, the design-system menus and dialogs included. `scrollbar-width` isn't
 * inherited: spread `scrollArea` into anything you make scrollable, so it gets the thin bar too.
 * The thumb is the muted text tone at 45%, readable on light and dark; the track is transparent, so
 * it takes the background of whatever it sits on.
 */
export const scrollbarThumb = mix(color.muted, 45);
/** For a scroll area that highlights its bar while the pointer is over it. */
export const scrollbarThumbActive = mix(color.accent, 70);
export const scrollbarColor = `${scrollbarThumb} transparent`;

export const scrollArea: CSSProperties = { scrollbarWidth: "thin", scrollbarColor };
