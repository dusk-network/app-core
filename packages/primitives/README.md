# @dusk-network/primitives

What every Dusk package and app shares, with no dependencies: chains, identifiers, assets and amounts, faults, and text made safe to show.

```ts
import { DUSK_ASSET, parseAmount, parseChainId, parsePrincipal, classifyIdentifier } from "@dusk-network/primitives";

parseChainId("dusk:2"); // { family: "dusk", id: 2 }
parseChainId("dusk:02"); // null: one chain is written one way

classifyIdentifier(typed); // "account", "address", "schnorr", "contract", "evm" or null, by its form alone
parsePrincipal(typed); // { kind, value }, with the key or the checksum checked, or null

parseAmount(DUSK_ASSET, "10.5"); // { asset: DUSK_ASSET, atoms: 10_500_000_000n }
```

- **Identifiers** are branded strings: `MoonlightKey`, `PhoenixAddress`, `SchnorrKey`, `ContractId`, `TxHash`, `EvmAddress`. Only a check makes one. BLS12-381 and JubJub keys are checked to be canonical, nonidentity points of the prime-order subgroup, and EVM addresses in mixed case against EIP-55. A contract ID and a hash are 64 lower-case hex digits; `toWireHex` writes the 0x form.
- **`isAccount` trims** what it's given, as a typed account may have spaces around it. Every `parse…` function is strict about them.
- **Amounts** are whole units of an asset. Two assets don't add up, and `rescaleAmount` throws where decimals would be lost unless it's told how to round. No function takes a fraction of DUSK as a number.
- **`Fault`** is the one error: `code`, `phase`, and `submission`, whether a transaction is `"not_sent"`, `"unknown"` or `"sent"`. One thrown while a transaction was being sent is `"unknown"` unless it says otherwise.
