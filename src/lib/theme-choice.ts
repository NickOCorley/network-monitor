import { cookies } from "next/headers";
import { DEFAULT_THEME, isThemeChoice, THEME_COOKIE, type ThemeChoice } from "@/ui/theme";

/** The person's theme from the theme switcher's cookie; the default until they pick one. */
export async function themeChoice(): Promise<ThemeChoice> {
  const v = (await cookies()).get(THEME_COOKIE)?.value;
  return isThemeChoice(v) ? v : DEFAULT_THEME;
}
