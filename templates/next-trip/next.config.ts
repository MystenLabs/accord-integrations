import type { NextConfig } from 'next';
import { withWorkflow } from 'workflow/next';

const nextConfig: NextConfig = {
  // The Accord SDK confirms each step on the server with node:crypto: keep it out of the bundler.
  serverExternalPackages: ['@getaccord/sdk'],
};

export default withWorkflow(nextConfig);
