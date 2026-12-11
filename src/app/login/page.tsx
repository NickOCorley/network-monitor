import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { adminExists, currentUser, loginMethods } from "@/lib/auth";
import { config } from "@/lib/config";
import { loadSettings } from "@/lib/settings-store";
import { Card } from "@/ui/components";
import { color, s, space } from "@/ui/theme";
import { LoginForm } from "./login-form";
import { Logo } from "@/components/logo";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (!(await adminExists())) redirect("/setup");
  if (await currentUser()) redirect("/");
  await loadSettings();
  const methods = await loginMethods();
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
            <LoginForm domainHint={hint} />
          </div>
        </Card>
      </div>
    </main>
  );
}
