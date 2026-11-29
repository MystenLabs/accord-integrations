// Starts the workflow runtime when the server starts. Locally this re-runs workflows a stopped server left mid-way
// (the durable trip booker resumes and pays once). On Vercel, Vercel Queues redeliver by themselves.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getWorld } = await import('workflow/runtime');
    const world = await getWorld();
    await world.start?.();
  }
}
