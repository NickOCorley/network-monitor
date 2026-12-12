import type { Metadata, Viewport } from "next";
import type { CSSProperties, ReactNode } from "react";
import { themeChoice } from "@/lib/theme-choice";
import { color, font, gradient, themes, themeVars } from "@/ui/theme";
import { ToastProvider } from "@/ui/toast";
import { scrollbarColor } from "@/components/scroll";

export const metadata: Metadata = {
  title: { default: "Slice Network Monitor", template: "%s · Slice Network Monitor" },
  description: "Devices, subnets and uptime on the local network.",
  robots: { index: false, follow: false },
};

/** The browser's own chrome (mobile address bar) takes the page color of the chosen theme. */
export async function generateViewport(): Promise<Viewport> {
  return { themeColor: themes[await themeChoice()].palette.subtle };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every color token reads a custom property set here, so the server HTML is already in the chosen
  // theme; `color-scheme` makes the browser's own widgets (date pickers, autofill) match it.
  const theme = await themeChoice();
  return (
    <html lang="en" style={{ ...(themeVars(theme) as CSSProperties), colorScheme: themes[theme].scheme, background: color.subtle, scrollbarColor }}>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          fontFamily: font.body,
          fontFeatureSettings: '"cv11", "ss01"',
          color: color.text,
          background: `${gradient.page}, ${color.subtle}`,
          backgroundAttachment: "fixed",
          WebkitFontSmoothing: "antialiased",
          textRendering: "optimizeLegibility",
          transition: "background-color 200ms ease, color 200ms ease",
        }}
      >
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
