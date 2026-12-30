// The wallet and API use the same bytes. Bind the account and the public destination as well as the text.
export const CHAT_LIMIT = 400;
export const CHAT_MODERATOR = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20'; // ross.wei
export function validPost(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= CHAT_LIMIT && text.trim() === text
    && text.split('\n').length <= 6 && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replaceAll('\n', ''));
}
export function chatMessage({ account, signedAt, text }) {
  return ['Publish to https://tacit.finance/chat/', 'Public wallet: ' + account,
    'Signed at: ' + new Date(signedAt).toISOString(), '', text].join('\n');
}
// action: remove (target is the post's time), block or unblock (target is a wallet).
export function modMessage({ action, target, signedAt }) {
  return ['Moderate https://tacit.finance/chat/', 'Action: ' + action, 'Target: ' + target,
    'Signed at: ' + new Date(signedAt).toISOString()].join('\n');
}
