// Sellers' own names ("SkyFare") for the cards, from Accord's public directory.
import { actions } from '@getaccord/ai-sdk';
import { guard } from '@/lib/access';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  return Response.json(await actions.sellerNames());
}
