// Starts the workflow runtime when the server starts. Locally this re-runs workflows a stopped server left mid-way
// (the durable trip booker resumes and pays once). On Vercel, Vercel Queues redeliver by themselves.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Live (real money) without an access password: refuse to start. See lib/access.ts.
    const { misconfigured } = await import('./lib/access');
    const problem = misconfigured();
    if (problem) throw new Error(problem);
    const { getWorld } = await import('workflow/runtime');
    const world = await getWorld();
    await world.start?.();
  }
}
