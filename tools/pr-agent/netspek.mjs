// The code agent's pull request text, written in the team's private pidgin. The translator is NOT here (it is private): it lives on the API host, as secret files, and this asks for it over the same
// secret as the reports (POST /pr-agent/netspek). Nothing here ever throws or blocks a run: null means "keep the plain text" (no API or secret, the host has no translator, a refusal, an error, or
// an answer that is not exactly one non-empty text for each one sent).
import { defang } from './deliver.mjs';

export async function encodeViaApi({ api, secret, texts, fetchImpl = fetch, ms = 20000 }) {
  if (!api || !secret || !Array.isArray(texts) || !texts.length) return null;
  try {
    const r = await fetchImpl(`${String(api).replace(/\/+$/, '')}/pr-agent/netspek`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ texts }), signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return j && j.ok === true && Array.isArray(j.texts) && j.texts.length === texts.length && j.texts.every((x) => typeof x === 'string' && x.trim()) ? j.texts : null;
  } catch { return null; }
}

// The title and body of a pull request, written through the API. The text that comes back is made safe the same way the plain one was (nothing mentioned, nothing linked to an issue): the
// translator takes the zero-width marks out, so they are put back here. -> { title, body } or null (keep the plain ones).
export async function encodePrText({ api, secret, title, body, fetchImpl }) {
  const out = await encodeViaApi({ api, secret, texts: [title, body], fetchImpl });
  return out ? { title: defang(out[0], 100).replace(/\n/g, ' ').trim(), body: defang(out[1], 60000) } : null;
}
