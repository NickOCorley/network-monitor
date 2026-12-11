import type { Metadata } from "next";
import { db } from "@/db";
import { localUsers } from "@/db/schema";
import { Facts, Panel } from "@/components/bits";
import { currentUser } from "@/lib/auth";
import { timeAgo } from "@/lib/format";
import { s, space } from "@/ui/theme";
import { ChangePasswordForm } from "./account-form";

export const metadata: Metadata = { title: "Admin account · Settings" };

export default async function AccountPage() {
  const [admin] = await db().select().from(localUsers).orderBy(localUsers.id).limit(1);
  const me = await currentUser();
  const now = Date.now();
  return (
    <>
      <Panel title="Local admin account">
        <div style={s.stack(space.md)}>
          <p style={s.small}>The break-glass sign-in: it works even when Active Directory can&apos;t be reached. Its password is stored as a scrypt hash, never in plain text.</p>
          {admin ? (
            <Facts
              items={[
                ["User name", admin.username],
                ["Created", timeAgo(admin.createdAt, now)],
                ["Password changed", timeAgo(admin.passwordChangedAt, now)],
                ["Last sign-in", admin.lastLoginAt ? timeAgo(admin.lastLoginAt, now) : "Never"],
                ["You're signed in as", me ? `${me.username} (${me.via === "local" ? "local account" : "domain account"})` : null],
              ]}
            />
          ) : null}
        </div>
      </Panel>
      <Panel title="Change the password">
        <ChangePasswordForm username={admin?.username ?? "admin"} />
      </Panel>
    </>
  );
}
