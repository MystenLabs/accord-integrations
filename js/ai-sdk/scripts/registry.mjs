// Builds registry/: the Accord chat cards as a shadcn registry item, so an app can copy them in and edit them
// (`npx shadcn add <url of registry/accord-cards.json>`), instead of importing @getaccord/ai-sdk/react.
// The copied file imports its helpers from @getaccord/ai-sdk/workflow (no Node APIs). Run by `npm run build`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const source = readFileSync('src/react/index.tsx', 'utf8').replaceAll("from '../view.ts'", "from '@getaccord/ai-sdk/workflow'");
if (source.includes("'../")) throw new Error('registry: src/react/index.tsx imports another relative file; copy it into the item too.');

const item = {
  $schema: 'https://ui.shadcn.com/schema/registry-item.json',
  name: 'accord-cards',
  type: 'registry:component',
  title: 'Accord purchase and approval cards',
  description: "PurchaseCard (Holding, Held, Paid, Came back, with the public record) and ApprovalCard (approve in the chat, or Approve in Accord) for Accord's AI SDK tools.",
  dependencies: [`@getaccord/ai-sdk@^${pkg.version}`],
  files: [{ path: 'registry/accord/accord-cards.tsx', type: 'registry:component', target: 'components/accord/accord-cards.tsx', content: source }],
};
const index = {
  $schema: 'https://ui.shadcn.com/schema/registry.json',
  name: 'accord',
  homepage: 'https://useaccord.ai',
  items: [{ ...item, files: item.files.map(({ content, ...f }) => f) }],
};
mkdirSync('registry', { recursive: true });
writeFileSync('registry/accord-cards.json', `${JSON.stringify(item, null, 2)}\n`);
writeFileSync('registry/registry.json', `${JSON.stringify(index, null, 2)}\n`);
console.log('registry: accord-cards.json, registry.json');
