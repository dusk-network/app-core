# Dusk testnet tip page

Send a public tip with an optional memo and read the message back when the transaction is final. This Vite and TypeScript app runs in the browser without a backend or a custom smart contract.

**Both accounts, the amount, and the memo are public onchain.** Keep personal information out of the memo.

## Prerequisites

- Node.js 22.12 or later and npm
- The Dusk Wallet Chrome extension with two profiles
- Testnet DUSK for **Profile 1** from the [faucet](https://docs.dusk.network/developer/faucet/). Select testnet in the wallet before requesting funds.

## Quickstart

1. From the repository root, run `cd examples/tip-page` and then `npm install`.
2. In [src/main.ts](./src/main.ts), replace `PASTE_YOUR_PUBLIC_ACCOUNT` in `RECIPIENT` with **Profile 2's public account**. Keep the quotes.
3. Run `npm run dev` and open the local URL printed by Vite.
4. Connect **Profile 1**, enter an amount and an optional message, and select **Send tip**. Check the recipient, amount, and network in the wallet before approving.

## How it works

Follow the flow in [src/main.ts](./src/main.ts).

1. **Connect and show the balance.** The page binds `<dusk-connect-button>` to the wallet. When the connected account changes, `wallet.subscribe()` triggers a balance lookup on the testnet node.
2. **Check the recipient and network.** `sendTip()` converts DUSK to lux and validates the recipient with `accountToHex()`. It calls `ensureChain({ chainId: TESTNET })` and pins `expected.chainId` to the same network (`dusk:2`) on the public transfer, so a network change cannot redirect the payment.
3. **Wait for finality.** `followTip()` waits two seconds before each of up to 45 lookups. A block can be reverted, so even an execution error is provisional until `isFinal` is true. The page then reports the failure or decodes the memo. See the [transaction lifecycle](https://docs.dusk.network/developer/integrations/tx-lifecycle/).
4. **Check before retrying.** If polling times out or the node becomes unreachable after submission, follow the explorer link. If the wallet reports `outcome_unknown`, check your wallet history before trying again. The payment may already have gone through.

## Tested versions

[View the testnet payment finalized in block 5232745](https://explorer.testnet.dusk.network/transactions/transaction/?id=c6a2e78a666521c8aed03db9cce591e8ff622de9a6bdd3fc3ae3ff72606bbe15).

Tested with `@dusk-network/connect@0.7.1`, `@dusk-network/dusk-node@0.2.0`, and `vite@8.4.6`.
