// The injected Ethereum wallet, as the mint panel asks for it. Nothing here knows about Praxis.
const DECLINED = 4001;

export function injectedWallet(provider = globalThis.ethereum, { every = 3000, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const ask = async (method, params) => {
    try { return await provider.request({ method, params }); }
    catch (e) {
      if (e?.code === DECLINED) throw new Error('The wallet declined it.');
      throw new Error(e?.message || 'The wallet could not do it.');
    }
  };
  const address = (list) => (Array.isArray(list) && /^0x[0-9a-fA-F]{40}$/.test(list[0] || '') ? list[0] : null);
  return {
    available: () => !!provider?.request,
    /** the account already shared with this page, without asking for one */
    accountIfKnown: async () => (provider?.request ? address(await ask('eth_accounts').catch(() => [])) : null),
    connect: async () => {
      const account = address(await ask('eth_requestAccounts'));
      if (!account) throw new Error('The wallet gave no address.');
      return account;
    },
    chain: () => ask('eth_chainId'),
    switchTo: (chainId) => ask('wallet_switchEthereumChain', [{ chainId }]),
    send: ({ from, to, data }) => ask('eth_sendTransaction', [{ from, to, data }]),
    /** EIP-747. Its parameters are an object, not an array, unlike every other call here. */
    watch: ({ address, symbol, decimals }) => ask('wallet_watchAsset', { type: 'ERC20', options: { address, symbol, decimals } }),
    /** waits for the receipt and tells a reverted transaction from a mined one */
    mined: async (hash) => {
      for (;;) {
        const receipt = await ask('eth_getTransactionReceipt', [hash]).catch(() => null);
        if (receipt) {
          if (BigInt(receipt.status || 0) !== 1n) throw new Error('Sepolia rejected the transaction.');
          return receipt;
        }
        await wait(every);
      }
    },
  };
}
