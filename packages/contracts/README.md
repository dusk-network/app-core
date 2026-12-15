# `@dusk-network/contracts`

Pure TypeScript binary (`rkyv`) codecs for Dusk's core contract families plus a SHA-256 pinned, lossless-JSON WebAssembly `ConvertibleContract` data-driver loader.

## Included codecs

- **Sozu** (`sozu.ts`): Hub contract lookup args & option decoding, `balance_of` account encoding (`01 + raw` 194 bytes), pool `exchange_rate`, substrate fees & feature flags, `sozu_stake` / `sozu_unstake` amounts, and pool/stDUSK event decoders.
- **DuskEVM OP Stack** (`duskevm.ts`): All OptimismPortal, DisputeGameFactory, AnchorStateRegistry, and VirtualGameHub reads, plus pure-TS `depositETHToWithValue` and `finalizeWithdrawalTransaction` encoders/decoders and `proveWithdrawalTransaction` readback/verification.
- **Hyperlane** (`hyperlane.ts`): Route, token (`balance_of`, `allowance`, `approve`), mailbox reads/events, `transfer_remote` / `quote_transfer_remote`, `claim_pending_for`, and compressed-key `duskRecipientHash`.
- **Native Stake & Transfer** (`stake.ts`): `get_stake`, `get_stake_keys`, native `reward` events, and `contract_balance` args.
- **WASM Data Driver FFI** (`driver.ts`): SHA-256 pinned loader & cache (`loadWasmDataDriver`, `fetchWasmDataDriver`, `createDriverCache`, `createDriverLoader`) with lossless exact-integer JSON decoding (`parseJsonExact`), bounded 64 KiB -> 2 MiB output growth, guaranteed deallocation, and `encodeProveWithdrawalTransactionWithDriver` (which verifies decoded fields and zero-filled alignment padding).

## Example

```ts
import { encodeDepositETHToWithValue, encodeHubContract } from "@dusk-network/contracts/codecs";

const hubArgs = encodeHubContract("pool");
const depositArgs = encodeDepositETHToWithValue({
  amountLux: 1_000_000_000n,
  to: "0x1111111111111111111111111111111111111111",
});
```

## License

MPL-2.0
