import { cookies } from "next/headers";
import { THEME_COOKIE, type ThemeChoice } from "@/ui/theme";

/** The person's light/dark choice from the theme switcher's cookie; "system" when they haven't picked. */
export async function themeChoice(): Promise<ThemeChoice> {
  const v = (await cookies()).get(THEME_COOKIE)?.value;
  return v === "light" || v === "dark" ? v : "system";
}
