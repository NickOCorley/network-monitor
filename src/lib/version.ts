/** This build's version. src/build-info.json is rewritten by the release workflow before the image is built. */
import info from "@/build-info.json";

export const APP_VERSION: string = info.version;
export const APP_COMMIT: string = info.commit;
export const APP_BUILT_AT: string = info.builtAt;
export const IS_DEV_BUILD = APP_VERSION.includes("dev");

/** Compares two x.y.z versions: negative when a < b. Anything after "-" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, "").split("-")[0]!.split(".").map((n) => Number(n) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
