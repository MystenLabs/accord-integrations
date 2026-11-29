// Lets the tests import the app's route files as Next does: "@/lib/access" → ./lib/access.ts, and the app's own
// extensionless relative imports ("./steps") → ./steps.ts.
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const isFile = (p) => existsSync(p) && statSync(p).isFile();

function asTs(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (isFile(candidate)) return pathToFileURL(candidate).href;
  return undefined;
}

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const hit = asTs(fileURLToPath(new URL(specifier.slice(2), root)));
    if (hit) return next(hit, context);
  }
  const parent = context.parentURL ?? '';
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && parent.startsWith(root.href) && !parent.includes('/node_modules/')) {
    const hit = asTs(fileURLToPath(new URL(specifier, parent)));
    if (hit) return next(hit, context);
  }
  return next(specifier, context);
}
