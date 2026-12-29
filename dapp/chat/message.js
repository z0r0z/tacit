// The wallet and API use the same bytes. Bind the account and the public destination as well as the text.
export const CHAT_LIMIT = 400;
export function validPost(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= CHAT_LIMIT && text.trim() === text
    && text.split('\n').length <= 6 && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replaceAll('\n', ''));
}
export function chatMessage({ account, signedAt, text }) {
  return ['Publish to https://tacit.finance/chat/', 'Public wallet: ' + account,
    'Signed at: ' + new Date(signedAt).toISOString(), '', text].join('\n');
}
