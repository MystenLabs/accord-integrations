// Which model the agent uses: a real one through Vercel AI Gateway when the app can reach it (on Vercel it signs in by
// itself; locally set AI_GATEWAY_API_KEY), else the scripted demo model. MODEL=scripted forces the demo model.
import { ScriptedTripModel } from './scripted-model';

export const DEFAULT_MODEL = 'anthropic/claude-sonnet-5.5';

/** A gateway model ID ("anthropic/claude-sonnet-5.5"), or "scripted". Plain data, so it can be passed to a workflow. */
export function modelChoice(): string {
  const chosen = process.env.MODEL?.trim();
  if (chosen === 'scripted') return 'scripted';
  const gateway = !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
  return gateway ? chosen || DEFAULT_MODEL : 'scripted';
}

export function modelFor(choice: string) {
  return choice === 'scripted' ? new ScriptedTripModel() : choice;
}
