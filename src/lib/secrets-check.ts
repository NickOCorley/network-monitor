import { secret } from "./secrets";

/**
 * Startup check for the app's secrets. Each install must have its own random values: a session
 * secret copied from another install (or the example file) would let anyone who has it forge
 * sign-ins and decrypt the passwords saved on the Settings page.
 */
const PLACEHOLDER = /change-?me|example|placeholder|secret|password|^x+$/i;

function weak(value: string | undefined, min: number): string | null {
  if (!value) return "is not set";
  if (value.length < min) return `is shorter than ${min} characters`;
  if (PLACEHOLDER.test(value)) return "is still the example value";
  if (new Set(value).size < 10) return "isn't random enough";
  return null;
}

/** Problems that stop the app from starting, as readable lines. Empty when everything is fine. */
export function secretProblems(): string[] {
  const out: string[] = [];
  const session = weak(secret("SESSION_SECRET"), 32);
  if (session) out.push(`SESSION_SECRET ${session}.`);
  // Only checked when it's ours to check (the bundled Postgres); an external DATABASE_URL is the operator's call.
  const password = secret("POSTGRES_PASSWORD");
  if (password !== undefined) {
    const pg = weak(password, 16);
    if (pg) out.push(`POSTGRES_PASSWORD ${pg}.`);
  }
  return out;
}
