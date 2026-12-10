import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { color, font } from "@/ui/theme";
import { ToastProvider } from "@/ui/toast";

export const metadata: Metadata = {
  title: { default: "Network Monitor", template: "%s · Network Monitor" },
  description: "Devices, subnets and uptime on the local network.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: color.brand };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          fontFamily: font.body,
          color: color.text,
          background: color.subtle,
          WebkitFontSmoothing: "antialiased",
          textRendering: "optimizeLegibility",
        }}
      >
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
