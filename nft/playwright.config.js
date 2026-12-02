import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const artifacts = process.env.NFT_ARTIFACTS;
const suite = process.env.NFT_BROWSER_REPORT || 'browser';
if (!artifacts || !process.env.NFT_OWNER) {
  throw new Error('Launch Playwright through scripts/run_all_nft.py');
}

export default defineConfig({
  testDir: 'browser',
  timeout: 45_000,
  workers: 1,
  projects: ['chromium', 'firefox', 'webkit'].map((browserName) => ({
    name: browserName,
    use: { browserName },
  })),
  reporter: [['list'], ['json', { outputFile: join(artifacts, `playwright-${suite}.json`) }]],
  outputDir: join(artifacts, `browser-${suite}`),
  use: {
    baseURL: 'http://127.0.0.1:5174',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    // Do not save authenticated traces or network dumps.
  },
});
