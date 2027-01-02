// Who a send is counted under. The API passes a person's send on, so every one would arrive as the API and the limits per
// caller would be shared by everybody. With POINTS_RELAY_KEY set here and on the API, a request that carries the key is
// counted under the address the API names; without it, or with a wrong one, under the address it came from.
import { createHash, timingSafeEqual } from 'node:crypto';
import { clientKey, ipKey } from './token-bucket.js';

const digest = (s) => createHash('sha256').update(s).digest();

export function senderKey(req, env = process.env) {
  const key = String(env.POINTS_RELAY_KEY || ''), given = String(req.headers?.['x-tacit-relay-key'] || '');
  if (key.length >= 32 && given && timingSafeEqual(digest(given), digest(key))) {
    const who = String(req.headers['x-tacit-relay-client'] || '').trim();
    if (who && who.length <= 45 && /^[0-9a-f:.]+$/i.test(who)) return ipKey(who);
  }
  return clientKey(req, env);
}
