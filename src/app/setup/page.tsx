import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Logo } from "@/components/logo";
import { adminExists } from "@/lib/auth";
import { Card } from "@/ui/components";
import { color, font, s, space } from "@/ui/theme";
import { SetupForm } from "./setup-form";
import { hostCommand, hostWhere, onWindows } from "@/lib/host";

export const metadata: Metadata = { title: "Set up" };
export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (await adminExists()) redirect("/login");
  const code: React.CSSProperties = { fontFamily: font.mono, fontSize: "0.82rem", background: color.sunken, padding: "1px 6px", borderRadius: 6, overflowWrap: "anywhere" };

  return (
    <main style={{ flex: 1, display: "grid", placeItems: "center", padding: space.lg, background: color.brand }}>
      <div style={{ width: "100%", maxWidth: 460, ...s.stack(space.lg) }}>
        <div style={{ color: color.onBrand }}>
          <Logo />
        </div>
        <Card style={{ padding: space.lg }}>
          <div style={s.stack(space.lg)}>
            <div style={s.stack(space.sm)}>
              <h1 style={{ ...s.h3, fontSize: "1.35rem" }}>Create the admin account</h1>
              <p style={{ ...s.small, margin: 0 }}>
                This is a new install. Choose the user name and password for the local admin account. It always works, even when Active Directory is unreachable.
              </p>
              <p style={{ ...s.small, margin: 0 }}>
                {onWindows ? (
                  <>
                    The setup code is in the server&apos;s log. {hostWhere[0]!.toUpperCase() + hostWhere.slice(1)}, run <code style={code}>{hostCommand("setup-code")}</code>.
                  </>
                ) : (
                  <>
                    The setup code is in the server&apos;s log. On the server, run <code style={code}>sudo network-monitor setup-code</code> (or <code style={code}>docker compose logs web | grep &quot;setup code&quot;</code>).
                  </>
                )}
              </p>
            </div>
            <SetupForm />
          </div>
        </Card>
      </div>
    </main>
  );
}
