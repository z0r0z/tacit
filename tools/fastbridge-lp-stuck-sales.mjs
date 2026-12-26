#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { reconcileStuckSales, saleReceipt } from '../fastbridge-lp/lib/stuck-sale-receipts.mjs';

async function main([command, path, base = 'http://127.0.0.1:3000', ...extra]) {
  if (!path || extra.length || !['receipt', 'report'].includes(command)) {
    throw new Error('usage: fastbridge-lp-stuck-sales.mjs receipt SALE.json | report MANIFEST.json [LOCAL_ESPLORA_URL]');
  }
  const input = JSON.parse(await readFile(path, 'utf8'));
  if (command === 'receipt') return saleReceipt(input);
  const url = new URL(base);
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.protocol !== 'http:' ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('use the HTTP Esplora endpoint of your local Bitcoin node');
  }
  const read = async (path) => {
    const response = await fetch(url.href.replace(/\/$/, '') + path, {
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`local Esplora returned HTTP ${response.status} for ${path}`);
    return path.startsWith('/block-height/') || path === '/blocks/tip/hash'
      ? (await response.text()).trim()
      : response.json();
  };
  return reconcileStuckSales({ ...input, read });
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
