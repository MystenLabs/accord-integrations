// Test mode only: make a demo seller decline this key's holds (or stop), to see a purchase come back.
// It uses the agent key's own test-mode call; Live has no such switch.
import { Accord, TESTNET_URL } from '@getaccord/sdk';
import { agentKey } from '@getaccord/ai-sdk';
import { guard } from '@/lib/access';

export const runtime = 'nodejs';
const SELLERS = new Set(['skyfare', 'stayco', 'ridenow']);

export async function POST(req: Request) {
  // Anyone with this app's link could otherwise spend up to the key's limits.
  const denied = guard(req);
  if (denied) return denied;
  const { seller, decline } = (await req.json()) as { seller?: string; decline?: boolean };
  const accord = new Accord();
  if (accord.url !== TESTNET_URL && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(accord.url)) {
    return Response.json({ error: 'Only in test mode.' }, { status: 400 });
  }
  if (!seller || !SELLERS.has(seller)) return Response.json({ error: 'Unknown demo seller.' }, { status: 400 });
  const out = await accord.test.failSeller(seller, !!decline, agentKey());
  return Response.json({ seller: out.seller, declining: out.failing });
}
