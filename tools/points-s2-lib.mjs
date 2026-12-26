// Shared by the points season 2 tools: a service block of worker-relay/render.yaml, its environment, and the marked regions a tool fills in.
//
// A region is the lines between `# >>> <name> ...` and `# <<< <name>` inside a service block; spliceRegion replaces what is between them and leaves the
// markers (and everything else in the file) byte for byte. No YAML library: the blueprint's env entries are `- key:` followed by `value:` or `sync:`.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const RENDER_YAML = join(ROOT, 'worker-relay/render.yaml');

// The block of the service called `name`: [start, end) offsets into `text`.
export function serviceRange(text, name) {
  const m = new RegExp(`^ {2}- type: [a-z]+\\n {4}name: ${name}\\n`, 'm').exec(text);
  if (!m) throw new Error(`${name} is not a service in the blueprint`);
  const next = text.indexOf('\n  - type: ', m.index + 1);
  return [m.index, next === -1 ? text.length : next];
}

const JSON_STRING = /^"(?:[^"\\]|\\.)*"/;
// A YAML scalar as these blueprints write it: a double-quoted string, or a bare word that may be followed by a comment.
export function scalar(raw) {
  const t = String(raw).trim();
  const q = JSON_STRING.exec(t);
  if (q) return JSON.parse(q[0]);
  return t.replace(/\s+#.*$/, '').trim();
}

// The environment a block declares: { env: { NAME: value } for what has a value, dashboard: [NAME] for `sync: false`, keys: every name in order }.
export function blueprintEnv(text, name) {
  const [a, b] = serviceRange(text, name);
  const block = text.slice(a, b);
  const env = {}, dashboard = [], keys = [];
  for (const m of block.matchAll(/^ {6}- key: (\w+)[^\n]*\n {8}(value|sync): ([^\n]*)/gm)) {
    keys.push(m[1]);
    if (m[2] === 'sync') dashboard.push(m[1]);
    else env[m[1]] = scalar(m[3]);
  }
  return { env, dashboard, keys };
}

export const regionMarkers = (region) => ({ open: `# >>> ${region}`, close: `# <<< ${region}` });

// Replace the body of `region` inside service `name`. The body is whole lines (each already indented); returns the new text.
export function spliceRegion(text, name, region, body) {
  const [a, b] = serviceRange(text, name);
  const block = text.slice(a, b);
  const { open, close } = regionMarkers(region);
  const lines = block.split('\n');
  const i = lines.findIndex((l) => l.trim().startsWith(open)), j = lines.findIndex((l) => l.trim().startsWith(close));
  if (i < 0 || j < 0 || j < i) throw new Error(`${name}: the region "${region}" is not marked in the blueprint (expected a "${open} ..." line and a "${close}" line)`);
  const next = [...lines.slice(0, i + 1), ...(body ? body.replace(/\n$/, '').split('\n') : []), ...lines.slice(j)].join('\n');
  return text.slice(0, a) + next + text.slice(b);
}

// The body of a region, to compare with what a tool would write.
export function readRegion(text, name, region) {
  const [a, b] = serviceRange(text, name);
  const lines = text.slice(a, b).split('\n');
  const { open, close } = regionMarkers(region);
  const i = lines.findIndex((l) => l.trim().startsWith(open)), j = lines.findIndex((l) => l.trim().startsWith(close));
  if (i < 0 || j < 0 || j < i) return null;
  return lines.slice(i + 1, j).join('\n');
}

export const readBlueprint = (file = RENDER_YAML) => readFileSync(file, 'utf8');
export const writeBlueprint = (text, file = RENDER_YAML) => writeFileSync(file, text);

// "sec" as an ISO time, for the tables
export const iso = (sec) => new Date(Number(sec) * 1000).toISOString().replace('.000Z', 'Z');
export const dayOf = (sec) => Math.floor(Number(sec) / 86400);
