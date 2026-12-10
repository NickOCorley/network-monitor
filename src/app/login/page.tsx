import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser, loginMethods } from "@/lib/auth";
import { config } from "@/lib/config";
import { loadSettings } from "@/lib/settings-store";
import { Card } from "@/ui/components";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { LoginForm } from "./login-form";
import { Logo } from "@/components/logo";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (await currentUser()) redirect("/");
  await loadSettings();
  const methods = loginMethods();
  const domain = config.ad.domain;
  const hint = methods.ad ? `Your domain account${domain ? ` (${domain})` : ""}${methods.local ? ", or the local admin account" : ""}.` : null;

  return (
    <main style={{ flex: 1, display: "grid", placeItems: "center", padding: space.lg, background: color.brand }}>
      <div style={{ width: "100%", maxWidth: 400, ...s.stack(space.lg) }}>
        <div style={{ color: color.onBrand }}>
          <Logo />
        </div>
        <Card style={{ padding: space.lg }}>
          <div style={s.stack(space.lg)}>
            <h1 style={{ ...s.h3, fontSize: "1.35rem" }}>Sign in</h1>
            {!methods.local && !methods.ad ? (
              <Notice tone="warn" title="No sign-in method is set up">
                Set ADMIN_PASSWORD (and optionally AD_LOGIN=true) in the server&apos;s .env file, then restart the container.
              </Notice>
            ) : (
              <LoginForm domainHint={hint} />
            )}
          </div>
        </Card>
      </div>
    </main>
  );
}
