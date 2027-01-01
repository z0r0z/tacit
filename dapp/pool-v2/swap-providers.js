// Whether the ETH <-> BTC swap is offered at all. It needs both a mainnet pool v2 deployment with its escrow (deployments.js, with
// nothing left unpinned and a ceremony key) and a provider listed here. With either missing the lane stays as it was: no new swaps.
// While PREVIEW_ONLY is true it is offered only on a page opened with ?poolv2=1 (or with localStorage "tacit-pool-v2" set to "1",
// as the pool's card, card.js), so it can be tried on mainnet before every visitor sees it.
import { deploymentConfig, pinProblems, POOL_V2_DEPLOYMENTS } from './deployments.js';
import { SWAP_LP_BASE } from '../private-route.js';

/** Providers of the swap: { base: SWAP_LP_BASE, name }. Only one behind the private route counts. */
export const SWAP_PROVIDERS = Object.freeze([Object.freeze({ base: SWAP_LP_BASE, name: 'Tacit' })]);

/** True while the swap is offered only in the preview (?poolv2=1). */
export const PREVIEW_ONLY = true;

/** Whether this page is in the pool v2 preview: ?poolv2=1 in its address, or localStorage "tacit-pool-v2" is "1" (as card.js). */
export function previewOn() {
  try {
    if (new URL(globalThis.location?.href).searchParams.get('poolv2') === '1') return true;
    return globalThis.localStorage?.getItem('tacit-pool-v2') === '1';
  } catch { return false; }
}

export const onThisMachine = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(String(url ?? ''));

/**
 * -> { deployment, provider } or null. `override` (globalThis.__tacitPoolV2Swap, for a local test stack) is taken only when its node
 * and its provider are both on this machine, so no page or stored setting can point a person's swap anywhere else. `preview`: whether
 * a swap may be offered at all while PREVIEW_ONLY holds (outside the preview it is not).
 */
export function swapSetup({ deployments = POOL_V2_DEPLOYMENTS, providers = SWAP_PROVIDERS, override = globalThis.__tacitPoolV2Swap, preview = !PREVIEW_ONLY || previewOn() } = {}) {
  if (override?.deployment && onThisMachine(override.deployment.rpc) && onThisMachine(override.provider?.base)) return override;
  if (!preview) return null;
  const entry = deployments['1'];
  if (!entry || entry.verifier === 'dev' || pinProblems(entry).length || !entry.contracts?.escrow) return null;
  const config = deploymentConfig(1, deployments);
  const provider = providers.find((p) => p?.base === SWAP_LP_BASE);
  return config && provider ? { deployment: { ...config, escrow: entry.contracts.escrow }, provider } : null;
}
