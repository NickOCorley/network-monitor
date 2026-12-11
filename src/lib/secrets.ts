import { readFileSync } from "node:fs";

/**
 * The app's two secrets, read once. On a server install they're files that install.sh generated on
 * that server: /opt/network-monitor/secrets, which only root can open, mounted by Docker at
 * /run/secrets. They aren't in the container's environment, so `docker inspect` doesn't show them.
 *
 * Development (npm run dev, or the repository's compose.yaml with .env) can still set them as
 * environment variables. NAME_FILE points at another file.
 */
export type SecretName = "SESSION_SECRET" | "POSTGRES_PASSWORD";

const cache = new Map<SecretName, string | undefined>();

export function secret(name: SecretName): string | undefined {
  if (cache.has(name)) return cache.get(name);
  let value = process.env[name]?.trim() || undefined;
  if (!value) {
    const file = process.env[`${name}_FILE`] || `/run/secrets/${name.toLowerCase()}`;
    try {
      // A runtime path outside the project (Docker secrets): tell the build not to trace it, or it
      // copies the whole repository into the standalone output.
      value = readFileSync(/* turbopackIgnore: true */ file, "utf8").trim() || undefined;
    } catch {
      value = undefined;
    }
  }
  cache.set(name, value);
  return value;
}
