// A test that stands in for the public explorers (a stubbed fetch that answers mempool.space and blockstream.info) tests the page that reads them as it did: one that names no API gateway.
// The wallet's own Bitcoin reads go through the private route on a page that names one (dapp/esplora-route.js), and a stubbed fetch is not that road.
//   import './_no-route.mjs';   (before the page's module is imported)
import { ROUTE } from '../dapp/private-route.js';
ROUTE.api = null;
