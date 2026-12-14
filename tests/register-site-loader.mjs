// `node --import ./tests/register-site-loader.mjs test.mjs`: site-path imports ('/x.js?cb=…') resolve into dapp/, as the host serves them.
import { register } from 'node:module';
register('./recover-loader.mjs', import.meta.url);
