// Whether the ETH <-> BTC swap is offered at all. It needs both a mainnet pool v2 deployment with its escrow (deployments.js, with
// nothing left unpinned and a ceremony key) and a provider listed here. With either missing the lane stays as it was: no new swaps.
import { deploymentConfig, pinProblems, POOL_V2_DEPLOYMENTS } from './deployments.js';
import { SWAP_LP_BASE } from '../private-route.js';

/** Providers of the swap: { base: SWAP_LP_BASE, name }. None is listed: nobody runs one yet. Only one behind the private route counts. */
export const SWAP_PROVIDERS = Object.freeze([]);

export const onThisMachine = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(String(url ?? ''));

/**
 * -> { deployment, provider } or null. `override` (globalThis.__tacitPoolV2Swap, for a local test stack) is taken only when its node
 * and its provider are both on this machine, so no page or stored setting can point a person's swap anywhere else.
 */
export function swapSetup({ deployments = POOL_V2_DEPLOYMENTS, providers = SWAP_PROVIDERS, override = globalThis.__tacitPoolV2Swap } = {}) {
  if (override?.deployment && onThisMachine(override.deployment.rpc) && onThisMachine(override.provider?.base)) return override;
  const entry = deployments['1'];
  if (!entry || entry.verifier === 'dev' || pinProblems(entry).length || !entry.contracts?.escrow) return null;
  const config = deploymentConfig(1, deployments);
  const provider = providers.find((p) => p?.base === SWAP_LP_BASE);
  return config && provider ? { deployment: { ...config, escrow: entry.contracts.escrow }, provider } : null;
}
