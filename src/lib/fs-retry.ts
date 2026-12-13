import { rename } from "node:fs/promises";

/**
 * rename(), tried again for a moment when Windows refuses it. Replacing a file fails there with
 * EPERM/EBUSY/EACCES while anything else has it open without delete sharing: antivirus scanning it,
 * or the updater reading it. On Linux the first try settles it.
 */
export async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(/* turbopackIgnore: true */ from, /* turbopackIgnore: true */ to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || i >= 9 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}
