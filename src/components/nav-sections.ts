/**
 * The portal's pages, grouped. The header shows one link per section; the pages of the section
 * you're in show as tabs under it. Pure data: imported by client components.
 */

export type NavPage = { href: string; label: string };
export type NavSection = { label: string; pages: readonly NavPage[] };

export const SECTIONS: readonly NavSection[] = [
  { label: "Dashboard", pages: [{ href: "/", label: "Dashboard" }] },
  {
    label: "Network",
    pages: [
      { href: "/devices", label: "Devices" },
      { href: "/map", label: "Map" },
      { href: "/subnets", label: "Subnets" },
    ],
  },
  {
    label: "Monitoring",
    pages: [
      { href: "/services", label: "Services" },
      { href: "/internet", label: "Internet" },
      { href: "/reports", label: "Reports" },
    ],
  },
  {
    label: "Activity",
    pages: [
      { href: "/events", label: "Events" },
      { href: "/logs", label: "Logs" },
      { href: "/captures", label: "Captures" },
    ],
  },
];

export const SETTINGS_HREF = "/settings";

/** The page itself or anything under it ("/devices/12" is in Devices). */
export const onPage = (href: string, pathname: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

export const currentSection = (pathname: string) => SECTIONS.find((s) => s.pages.some((p) => onPage(p.href, pathname))) ?? null;
