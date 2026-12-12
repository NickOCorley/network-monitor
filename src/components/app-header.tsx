import Link from "next/link";
import { signOut } from "@/app/(app)/actions";
import type { User } from "@/lib/auth";
import { Container, ShowAbove, ShowBelow } from "@/ui/components";
import { Button } from "./interactive";
import { bp, breakpoint, color, mix, s, space, z } from "@/ui/theme";
import { Logo } from "./logo";
import { NavLinks, SectionTabs, SettingsLink } from "./nav-links";
import { SectionMenu } from "./section-menu";
import { ThemeSwitcher } from "./theme-switcher";
import { themeChoice } from "@/lib/theme-choice";

function Brand() {
  return (
    <Link href="/" style={{ color: color.ink, textDecoration: "none", display: "inline-flex", alignItems: "center", minHeight: 44 }}>
      {/* "Slice Network Monitor" where it fits: phones from 540px until the full nav appears, and
          screens from 1100px. In between, and on small phones, just "Slice". */}
      <Logo nameFrom={340} longNameWidth={`min(${bp.showAbove(540)}, max(${bp.showBelow(breakpoint.nav)}, ${bp.showAbove(1100)}))`} />
    </Link>
  );
}

function SignOut({ compact }: { compact?: boolean }) {
  return (
    <form action={signOut}>
      <Button type="submit" variant="ghost" style={{ minHeight: 40, padding: compact ? "8px 12px" : "8px 16px", fontSize: "0.95rem", whiteSpace: "nowrap" }}>
        Sign out
      </Button>
    </form>
  );
}

/**
 * Standard header: sticky; the sections and a settings button above `breakpoint.nav`, brand + menu
 * button below it. Under it, the pages of the section you are in, as tabs.
 */
export async function AppHeader({ user }: { user: User }) {
  const theme = await themeChoice();
  return (
    <header style={{ position: "sticky", top: 0, zIndex: z.header, borderBottom: `1px solid ${color.border}`, background: mix(color.surface, 82), backdropFilter: "saturate(180%) blur(12px)", WebkitBackdropFilter: "saturate(180%) blur(12px)" }}>
      <Container style={{ ...s.between(space.md), flexWrap: "nowrap", minHeight: 64, maxWidth: 1440 }}>
        <Brand />

        <ShowAbove px={breakpoint.nav} style={{ flex: 1 }}>
          <div style={{ ...s.between(space.md), flexWrap: "nowrap", paddingLeft: space.lg }}>
            <NavLinks />
            <div style={{ ...s.row(space.sm), flexWrap: "nowrap" }}>
              <ShowAbove px={1100}>
                <span style={{ ...s.small, whiteSpace: "nowrap" }} title={user.via === "ad" ? "Signed in with a domain account" : "Local admin account"}>
                  {user.name}
                </span>
              </ShowAbove>
              <SettingsLink />
              <ThemeSwitcher initial={theme} />
              <SignOut />
            </div>
          </div>
        </ShowAbove>

        <ShowBelow px={breakpoint.nav} style={{ flex: "none" }}>
          <div style={{ ...s.row(space.xs), flexWrap: "nowrap", padding: 3 }}>
            <ThemeSwitcher initial={theme} />
            <SignOut compact />
            <SectionMenu brand={<Logo />} />
          </div>
        </ShowBelow>
      </Container>
      <SectionTabs />
    </header>
  );
}
