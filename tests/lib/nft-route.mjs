// For a page under test: its private route as it is, but for the fetch a wallet's own NFTs and its picture go by (dapp/private-route.js nftFetch), which the test answers.
// The page calls window.__nft(url, method, body) -> the answer's text, or null when the route is down. Serve this for /private-route.js, and the real file for /private-route.js?real.
export const NFT_ROUTE = `export * from '/private-route.js?real';
export const nftFetch = () => async (u, i) => {
  const b = await window.__nft(String(u), i?.method || 'GET', i?.body || null);
  if (b === null) throw Object.assign(new Error('The private route is not answering. Try again in a minute.'), { routeDown: true });
  return new Response(b, { headers: { 'content-type': 'application/json' } });
};`;
