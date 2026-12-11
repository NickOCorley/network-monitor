import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { themeChoice } from "@/lib/theme-choice";
import { color, colorScheme, dark, font, gradient, light } from "@/ui/theme";
import { ToastProvider } from "@/ui/toast";

export const metadata: Metadata = {
  title: { default: "Slice Network Monitor", template: "%s · Slice Network Monitor" },
  description: "Devices, subnets and uptime on the local network.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: light.subtle },
    { media: "(prefers-color-scheme: dark)", color: dark.subtle },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every color token is light-dark(); this picks the side. "system" follows the OS setting.
  const scheme = colorScheme[await themeChoice()];
  return (
    <html lang="en" style={{ colorScheme: scheme, background: color.subtle }}>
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
