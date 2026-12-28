import {
  accountToHex,
  createDuskWallet,
  formatLuxToDusk,
  hexToBytes,
  isDuskError,
  parseDuskToLux,
} from "@dusk-network/connect";
import { defineDuskConnectButton, type DuskConnectButtonElement } from "@dusk-network/connect/ui";
import { createDuskNode } from "@dusk-network/dusk-node";

const TESTNET = "dusk:2";
const RECIPIENT = "PASTE_YOUR_PUBLIC_ACCOUNT";
const POLL_INTERVAL_MS = 2000;
const MAX_POLL_ATTEMPTS = 45;

const wallet = createDuskWallet();
const node = createDuskNode({ url: "https://testnet.nodes.dusk.network" });

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const balance = find("#balance");
const form = find<HTMLFormElement>("#tip-form");
const amount = find<HTMLInputElement>("#amount");
const message = find<HTMLInputElement>("#message");
const sendButton = find<HTMLButtonElement>("#send");
const status = find("#status");
const explorer = find<HTMLAnchorElement>("#explorer");

defineDuskConnectButton();
find<DuskConnectButtonElement>("dusk-connect-button").wallet = wallet;

let sending = false;
let account = "";

wallet.subscribe(({ session }) => {
  const next = session.status === "connected" ? session.profile.account : "";
  sendButton.disabled = sending || !next;
  if (next !== account) {
    account = next;
    void showBalance();
  }
});

async function showBalance() {
  const shown = account;
  balance.textContent = "";
  if (!shown) return;
  try {
    const { balance: lux } = await node.account(shown);
    if (shown === account) balance.textContent = `Testnet balance: ${formatLuxToDusk(lux)} DUSK`;
  } catch {
    if (shown === account) balance.textContent = "Couldn't read your testnet balance.";
  }
}

async function sendTip() {
  const lux = parseDuskToLux(amount.value);
  try {
    accountToHex(RECIPIENT);
  } catch {
    throw new Error("Set RECIPIENT in src/main.ts to Profile 2's public account.");
  }
  await wallet.ensureChain({ chainId: TESTNET });
  const { hash } = await wallet.sendTransaction({
    kind: "transfer",
    privacy: "public",
    to: RECIPIENT,
    amount: lux,
    memo: message.value,
    expected: { chainId: TESTNET },
  });
  return hash;
}

async function followTip(hash: string) {
  status.textContent = "Sent. Waiting for a block…";
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const tx = await node.transaction(hash);
    if (!tx) {
      status.textContent = "Sent. Waiting for a block…";
      continue;
    }
    if (!tx.isFinal) {
      status.textContent = tx.error
        ? `Execution error in block ${tx.blockHeight}. Waiting for finality…`
        : `In block ${tx.blockHeight}, not final yet…`;
      continue;
    }
    if (tx.error) {
      status.textContent = `The payment failed in block ${tx.blockHeight}: ${tx.error}`;
      return;
    }
    const text = tx.memo ? new TextDecoder().decode(hexToBytes(tx.memo)) : "";
    status.textContent = `Final in block ${tx.blockHeight}.${text ? ` Message: "${text}"` : ""}`;
    return;
  }
  status.textContent = "Your tip was sent, but confirmation timed out. Check finality on the explorer.";
}

function explain(error: unknown) {
  if (isDuskError(error, "user_rejected")) return "You rejected the request. Nothing was sent.";
  if (isDuskError(error, "outcome_unknown")) return "The payment may have gone through. Check your wallet before you try again.";
  return error instanceof Error ? error.message : "Something went wrong.";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  sending = true;
  sendButton.disabled = true;
  explorer.hidden = true;
  status.textContent = "Check your wallet…";

  let hash = "";
  try {
    hash = await sendTip();
    explorer.href = `https://explorer.testnet.dusk.network/transactions/transaction/?id=${hash}`;
    explorer.hidden = false;
    await followTip(hash);
    await showBalance();
  } catch (error) {
    status.textContent = hash
      ? "Your tip was sent, but this page lost track of it. Follow it on the explorer."
      : explain(error);
  } finally {
    sending = false;
    sendButton.disabled = wallet.state.session.status !== "connected";
  }
});
