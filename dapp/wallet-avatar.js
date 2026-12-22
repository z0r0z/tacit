import { invaderSvg } from '/prove/invader.js?cb=e8a5ec59';

const MASK_KEY = 'tacit-wallet-mask-v1';
export const maskedAvatarSeed = 0x7461636974n; // "tacit"
export const walletAvatarSrc = (seed) => `data:image/svg+xml;base64,${btoa(invaderSvg(seed, 64))}`;

export function walletMasked(pub) {
  try { return sessionStorage.getItem(MASK_KEY) === pub; } catch { return false; }
}

export function setWalletMasked(pub, masked) {
  try {
    if (masked) sessionStorage.setItem(MASK_KEY, pub);
    else sessionStorage.removeItem(MASK_KEY);
  } catch { }
}
