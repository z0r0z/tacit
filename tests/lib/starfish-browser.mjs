// Serve the real dapp from disk. Each journey gets a fresh storage partition.
// noweb.cjs covers Node. Browser requests need their own HTTP and WebSocket rules.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const dapp = fileURLToPath(new URL('../../dapp/', import.meta.url));
export const origin = 'https://starfish.test';

// No sealed session in these journeys. Mirror the shared sign-in marker on reload.
export const emptySession = `
  export function keep() {}
  export function forget() {}
  export async function recall() { return null; }
  export const stillConnected = () => !!localStorage.getItem('tacit-trade-wallet');`;

export function launchChrome() {
  return chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
}

export async function offlineContext(browser, width, { mocks = {}, reducedMotion = 'reduce' } = {}) {
  const phone = width === 390;
  const ctx = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion, serviceWorkers: 'block',
  });
  ctx.setDefaultTimeout(20_000);
  await ctx.routeWebSocket('**/*', socket => socket.close());
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (Object.hasOwn(mocks, url.pathname)) return route.fulfill({ contentType: 'text/javascript', body: mocks[url.pathname] });
    return route.fulfill({ path: dapp + url.pathname.slice(1).replace(/\/$/, '/index.html') });
  });
  return ctx;
}
