// Preloaded into every browser suite by tools/run-browser-suites.mjs: whatever a suite asks for (a channel, a path on somebody's machine), the browser started is the
// one playwright-core installed, or BROWSER_CHANNEL if set, and it can reach this machine only. A name on the internet does not resolve in it, as tools/noweb.cjs
// does for Node: a suite that quietly reads a live endpoint fails here at once, instead of on the day the endpoint says something else.
const pw = require('playwright-core');
const RULES = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost , EXCLUDE [::1]';
const only = (o = {}) => {
  const { channel, executablePath, ...rest } = o;
  return { ...rest, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), args: [...(o.args || []), ...(process.env.BROWSER_ONLINE ? [] : [RULES])] };
};
const launch = pw.chromium.launch.bind(pw.chromium), persistent = pw.chromium.launchPersistentContext.bind(pw.chromium);
pw.chromium.launch = (o) => launch(only(o));
pw.chromium.launchPersistentContext = (dir, o) => persistent(dir, only(o));
