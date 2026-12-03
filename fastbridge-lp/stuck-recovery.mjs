#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { recoveryPricing } from './lib/recovery-pricing.mjs';

const [file, quoteUnits] = process.argv.slice(2);
try {
  if (!file || !quoteUnits) throw new Error('Usage: node fastbridge-lp/stuck-recovery.mjs <receipts.json> <quote-pool-units>');
  const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  const report = recoveryPricing(data, quoteUnits);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.lineageBps === null ? 2 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
