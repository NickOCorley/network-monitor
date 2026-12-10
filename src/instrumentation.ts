/**
 * Runs once when the server starts: apply database migrations, then start the poller.
 * Skipped during `next build` and in the edge runtime.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { boot } = await import("./poller/boot");
  await boot();
}
