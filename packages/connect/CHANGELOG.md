# Changelog

All notable changes to `@dusk-network/connect` are documented in this file.

## [0.7.0] - Workspace Consolidation (Unreleased)

`@dusk-network/connect` now lives in the `app-core` workspace and delegates shared wire, node, contract-driver, network, and primitive logic to `@dusk-network/provider-wire`, `@dusk-network/dusk-node`, `@dusk-network/contracts`, `@dusk-network/networks`, and `@dusk-network/primitives`.

### Breaking / Notable Behavior Changes vs standalone `@dusk/connect`

- **Strict CAIP-2 chain IDs (`normalizeChainId`)**: rejects non-canonical Dusk chain IDs such as `dusk:256`, `dusk:007`, and `dusk:01`.
- **Exact amount formatting (`formatLuxToDusk`)**: rejects hex strings (`"0x10"`) and scientific notation / unsafe floats (`1e21`); invalid non-decimal inputs throw `TypeError`.
- **Unified node errors (`Fault`)**: node HTTP/GraphQL/RUES failures now throw `@dusk-network/primitives` `Fault` instances carrying Rusk's own error text (rather than `"Failed to fetch ... (HTTP n)"`), and aborting `waitForTx` rejects with a `Fault` whose `code` is `"aborted"`.
- **Hardened contract function names (`contractCall`)**: rejects invalid function names (such as path traversal `"../x"`) before constructing the Rusk URL.
- **Exact-u64 WASM driver FFI & strict driver initialization**:
  - Built-in WASM driver decoders and `getSchema()` preserve bare JSON integers past `2^53 - 1` (e.g. `9007199254740993`, `U64_MAX`) as exact decimal strings instead of rounding through `JSON.parse`.
  - UTF-8 decoding is fatal, `strictKeys` rejects duplicate and prototype keys at any object nesting depth, and `encodeDriverJson` throws `TypeError` on unsafe JS integers.
  - Non-zero or throwing WASM `init()` now rejects driver loading instead of being silently ignored, `dealloc` errors are no longer swallowed, and `encodeOutputFn` is omitted at runtime when the WASM module does not export `encode_output_fn`.
- **Consistent popup state validation**: `createWebPopupProvider` validates `RES.state` hints with the same typed-state check as `@dusk-network/connect/popup`'s `parsePopupEnvelope`.
