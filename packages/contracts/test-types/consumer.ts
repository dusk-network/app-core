import { type ContractId, type MoonlightKey } from "@dusk-network/primitives";
import {
  createDriverLoader, decodeHubContractId, decodeProveWithdrawalTransaction, decodeSozuAccount, encodeSozuAccount,
  decodeLatestGames, decodeStakeKeys, encodeProveWithdrawalTransactionWithDriver, type LatestGame,
} from "@dusk-network/contracts";

declare const bytes: Uint8Array;
declare const account: MoonlightKey;
const key: MoonlightKey = decodeSozuAccount(encodeSozuAccount(account));
const id: ContractId | null = decodeHubContractId(bytes);
const games: LatestGame[] = decodeLatestGames(bytes, 32);
const stake: MoonlightKey | undefined = decodeStakeKeys(bytes)?.account;
const load = createDriverLoader();
const proof: Uint8Array = encodeProveWithdrawalTransactionWithDriver(await load("/portal", "ab".repeat(32)), decodeProveWithdrawalTransaction(bytes));
