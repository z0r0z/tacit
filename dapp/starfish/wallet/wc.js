// A phone has no wallet extension: Safari and Chrome there show the Starfish pages no Ethereum wallet. A wallet app paired through WalletConnect fills
// that gap, as it does on the pay, trade and front pages: a QR code on a computer, the wallet app's own button on a phone. evm-wallet.js hears the
// provider announced here and offers it next to any browser wallet. Nothing of WalletConnect loads, and no relay is reached, until the reader picks it.
import { announceWalletConnect, wcSheets, overlayHost, WC_PROJECT_ID } from '/walletconnect.js?cb=ee561a77';

export const startWalletConnect = (rpc) => announceWalletConnect({
  projectId: WC_PROJECT_ID, chains: [1], rpcMap: { 1: rpc },
  metadata: { name: 'Starfish', description: 'Private money on Ethereum.', url: location.origin, icons: [`${location.origin}/tac-logo.png`] },
  ...wcSheets(overlayHost()),
});
