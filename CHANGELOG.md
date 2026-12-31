# Changelog

All notable changes to this package are listed here. It follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `@dusk-network/primitives` exports `isUint8Array`, which takes a `Uint8Array` from any realm and refuses every other type ([#92](https://github.com/dusk-network/app-core/issues/92)).

### Fixed

- Reject views other than `Uint8Array` in `keccak256` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Reject views other than `Uint8Array` in the decoders of `DuskDataDriver` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Accept cross-realm `Uint8Array` in `rawKeyToAccount`, `@dusk-network/contracts` account decoders and `readClaimPendingFor` ([#89](https://github.com/dusk-network/app-core/issues/89)).
- Reject forged `Symbol.toStringTag` on non-`Uint8Array` views in `@dusk-network/contracts` codecs and Sozu/bridge readers ([#89](https://github.com/dusk-network/app-core/issues/89)).
- Reject views other than `Uint8Array` in `loadWasmDataDriver` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Reject forged `Symbol.toStringTag` on non-`Uint8Array` views in `DuskNode.preverify` and `DuskNode.readContract` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Accept `Uint8Array` subclasses with their own `Symbol.toStringTag` in `DuskNode.preverify` and `DuskNode.readContract` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Accept cross-realm `Uint8Array` in `duskRecipientOf`, `decodeBridgeCall`, `decodeWithdrawal`, `recordsOf`, `createLeafHeightTap` and `readSozuStatus` ([#92](https://github.com/dusk-network/app-core/issues/92)).
- `readTransferRemote` returns `null` for a value that is neither a `Uint8Array` nor hex ([#92](https://github.com/dusk-network/app-core/issues/92)).
- Reject views other than `Uint8Array` in the `args` of `readContract` from `/history` ([#92](https://github.com/dusk-network/app-core/issues/92)).

## [0.23.0]

### Added

- `@dusk-network/dusk-node` exposes node error codes, retry hints and retry delays in seconds on `Fault.detail`. Contract reads use the node code to detect feeder calls.
- `DuskNode.feeSummary()` reads a v1 snapshot of eligible demand, queued count, prices and admission limits. Unsupported endpoints return `null`. Malformed or unknown versions throw `bad_response`.
- `@dusk-network/primitives` and `@dusk-network/app-core/gas` export `FeeSummary`, `FeeSummaryLimits` and `FeeSummaryGasPrice`. `defaultGasPrice({ summary })` uses the higher of the client and node minima until eligible count, gas or bytes reach a block limit, then clamps the median. The ceiling defaults to five times the client minimum (5 lux by default). A node minimum above it yields the ceiling with `busy: true`.
- `@dusk-network/primitives` and `@dusk-network/app-core/gas` export `SHIELDED_TRANSFER_GAS` for Phoenix transfers and unshielding, `SHIELD_GAS` for shielding, and `STAKE_GAS` for native staking, unstaking and reward withdrawals.

### Changed

- Recalibrated public transfer, Sozu, DuskEVM deposit and Hyperlane gas defaults for Cerberus. Higher limits increase the maximum fee and the balance required to cover it.
- DuskEVM proofs and claims now reserve 100M gas plus the withdrawal's own gas, with the same 1M relay minimum. The default total rises from 51M to 101M.

## [0.22.1]

### Changed

- `/bridge`, `/shielded`, and `/sozu` (`@dusk-network/protocols@0.1.1`): run independent block-time, transaction-detail, deposit-call, shielded-block, note-valuation, and Sozu-fact reads with bounded 4-way concurrency while preserving input-order application, prefix-only cache writes, and first-in-order error reporting. `shieldedHistory`'s `valueOf` callback may now overlap up to 4 concurrent reads, and bridge `requests` counts every batch started in a failing wave.

### Fixed

- `bridgeStatus` (`@dusk-network/protocols@0.1.1`): reads EVM payouts in windows of up to 5,000 blocks, narrows the first window on short-history RPCs, keeps recent coverage when PublicNode refuses older logs, persists the archive horizon edge so cached refreshes stop re-probing past pruned blocks, and restarts from the head if a cached scan can no longer bridge to the tip without a gap.
- `@dusk-network/archive@0.1.1` and `@dusk-network/protocols@0.1.1`: reject invalid non-null `network` values (such as network name strings like `"testnet"` or malformed objects) with `TypeError` instead of silently treating them as `null`, while continuing to treat valid unknown Dusk chain IDs (e.g. `0`, `99`, `"dusk:99"`) as manifest-less networks.

## [0.22.0]

### Added

- Workspace packages published to both npm (`@dusk-network/*`) and JSR (`@dusk/*`): `primitives`, `networks`, `provider-wire`, `dusk-node`, `archive`, `contracts` (pure `./codecs` and optional `./driver` subpaths), `protocols` (including `./hyperlane` and `./domains`), and `connect` (`0.7.0`), alongside the root `@dusk-network/app-core` / `@dusk/app-core` (`0.22.0`) facade.
- `/history`: `createAccountHistory` and `protocols`, from `@dusk-network/archive` and `@dusk-network/protocols`.

### Changed

- Every root entry point is a compiled TypeScript re-export of `@dusk-network/primitives` or `@dusk-network/protocols`, shipped from `dist/` for npm and native `.ts` via root `deno.json` + per-package `jsr.json` for JSR.
- Root `peerDependencies` now requires `@dusk-network/networks@^0.6.0` (matching `@dusk-network/protocols` and `@dusk-network/archive`).
- `/duskevm-withdrawals`: only `prepareProof` loads a data driver, the Portal's, from `drivers.optimismPortal` or the SHA-256-pinned file under `driversUrl`; both paths enforce canonical zero-filled alignment padding on encoded proof bytes.
- `/payment-links`: `readPaymentLink` refuses words before a link (`LINK_ALONE`), words after it (`LINK_UNCLEAR`), a second link (`LINK_SEVERAL`), and raw C0/C1 control characters before URL normalization.
- `/history`: the archive's failures are `Fault`s (`timeout`, `unreachable`, `invalid_input`), and `createArchive` requires `https:` or loopback `http:` URLs when using `fetch`.

### Removed

- `/payment-links`: `readPastedLink`, `pastedDuskNames`, `LINK_DISAGREES`, `Disagreement` and `PastedLinkRead`.

## [0.21.0]

### Added

- `/account` validates BLS12-381 accounts, Phoenix shielded addresses and EIP-55 addresses. It also exposes base58 and raw public key conversion.
- `/format` formats dates, durations and identifiers (dropping unused `aboutWords` from `@dusk-network/networks@0.4.0`). `/duskevm` provides bridge codecs, contract lookups, claim timing and eligibility without viem.
- `/gas` includes transfer, deposit, withdrawal and Sozu limits. `/sozu` includes contract calls, status, fee decoding and both native and Sozu rate estimates.
- `/history` exposes `parseJsonExact` and `readContract` (with optional `AbortSignal`) for node JSON and binary contract reads.

### Changed

- The npm package now requires `@dusk-network/networks` as a peer in `>=0.4.0 <0.6.0`. All runtime and type imports use its manifest root. JSR uses `@dusk/networks@^0.5.0` because the JSR CLI rejects the npm comparator range.
- `viem` remains optional and confined to `/duskevm-withdrawals`. The SDK ships no WASM or test drivers.
- Payment requests validate both Phoenix points (`recipientKind` now returns `"unknown"` for malformed 64-byte keys while preserving `"public"` hints for 96-byte shape checks). Payment input, deposit encoding and configured bridge addresses reject invalid mixed-case checksums. Read-only activity and arrival matching preserve historical deposits and service memos regardless of their letter case.

### Fixed

- Archive and bridge JSON parsing preserves unsafe integers without overflowing the regex stack on long escaped strings.
- Withdrawal integration tests fetch both SHA-256-pinned drivers from the public bridge frontend.

## [0.20.0]

### Added

- `/payment-links`: `Disagreement`, what in a pasted message isn't its link's, as `readPastedLink` gives it (`disagrees`): the part, "amount", "network", "memo", "name", "address" or "other", and what the message and the link each say of it
- `/names`: `toSuggestions`, what Send's To offers for a name typed in it, the person's own profiles and contacts first, and whether a .dusk name may be guessed from it: "Profile" offers Profile 2, never profile.dusk

### Changed

- `/payment-links`: `readPastedLink` says what in a message isn't its link's: "The message says 0.002 DUSK; its link asks 0.15 DUSK.", "The message says Mainnet; its link pays on Testnet.", "The message says sofiadesign.dusk; its link pays 26dtBf…xSS93z.", and `LINK_DISAGREES` only where no one part is
- `/payment-links`: `readPastedLink` and `pastedDuskNames` read who a request's line says asks as a name: "sofiadesign . dusk asks you…", "sofiadesign. dusk" and "sofiadesign dot dusk" are sofiadesign.dusk
- `/payment-links`: `readPastedLink` reads a number after "Total", "Amount" or "Sum" as an amount: "Total 0.15" above a request for 0.02 is refused
- `/payment-links`: `readPastedLink` refuses a Dusk address in a message that isn't the one its link pays, as "Pay to <another account>" above a request, and reads the one it pays as no amount
- `/names`: `nameDuskNames`, `profileNameCheck`, `passesForDuskName` and `duskNameLookAlike` read a ring point, a two dot leader, a black circle, a point in brackets and a dot under the letter before "dusk" as a full stop: "sofiadesign⸰dusk", "sofiadesign[.]dusk" and "sofiadesigṇdusk" are sofiadesign.dusk

## [0.19.0]

### Added

- `/names`: `duskNameLookAlike`, what Send's To says at once of a recipient that looks like a .dusk name it isn't: "That looks like sofiadesign.dusk, but it isn't. Check it, or paste it again." for "sofiadesign·dusk"

### Changed

- `/payment-links`: `readPastedLink` reads the whole message before a link, every line, and refuses it where any amount, network or .dusk name it states isn't the link's (`LINK_DISAGREES`): "You're asked to pay 0.012 DUSK to alice.dusk" above a link to another account
- `/payment-links`: `readPastedLink` reads a message without what can't be seen and in the letters it looks like, and "You are asked", "Please pay" and "Pay … DUSK" as the wallets' own words: a zero-width space, a Cyrillic о or a Cyrillic К no longer lets a link for 0.15 fill in under a line saying 0.002
- `/payment-links`: `readPastedLink` refuses a message that turns what's shown around, and an amount written in letters that look like digits, in another script's digits, as "1٠5" with an Arabic-Indic zero, with a mark over a digit, or with what can't be seen between its digits, and words before a link longer than any message the wallets write; it reads "1 234.5 DUSK" whole, and "testnet·dusk" as a name, not a network
- `/payment-links`: `pastedDuskNames` gives every .dusk name a message gives, wherever it is, to look up
- `/payment-links`: `readPastedLink` reads "DUSK:" before a link as a word, not a second link
- `/names`: `nameDuskNames`, `profileNameCheck` and `passesForDuskName` read a dot above, a Braille dot and other one-dot points as a full stop, and the spaces around a point as none: "sofiadesign˙dusk", "sofiadesign⠄dusk" and "sofiadesign · dusk" are sofiadesign.dusk

## [0.18.0]

### Added

- `/payment-links`: `LINK_DISAGREES`, "The message and its link don't agree.", what `readPastedLink` says of a request shared as a message whose line says another amount, memo, network or name than its link
- `/payment-links`: `pastedDuskNames`, the .dusk names a shared request's line names who asks by, to look up for `readPastedLink` (`owners`) as `profileNameCheck` takes them

### Changed

- `/names`: `nameDuskNames`, `profileNameCheck` and `passesForDuskName` read any point as a full stop: "sofiadesign·dusk" with a middle dot, a bullet or an ideographic full stop is sofiadesign.dusk
- `/requests`: `matchRequests` counts no payment made before a request was asked, however little before, and none whose memo is another of the requests' for this one
- `/payment-links`: `readPastedLink` refuses a request shared as a message whose line says what its link doesn't, as "0.002 DUSK" above a link for 0.15 (`LINK_DISAGREES`)
- `/payment-links`: `readPastedLink` ends a link at its first space or line break, and refuses any words after it as `LINK_UNCLEAR`, whatever the link ends with: "danke!" after its memo never joins it

## [0.17.0]

### Added

- `/recovery-words`: `wordSuggestions`, the words of the wallet's own BIP-39 list that start with what's typed in a recovery-word box, from two letters, up to four in the list's order, read in any case, spacing and accents
- `/recovery-words`: `isRecoveryWord`, whether a word typed is one of the list's, read the same way

### Changed

- `/recovery-words`: `recoveryWordsMatch` reads a word typed with accents as the word without them: "légal" is "legal"

## [0.16.0]

### Added

- `/recovery-words`: `recoveryWordsMatch`, whether the recovery words typed are the phrase's at the places asked, yes or no and nothing else, in any case and spacing, with `RECOVERY_WORDS_MISMATCH`, all a mismatch says, and `RECOVERY_WORDS_SHOW`, in both wallets' words
- `/payment-links`: `readPastedLink`, what text pasted in Send's To asks of Send, the same in every wallet: a link alone read whole, a request shared as a message read by its one link, its line break there or not, and refused with two links (`LINK_SEVERAL`) or words after it (`LINK_UNCLEAR`)
- `/sozu`: `POSITION_WORDS`, what Sozu's card calls each figure in both wallets, its rewards "Rewards so far, before deposit fees"
- `/names`: `passesForDuskName`, whether a contact's name passes for a .dusk name it isn't saved from, read in plain letters: "sofiadesign.ᴅᴜꜱᴋ" does

### Changed

- `/export`: `REWARD_WORDS.sozuGrown` says it's after deposit fees: "Sozu, grown while held, after deposit fees"
- `/names`: names look alike with any thin upright stroke for another, an i, an l, a 1, a ! or a |: "Davld" and "Dav!d" like "David", "ian" like "lan"
- `/names`: names look alike with a $ for an s, an @ for an a and a € for an e, and in circled, white-on-black, squared or small capital letters: "ⓓⓐⓥⓘⓓ" like "David"
- `/names`: `nameDuskNames` and `profileNameCheck` read a .dusk name in small capitals or circled letters as one: "sofiadesign.ᴅᴜꜱᴋ" is sofiadesign.dusk
- `/payment-links`: `readPaymentLink` refuses a tab or a line break in a link's amount as it's written, which a browser drops from an https link: "0.001", a tab and "5" isn't 0.0015

## [0.15.0]

### Added

- `/payment-links`: `requestMessage`, a request as both wallets share it: "sofiadesign.dusk asks you to pay 0,03 DUSK · Factura 33", then "Pay here:" and the link as it is
- `/activity`: `sendersMemo`, a memo on a payment from an address that isn't one of the wallet's profiles or contacts (`knownCounterparty`), as the sender's words, with `MEMO_FROM_UNKNOWN`, "From an address not in your contacts", or the sender's .dusk name
- `/names`: `nameDuskNames`, the .dusk names a profile's name holds, to look up before `profileNameCheck`: as written, and as they read in plain letters
- `/gas`: `BLOCK_TRANSACTIONS` and `BLOCK_GAS`, what a block takes

### Changed

- `/gas`: `defaultGasPrice` takes what waits in the mempool (`mempool`) and is the network's minimum while it fits in the next block, else its median up to the ceiling
- `/names`: `profileNameCheck` refuses a .dusk name the name service says is another account's (`owners`): "sofiadesign.dusk belongs to another account. Choose another name.", and asks nothing of one that's the profile's own
- `/names`: names look alike with digits for letters, a 1 for an i or an l, a 0 for an o and a 5 for an s, and a v for a y: "Dav1d" like "David", "Wendv" like "Wendy"
- `/amounts`: `readAmount` gives its question's two readings to choose from (`choices`), each as the field reads it back without the question, and the question alone (`question`)
- `/payment-links`: `linkAmount` reads a link's amount as typing reads it: `amount=2.125` asks "Is that 2.1250 or 2125?", as typed 2.125 does
- `/payment-links`: `makePaymentLink` writes an amount of three decimals with a fourth, as `2.1250`, which Send reads without the question
- `/export`: `rewardsByYear` counts each stake's deposit fee off what Sozu's stDUSK grew while held, as taken out by unstaking does, both to the nearest lux, and `REWARDS_COUNTED` says both: "…both count stDUSK at its average cost, deposit fees included."

## [0.14.0]

### Added

- `/names`: `contactNameCheck`, what a contact's name says at Save in both wallets' words: refused as a profile's, or asked about another contact's name it is, looks like, starts as or is the start of, with that contact's address
- `/names`: `NAME_SAVE_YES`, "Yes, save it": a name asked about at Save is saved only once it's answered
- `/payment-links`: `linkAmount`, a link's amount as Send reads it in the person's language, for a preview to say the same: "Is that 1 or 1000?" for `amount=1.000`, never 1 DUSK
- `/export`: `rewardWorth`, what a year's rewards were worth in both wallets' words: "under 0,01 €" below the smallest coin, and a loss with its minus sign, or "a loss under 0,01 €"
- `/prices`: `duskPrice`, what one DUSK is worth now in a person's currency, from CoinGecko as both wallets read values, on mainnet alone, with its time
- `/prices`: `inCurrency`, what an amount comes to at that price, in the words both wallets show beside the DUSK: "≈ 1,82 € · price at 12:03"
- `/gas`: `defaultGasPrice`, the gas price both wallets start from: the mempool's median up to a ceiling, 5 times the network's minimum unless its settings say, and `busy` above it, with `GAS_PRICE_BUSY` for Review

### Changed

- `/names`: `profileNameCheck` asks about any .dusk name in a profile's name, not only the wallet's: "sofiadesign.dusk is a .dusk name. Is it this profile's?"
- `/export`: `rewardsByYear` counts what Sozu's unstakes took out at average cost with deposit fees included, to the nearest lux, and `REWARDS_COUNTED` names the method: "…less that stDUSK's average cost, deposit fees included."

## [0.13.0]

### Added

- `/payment-links`: `LINK_BAD_AMOUNT` and `LINK_MEMO_LINE_BREAK`, what `readPaymentLink` says of a link whose amount can't be read or whose memo has a line break
- `/names`: `profileNameCheck`, what a profile's name says at Save in both wallets' words: refused, or asked about a contact's .dusk name it is, naming that contact, or a .dusk name of the wallet's it starts as
- `/export`: `REWARD_WORDS` and `REWARDS_COUNTED`, the words both wallets show for rewards by year: that what unstaking took out is part of what grew while held, at the stDUSK's average price, deposit fees not counted
- `/export`: `accountingCsv` takes `bridge` and reads each migration's side on its own chain and the person's approvals and revokes there itself, so both wallets make the same file, and says whose network fees there the file has and what it couldn't read (`evm`)
- `/bridge`: `bridgedTo`, the EVM addresses a profile bridged DUSK to, as its rows say: the person's own
- `/bridge`: `bridgeSenders`, who bridged DUSK out to each of some EVM addresses, as the archive's memo index lists the transfers naming them
- `/bridge`: `migrationApprovals` says the migration each approval and revoke goes with (`migration`)

### Changed

- `/amounts`: `readAmount` asks which is meant of a lone point or comma before three digits in every language: "1.000" on an English phone asks "Is that 1 or 1000?", as "1,000" does
- `/amounts`: `readAmount`'s question says the decimal amount exactly, as it reads back: "Is that 2.1250 or 2125?", never "about 2.13"
- `/amounts`: `amountForField` gives an amount a wallet writes with three decimals a fourth, a zero, so its field reads it back as it is: "1.2340"
- `/payment-links`: `readPaymentLink` refuses a link whose memo has a line break, the same in every wallet, and `makePaymentLink` makes none
- `/names`: names look alike by the letter pairs that look like one letter, as written: "VVendy" like "Wendy", "Davicl" like "David"
- `/export`: `rewardsByYear` keeps a year's figures as they were while the facts of a stake or an unstake just made are read, saying so (`reading`), rather than none
- `/export`: `accountingCsv` books a transfer out to another chain as what reached the other side, with its bridge fee in the fee column beside the network's
- `/export`: `accountingCsv` takes the EVM addresses a profile bridged to as the person's, beside those the app gives, so a migration from one of them has its gas in the file

### Fixed

- `/payment-links`: `readPaymentLink` refuses an amount that isn't a plain number once decoded, as one with a `%23` or a hidden character in it
- `/payment-links`: a link whose field names aren't printable ASCII, as with a hidden character, a space, a small capital or a Cyrillic letter, or look like a field's, as `amountIux`, is refused rather than read without them
- `/export`: `accountingCsv` books each approval and revoke on a migration's chain in one profile's file, that of the migration it went with, rather than in every profile's that lacks that migration
- `/export`: one of an address that never migrated is in one profile's file too: the one that bridged to it first, else the first profile

## [0.12.0]

### Added

- `/payment-links`: `LINK_BAD_ADDRESS`, what `readPaymentLink` says of a link whose recipient Send can't pay: "This link's address isn't valid. Ask for a new one."
- `/names`: `profileNameClash` and `nameClash` take each profile's verified .dusk name (`duskName`), look-alikes too, and say the name taken (`name`)
- `/names`: `nameStarts`, the profile or contact whose name starts with a name word for word, or is its start, as "Lucas" and "Lucas (petit-fils)", to ask about

### Changed

- `/payment-links`: `readPaymentLink` refuses a link whose recipient isn't an account, a shielded address, a .dusk name or an EVM address, as two addresses in one, or one with a line break or a hidden character in it
- `/payment-links`: a link's fields are read by their names in any case, so `To=` is `to=`

### Fixed

- `/payment-links`: a link that says a field twice in two cases, as `To=` beside `to=` or `Amount=` beside `amount=`, is refused
- `/payment-links`: a `dusk:shielded-` link to a public account, or a `dusk:public-` link to a shielded address, is refused, saying which it asks for
- `/payment-links`: a `dusk:` link with a `#` in it is refused, rather than reading what follows into a field
- `/export`: `rewardsByYear` shows no rounding remainder as a reward: Sozu's at stDUSK's own rates, the pool's rounding aside, and each year in whole lux
- `/sozu`: `nativeRewards` is the same for every app that reads it in the same day of blocks: its 30 days end on a whole day of blocks, its six blocks are at fixed heights, the most and the least of them are left out, and what's staked counts every stake, eligible yet or not

## [0.11.0]

### Added

- `/export`: `rewardsByYear` gives what Sozu's stDUSK grew while held each year (`sozuGrown`), beside what unstaking took out, with `status` and `archive` for stDUSK's rate now and at each new year
- `/sozu`: `sozuPointAt`, what one stDUSK was worth at a moment, read from the chain

### Changed

- `/amounts`: `readAmount` asks which of two amounts is meant in numbers no reader takes for the other: "Is that 1 or 1000?", never "1.000" for one

## [0.10.0]

### Added

- `/text`: `numbersNote`, what a text's numbers ask a person to check, in the words both wallets show: "A number here uses digits that look like other digits. Check it digit by digit."
- `/names`: `profileNameClash`, the name a profile's new name takes of the other profiles and the contacts, look-alikes too, to refuse
- `/export`: `rewardsByYear`, staking's rewards by calendar year as they reached the account, native ones claimed and what Sozu's unstakes took out, in DUSK and at each one's price
- `/sozu`: `nativeRewards`, what native staking paid over the last 30 days, measured from the stake contract's rewards on chain, and the yearly rate that comes to; `sozuRateLine` says it with its period (`native`)
- `/bridge`: `migrationApprovals`, the approvals and revokes an owner sent for a migration's contract, each with its gas and whether a migration spent it
- `/export`: `accountingCsv` takes `approvals` and books each approval or revoke no migration's lines have, as an approval never used and a revoke, at its own time
- `/requests`: a match of a request of no amount says so (`anyAmount`), for its badge to say what came in rather than "Paid"
- `/payment-links`: `parsePaymentLink` reads a plain `dusk:<address>` link, an account or a shielded address as written, with its query and network

### Changed

- `/amounts`: `defaultCurrency` is the currency the browser's region pays in where CoinGecko gives DUSK's price in it, as SGD in Singapore, else USD; `PRICE_CURRENCIES` lists those it gives
- `/export`: `accountingCsv` writes every value in fiat to 8 decimals, a cent's worth or a fraction of one
- `/export`: `accountingCsv` writes the person's contact name for a counterparty, where they asked for theirs, before its verified .dusk name
- `/amounts`: `readAmount` says a space the language doesn't group with is what's wrong: "Leave out the space: 1234,5."

### Fixed

- `/text`: `displayText` shows a variation selector that isn't on an emoji or a keycap as its code, so `/names`' `nameHides` refuses "Alice" with U+FE0F after it
- `/payment-links`: a `dusk:` link that also names a recipient in its query (`to=`) is refused as saying the recipient twice
- `/payment-links`: a network whose number has a zero before it (`dusk:02`) is one that can't be read, not the one it looks like

## [0.9.1]

### Fixed

- `/amounts`: `amountsMeant` reads an amount typed with its leading zeros, so `0.0` finds 0.05

## [0.9.0]

### Added

- `/names`: `nameHides` and `NAME_HIDES`, a name holding what can't be seen, as a right-to-left override, to refuse
- `/text`: `displayText` flags a number whose digits look like other Latin digits than they are (`lookalike_digits`), as Bengali's ৪ that looks like an 8
- `/text`: `searchKey`, text as a search compares it, without accents, case or what can't be seen, so "ilustracion" finds "Ilustración"
- `/amounts`: `amountsMeant`, the amounts of DUSK a search can mean, with either decimal mark
- `/requests`: a request's kept payment holds what it paid (`paid.lux`), which `matchRequests` gives for a request kept paid, as the chain's where its payment is read
- `/sozu`: `stDuskWorth`, what one stDUSK was worth when a stake or an unstake went through, as the export says it
- `/requests`: `refundOf`, a payment that paid a request again, sent back to its sender with the request's memo
- `/export`: `accountingCsv` takes `evmAddresses`, the EVM addresses the app knows as the person's own, and then writes a migration's gas only where one of them sent it

### Changed

- `/names`: `sameName`, `nameClash` and `lookAlikes` compare names without what can't be seen in them
- `/payment-links`: `readPaymentLink` says why it refuses a link: a field said twice, a user part before the host, two networks, a network that can't be read, or no recipient

### Fixed

- `/payment-links`: a `dusk:` link's `network=` names its network, as an https link's does, so one for another network is refused

## [0.8.2]

### Fixed

- `/export`: `accountingCsv` puts a migration's fees on its own chain in the period of their own time, not their payout's

## [0.8.1]

### Fixed

- `/bridge`: `migrationFacts` reads an RPC's refusal of old logs, as Ethereum's gives a day on, as `"unread"` with the migration's gas, not an error

## [0.8.0]

### Added

- `/amounts`: `defaultCurrency`, euros where the browser's region pays in them, US dollars elsewhere
- `/bridge`: `migrationFacts` and `migrationsOf`, a migration's gas on its own chain with the approval it spent, which `transferLedger` takes (`evm`)
- `/export`: a migration's gas and its approval's, on lines of their own (`evm`)
- `/names`: `looksAlike`, `sameName`, `nameSkeleton`, `nameClash` and `lookAlikes`, by Unicode's confusables
- `/payment-links`: `readPaymentLink`, a link as Send reads it on the wallet's network, and the network it's for
- `/requests`: `matchRequests` and `sentAlready`; a request of no amount paid with its memo is paid
- `/sozu`: `sozuGrowth`, how stDUSK grew over the last 30 days, which `sozuRate`, `sozuYear` and `sozuRateLine` take
- `/text`: `displayText` flags digits that read right to left (`rtl_digits`) or mix systems (`mixed_digits`)

### Changed

- `/payment-links`: `parsePaymentLink` refuses a link that says a field twice or has a user part before its host

## [0.7.2]

### Added

- `/text`: `displayText`'s `isolate`, right-to-left words and numerals set apart and their lines kept left to right, so a text reads in the order of its bytes

### Fixed

- `/sozu`: `sozuFacts` reads the stDUSK an unstake burned where it reached a provisioner, to the lux where it took all, so `/export` writes it as the trade back; facts cached by 0.7.1 are read again

## [0.7.1]

### Fixed

- `/export`: a token's transfer has its amount, currency and recipient in the file's own columns, from the wallet's record of it, and an allowance says what it allows and to whom
- `/activity`: `settleSends` keeps a token's record by default, for what the chain's row doesn't say

## [0.7.0]

### Added

- `/text`: `displayText`, text a person must trust with what hides in it made visible
- `/payment-links`: `parsePaymentLink` and `makePaymentLink`, `dusk:` and https payment links, made only for what Send takes
- `/export`: `accountingCsv`, an account's activity as Koinly's universal CSV, for a quarter or any dates
- `/sozu`: `sozuPosition`, `sozuYear`, `sozuRateLine` and `sozuFacts`, a stake with Sozu in figures
- `/bridge`: `transferLedger`, a transfer's exact amounts, the same in every app
- `/bridge`: `bridgeStatus`, whether a route is paying out, its last payout and what it can pay
- `/amounts`: `formatAmount`, an amount of any decimals by DUSK's rule
- `/amounts`: `readAmount`, what was typed or what's wrong with it in plain words, and `amountExample`, a hint's example in the language's separators

### Changed

- `/amounts`: `normalizeAmount` reads a language's own digit groups: `1 000,5` in French, `1'000` in Swiss German, `12,34,567` in Hindi

## [0.6.0]

### Added

- `/amounts`: `formatDusk` and `formatDuskPlain`, moved from `@dusk-network/networks/format`, and reading amounts in the browser's language

## [0.5.2]

### Changed

- `@dusk-network/networks` 0.3.2, with devnet's explorer on its own domain

## [0.5.1]

### Changed

- `@dusk-network/networks` 0.3.1, with mainnet's and testnet's explorers on their own domains

## [0.5.0]

### Added

- `/bridge-explorer`: `depositArrivalsFromExplorer`, deposits followed on DuskEVM's explorer without the RPC path and `/history`, which `/bridge` exports too
- `/bridge`: a network an app builds from its own settings, for a chain there's no network file for, its fields checked as a file's are
- `/bridge`: `depositArrivals` takes a `cache`, where the call of each deposit a sender's history lists is kept once its block is final and its arguments are read, and isn't asked for again

### Fixed

- `/bridge`: on the RPC, a deposit with its sender is followed as without the archive while the archive can't be read, and is an `error` only when the RPC can't be read either
- `/duskevm-withdrawals`: a game type's hub is kept in `cache` only once the factory names one, so a proof goes against a resolved game once it does
- `/duskevm-withdrawals`: where the RPC has no finalized block, `syncWithdrawals` reads the blocks it read within 1,800 under the head it takes as final again on a later run, rather than once

## [0.4.1]

### Changed

- `/duskevm-withdrawals`: a withdrawal's receipt is kept in `cache` once its DuskEVM block is final, and read once

### Fixed

- `/bridge`: a memo of bytes that aren't text (`memoBinary`) gives no payout address, and names no migration

## [0.4.0]

### Added

- `/history`: `memoBinary` on an entry whose memo is bytes given as 0x hex, rather than typed 0x text
- `/history`: a `check` for the store's `patch` and `clear` to make in the same transaction, so a run after a reset leaves another run's history of the new chain alone
- `/shielded`: an optional `update` on the store, which keeps the decoys in one transaction, so two reads at once ask among the same ones
- `/bridge`: `serviceArrivals` takes `blockTimes` as a cache for each chain, by its chain ID

### Changed

- `/history`: a details request that fails in `sync()` ends the run's details and resolves it with `detailsError`, rather than rejecting the run
- `/bridge`: an RPC search's windows grow up to 100,000 blocks while the RPC answers them whole, and a call reads a chain's head and pace once for all its searches

### Fixed

- `/shielded`: a conversion is a shield or an unshield as its event says, also for a profile that only got its change
- `/shielded`: two notes a block made for one shielded address go to a transaction each, rather than both to the first
- `/activity`: a gas refund from another account's call to DuskEVM's bridge is a received transfer, rather than a bridge withdrawal
- `/bridge`: an RPC search starts 10 minutes before the transfer as the chain's pace says, at a block whose time is checked to be before it, rather than a fifth further back than the pace says
- `/bridge`: an RPC search keeps the width of its windows in its `scan`, so one window a call moves on past an RPC that takes fewer blocks than it asked
- `/bridge`: `serviceArrivals` uses one `blockTimes` cache only for a network whose service routes are all on one chain
- `/bridge`: a deposit without its sender's history reads no further once its windows are over and read
- `/duskevm-withdrawals`: `syncWithdrawals` reads the final blocks again, the newest 50,000 on each run and all of them a pass at a time once covered, rather than once
- `/duskevm-withdrawals`: `syncWithdrawals` counts both its head's requests against `maxRequests` where the RPC has no finalized block

## [0.3.2]

### Fixed

- `/bridge`: an RPC search reads each block more than once while its transfers wait, from the first transfer's block on, rather than once
- `/bridge`: on an RPC, an earlier one of equal transfers takes a credit a later one could have had once the blocks before it are read again, rather than at once

## [0.3.1]

### Added

- `/history`: `historyRange` reads on from a `page`

### Fixed

- `/bridge`: each transfer reads only its own hours of its account's history, read on from its `scan` while a call can't read it all: it waits then, rather than staying unsure
- `/bridge`: a transfer the archive doesn't list in its account's history yet waits, rather than taking an earlier one's credit
- `/bridge`: a deposit whose call's arguments the archive doesn't give counts as one that could be equal, rather than none

## [0.3.0]

### Added

- `/duskevm-withdrawals`: a DuskEVM withdrawal's start, finding it again, its status and claim date, and its proof's and claim's calls, checked before they're handed over to sign

### Fixed

- `/bridge`: a migration is paid by its own route's payout account also where one account pays out both routes (a payout of one not listed then has a null `route`), and a payout read from an entry leaves out a gas refund paid with it, which `/history` entries now tell apart as `refund`

## [0.2.0]

### Added

- `/bridge`: `depositArrivals`, `migrationPayouts` and `serviceArrivals`, where a deposit to DuskEVM, a migration and a transfer out to BNB Smart Chain arrived, each credit paying one transfer, in order

## [0.1.0]

### Added

- `/history`: `createHistory`, a public account's history synced from the archive by block height into the app's own store, newest first, carried on run by run, and `StaleHistoryError` for a run another one overtook
- `/history`: `createArchive`, the archive's GraphQL by the app's fetch or caller, with exact amounts, retries, and an hour's rest for a node without the archive
- `/history`: `historyArchiveUrl`, the node in place of an archive on another chain
- `/history`: `parseHistoryEntry` and `historyEntry`, what an entry did for the account, with its bridge route and Sozu call
- `/history`: `fetchTxDetails` and `fetchTxNonce`, a transaction's time, outcome, fee and call, a DuskEVM bridge call read from its arguments
- `/history`: `callFacts`, the app's own hook for the calls it reads
- `/history`: `historyRange`, an account's entries between two heights, a page at a time
- `/history`: `addCoverage`, `topGap` and `shownDownTo`, the heights a history covers
- `/shielded`: `shieldedHistory`, a profile's shielded history from the notes its sync keeps, each block asked for among decoys kept before asking
- `/activity`: `activityRows`, an account's rows from its public and shielded history and the wallet's own sends, as facts, and `settleSends`, for the sends the chain's rows now say all of
- Published to npm as `@dusk-network/app-core` and to JSR as `@dusk/app-core`
