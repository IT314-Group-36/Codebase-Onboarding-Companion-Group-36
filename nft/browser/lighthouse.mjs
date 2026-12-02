import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';

const artifacts = process.env.NFT_ARTIFACTS;
if (!artifacts) throw new Error('Launch Lighthouse through scripts/run_all_nft.py');

const browser = await launch({
  chromePath: chromium.executablePath(),
  chromeFlags: [
    '--headless',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ],
});
const budgets = { lcp_ms: 2500, cls: 0.1 };
const runs = [];
try {
  for (let sample = 1; sample <= 3; sample++) {
    const { lhr, report } = await lighthouse('http://127.0.0.1:5174/', {
      port: browser.port,
      onlyCategories: ['performance', 'accessibility'],
      logLevel: 'error',
      output: 'json',
    });
    await writeFile(join(artifacts, `lighthouse-${sample}.json`), report);
    if (lhr.runtimeError) throw new Error(lhr.runtimeError.message);
    const { audits } = lhr;
    runs.push({
      lcp_ms: audits['largest-contentful-paint'].numericValue,
      cls: audits['cumulative-layout-shift'].numericValue,
      tbt_ms: audits['total-blocking-time'].numericValue,
      transfer_bytes: audits['total-byte-weight'].numericValue,
    });
  }
} finally {
  await browser.kill();
}
const medians = Object.fromEntries(Object.keys(runs[0]).map((key) => [
  key, runs.map((run) => run[key]).sort((a, b) => a - b)[1],
]));
await writeFile(join(artifacts, 'lighthouse-summary.json'), JSON.stringify({ budgets, medians, runs }, null, 2));
process.exitCode = Object.keys(budgets).some((key) => !(medians[key] <= budgets[key])) ? 1 : 0;
