import Link from "next/link";
import { signOut } from "@/app/(app)/actions";
import type { User } from "@/lib/auth";
import { Container, ShowAbove, ShowBelow } from "@/ui/components";
import { Button } from "./interactive";
import { MobileNav } from "@/ui/mobile-nav";
import { bp, breakpoint, color, mix, s, space, z } from "@/ui/theme";
import { Logo } from "./logo";
import { NavLinks } from "./nav-links";
import { ThemeSwitcher } from "./theme-switcher";
import { themeChoice } from "@/lib/theme-choice";

export const nav = [
  { href: "/", label: "Dashboard" },
  { href: "/devices", label: "Devices" },
  { href: "/map", label: "Map" },
  { href: "/internet", label: "Internet" },
  { href: "/subnets", label: "Subnets" },
  { href: "/events", label: "Events" },
  { href: "/settings", label: "Settings" },
] as const;

function Brand() {
  return (
    <Link href="/" style={{ color: color.ink, textDecoration: "none", display: "inline-flex", alignItems: "center", minHeight: 44 }}>
      {/* "Slice Network Monitor" where it fits: phones from 540px until the full nav appears, and
          wide screens. In between, and on small phones, just "Slice". */}
      <Logo nameFrom={340} longNameWidth={`min(${bp.showAbove(540)}, max(${bp.showBelow(breakpoint.nav)}, ${bp.showAbove(1280)}))`} />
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

/** Standard header: sticky; full nav above `breakpoint.nav`, brand + menu button below it. */
export async function AppHeader({ user }: { user: User }) {
  const theme = await themeChoice();
  return (
    <header style={{ position: "sticky", top: 0, zIndex: z.header, borderBottom: `1px solid ${color.border}`, background: mix(color.surface, 82), backdropFilter: "saturate(180%) blur(12px)", WebkitBackdropFilter: "saturate(180%) blur(12px)" }}>
      <Container style={{ ...s.between(space.md), flexWrap: "nowrap", minHeight: 64, maxWidth: 1440 }}>
        <Brand />

        <ShowAbove px={breakpoint.nav} style={{ flex: 1 }}>
          <div style={{ ...s.between(space.md), flexWrap: "nowrap", paddingLeft: space.lg }}>
            <NavLinks items={nav} />
            <div style={{ ...s.row(space.sm), flexWrap: "nowrap" }}>
              <ShowAbove px={1100}>
                <span style={{ ...s.small, whiteSpace: "nowrap" }} title={user.via === "ad" ? "Signed in with a domain account" : "Local admin account"}>
                  {user.name}
                </span>
              </ShowAbove>
              <ThemeSwitcher initial={theme} />
              <SignOut />
            </div>
          </div>
        </ShowAbove>

        <ShowBelow px={breakpoint.nav} style={{ flex: "none" }}>
          <div style={{ ...s.row(space.xs), flexWrap: "nowrap", padding: 3 }}>
            <ThemeSwitcher initial={theme} />
            <SignOut compact />
            <MobileNav brand={<Logo />} items={nav} />
          </div>
        </ShowBelow>
      </Container>
    </header>
  );
}
