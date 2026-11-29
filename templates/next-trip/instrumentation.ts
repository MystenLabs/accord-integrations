// Runs when the server starts.
// - Live (real money) without a proper ACCESS_PASSWORD: says why in the server log and starts nothing that can spend.
//   Every spending route answers 503 and visitors see "this app isn't set up yet" (lib/access.ts).
// - Otherwise starts the workflow runtime: locally this re-runs workflows a stopped server left mid-way (the durable
//   trip booker resumes and pays once). On Vercel, Vercel Queues redeliver by themselves.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logProblem } = await import('./lib/access');
    if (logProblem()) return;
    const { getWorld } = await import('workflow/runtime');
    const world = await getWorld();
    await world.start?.();
  }
}
