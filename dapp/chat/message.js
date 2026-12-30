// The wallet, the chat key and the API use the same bytes.
export const CHAT_LIMIT = 1000;
export const CHAT_IMAGE_MAX = 1000000;          // bytes of one image
export const CHAT_GIF_MAX = 4000000;            // and of one GIF, which cannot be made smaller and keep moving
export const CHAT_SESSION_MS = 7 * 86400000;    // how long one wallet signature lets this browser post
export const CHAT_MOD_SESSION_MS = CHAT_SESSION_MS;   // the moderator's too; removing and blocking take the wallet each time
export const CHAT_REACTIONS_MAX = 12;           // different emoji on one post
export const CHAT_MIN_TAC_BASE_UNITS = 100000000n; // 1 TAC (8 decimals): posting takes this much TAC, or an NFT from the shop
// A Bitcoin TAC proof made for chat is signed over this and the Ethereum account it unlocks, so it unlocks no other (tacit.js builds it).
export const CHAT_GATE_DOMAIN = 'tacit-chat-gate-v1';
export const CHAT_MODERATOR = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'; // ross.wei

const clean = (text) => !/[\p{Cc}\p{Cs}\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff\u061c\u115f\u1160\u3164\uffa0]|\p{M}{6}/u.test(text.replaceAll('\n', ''));
export function validPost(text, hasImage = false) {
  if (typeof text !== 'string' || text.length > CHAT_LIMIT || text.trim() !== text) return false;
  return (text.length > 0 || hasImage) && text.split('\n').length <= 12 && clean(text);
}
export const validEmoji = (e) => e === ':tac:' || (typeof e === 'string' && e.length <= 16 && /^\p{RGI_Emoji}$/v.test(e));   // ':tac:' is our own mark

// Signed once by the wallet: it lets `key` (an address whose private key stays in this browser) post for `account` until `expires`.
// Laid out as Sign-In with Ethereum (EIP-4361), so a wallet can warn when a page other than tacit.finance asks for it. `nonce` comes
// from the API and carries the time it was given out, which is `issuedAt`: the sign-in cannot be dated later than it was asked for.
const checksummed = (address, keccak) => {
  const h = keccak(new TextEncoder().encode(address.slice(2)));
  return '0x' + [...address.slice(2)].map((c, i) => (((h[i >> 1] >> (i % 2 ? 0 : 4)) & 15) >= 8 ? c.toUpperCase() : c)).join('');
};
export function sessionMessage({ account, key, nonce, issuedAt, expires }, keccak) {
  return ['tacit.finance wants you to sign in with your Ethereum account:', checksummed(account, keccak), '',
    'Sign in to Tacit chat. No transaction and no cost. The chat key ' + key + ' can only post in this chat.', '',
    'URI: https://tacit.finance/chat/', 'Version: 1', 'Chain ID: 1', 'Nonce: ' + nonce,
    'Issued At: ' + new Date(issuedAt).toISOString(), 'Expiration Time: ' + new Date(expires).toISOString()].join('\n');
}
// Signed by the chat key for each thing done. `image` is the sha256 of the picture's bytes, or ''.
export function actionMessage({ type, account, signedAt, text = '', reply = null, image = '', id = null, emoji = '', on = false }) {
  return 'Tacit chat action\n' + JSON.stringify([type, account, signedAt, text, reply, image, id, emoji, on]);
}
// 'here' (on: shown as online, or not) is signed the same way and writes nothing.
// action: remove (target is the post's id), block or unblock (target is a wallet). Always signed by the moderator's wallet.
export function modMessage({ action, target, signedAt }) {
  return ['Moderate https://tacit.finance/chat/', 'Action: ' + action, 'Target: ' + target,
    'Signed at: ' + new Date(signedAt).toISOString()].join('\n');
}
// Ends every chat sign-in this wallet made before now, on every device.
export function revokeMessage({ account, signedAt }) {
  return ['End chat sign-ins on https://tacit.finance/chat/', 'Wallet: ' + account, 'Signed at: ' + new Date(signedAt).toISOString()].join('\n');
}
