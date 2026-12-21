// Types only: `npm run typecheck` checks what an app may and may not write. It isn't run.
import {
  DUSK_ASSET, SHIELD_GAS, SHIELDED_TRANSFER_GAS, STAKE_GAS,
  Fault, addAmounts, amountOf, formatChainId, isAddress, isContractId, parseChainId, parseContractId, parseEvmAddress, parseMoonlightKey, parsePrincipal, parseTxHash, rescaleAmount, toWireHex,
  type Amount, type Asset, type Chain, type ContractId, type EvmAddress, type MoonlightKey, type OperationGas, type PhoenixAddress, type Principal, type SchnorrKey, type Submission, type TxHash,
} from "@dusk-network/primitives";

const shielded: Readonly<{ limit: bigint; minimum: bigint }> = SHIELDED_TRANSFER_GAS;
const operations: OperationGas[] = [SHIELD_GAS, STAKE_GAS.stake, STAKE_GAS.unstake, STAKE_GAS.withdrawReward];
// @ts-expect-error Phoenix transfers have no typical spend estimate
SHIELDED_TRANSFER_GAS.typical;
// @ts-expect-error native staking defaults are read-only
STAKE_GAS.withdrawReward.limit = 1n;

// An identifier is text, and only a check makes one.
const account: MoonlightKey | null = parseMoonlightKey("x");
const text: string | undefined = account ?? undefined;
// @ts-expect-error text isn't an account until it's checked
const unchecked: MoonlightKey = "x";
// @ts-expect-error nor is another kind of identifier
const crossed: MoonlightKey | null = parseContractId("x");
// @ts-expect-error a transaction's hash isn't a contract's ID, though both are 64 hex digits
const hash: ContractId | null = parseTxHash("x");
// @ts-expect-error a check can fail
const unread: EvmAddress = parseEvmAddress("0x");
const evm: `0x${string}` | null = parseEvmAddress("0x");
declare const typed: string;
if (isAddress(typed)) { const address: PhoenixAddress = typed; void address; }
if (isContractId(typed)) { const wire: `0x${string}` = toWireHex(typed); void wire; }
// @ts-expect-error the wire form is made of a checked ID
toWireHex(typed);

// A principal's value has the type its kind says.
const principal: Principal | null = parsePrincipal(typed);
if (principal?.kind === "schnorr") { const key: SchnorrKey = principal.value; void key; }
// @ts-expect-error any kind's value isn't a contract's
const id: ContractId | undefined = principal?.value;

// A chain's ID is a number on Dusk and a bigint on an EVM chain.
const chain: Chain | null = parseChainId("dusk:2");
if (chain?.family === "evm") { const n: bigint = chain.id; void n; }
formatChainId({ family: "dusk", id: 2 });
// @ts-expect-error an EVM chain's ID can be past what a number holds
formatChainId({ family: "evm", id: 1 });

// Amounts of two assets don't add up.
const wdusk = { decimals: 18, id: "wdusk", symbol: "DUSK" } as const satisfies Asset;
const lux: Amount<typeof DUSK_ASSET> = amountOf(DUSK_ASSET, 1n);
const wei: Amount<typeof wdusk> = rescaleAmount(lux, wdusk);
addAmounts(lux, lux);
// @ts-expect-error lux and wei
addAmounts(lux, wei);
// @ts-expect-error an amount is whole units
amountOf(DUSK_ASSET, 1.5);
// @ts-expect-error an amount doesn't change
lux.atoms = 2n;

const fault = new Fault("x", { code: "timeout", phase: "submit", submission: "unknown" });
const submission: Submission = fault.submission;
// @ts-expect-error every fault says how far the work had come
new Fault("x", { code: "timeout" });
// @ts-expect-error whether it was sent is one of three, never a boolean
new Fault("x", { code: "timeout", phase: "submit", submission: false });

declare const anyHash: TxHash;
void [text, unchecked, crossed, hash, unread, evm, id, submission, anyHash];
