import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { compileDeployment, labelFor, networks, routeForAccount, routes } from "@dusk-network/networks";
import { checksumAddress, evmAddressOf, isFault, parseContractId } from "@dusk-network/primitives";

import { validate } from "../scripts/lib/schema.mjs";

const read = (/** @type {string} */ path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const { mainnet, testnet } = networks;
/** A key the networks' files hold, for another network. */
const ACCOUNT = mainnet.routes.services[0].account;
const CONTRACT = "ab".repeat(32);
const TOKEN = "0x8617E340B3D01FA5F11F306F4090FD50E238070D";

/** What the bridge runs on testnet, from its deployments.json (18 Nov 2026). */
const BRIDGE = {
  apps: { explorer: "https://explorer.testnet.dusk.network", bridge: "https://bridge.testnet.dusk.network" },
  chains: {
    bsc: { explorerUrl: "https://anvil.testnet.dusk.network", rpcUrl: "https://anvil.testnet.dusk.network" },
    ethereum: { explorerUrl: "https://sepolia.etherscan.io", rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com" },
  },
  duskEvm: {
    contracts: {
      anchor_state_registry: "9d048f50a10b36e39e56a22db29cd4ec95a107552a816edf5db68bc5240884dc",
      dispute_game_factory: "256806b0ab7d22680f7de8b1a390d4e8c9f72517d9301f6cfab02cf08b17e9f4",
      l1_standard_bridge: "0a2193840f78140adf677c8971d00e0ed88d6db383a0f31a9f8d3e0789e04f17",
      optimism_portal: "381b7c2fd04be777823a9ee8766bc59160ddf96ec66305c6a4f055ca81dfd044",
    },
    explorerUrl: "https://explorer.testnet.evm.dusk.network",
    l1AdapterUrl: "https://rpc.testnet.evm.dusk.network/l1",
    rpcUrl: "https://rpc.testnet.evm.dusk.network",
  },
  urls: { node: "https://testnet.nodes.dusk.network" },
};

/** @param {any} value @returns {boolean} */
const frozen = (value) => !value || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(frozen));

/** The network's own part of a deployment. @param {any} deployment */
const networkOf = ({ hyperlane: _, ...network }) => network;

/** What's wrong with the overrides, one line each. @param {any} ref @param {any} [overrides] */
function problems(ref, overrides) {
  /** @type {string[]} */
  let found = [];

  assert.throws(
    () => compileDeployment(ref, overrides),
    (error) => {
      assert.ok(isFault(error, "invalid_input"));
      assert.equal(error.phase, "input");
      assert.equal(error.submission, "not_sent");
      found = error.message.split("; ");

      return true;
    }
  );

  return found;
}

describe("compileDeployment", () => {
  it("without overrides is the network's file, frozen all the way down, by name or chain ID", () => {
    for (const network of Object.values(networks)) {
      for (const ref of [network.name, network.chainId, BigInt(network.chainId), String(network.chainId), `dusk:${network.chainId}`]) {
        const deployment = compileDeployment(ref);

        assert.deepEqual(networkOf(deployment), network, String(ref));
        assert.ok(frozen(deployment));
        assert.deepEqual(routes(deployment), routes(network));
      }
    }

    assert.equal(compileDeployment("mainnet").hyperlane, null);
    assert.equal(compileDeployment("devnet").hyperlane, null);
  });

  it("names the networks only as they're written: no other chain, and no leading zero", () => {
    for (const ref of ["dusk:02", "02", "Testnet", " testnet", "local", "toString", "", 0, 4, -1, 2.5, null, undefined, testnet, compileDeployment(2)]) {
      assert.match(problems(ref)[0], /^Not one of the networks: /, String(ref));
    }
  });

  it("has the bridge's contracts wherever the app reads them", () => {
    const deployment = compileDeployment("testnet", BRIDGE);
    const contracts = /** @type {NonNullable<typeof deployment.duskEvm>} */ (deployment.duskEvm).contracts;

    for (const [name, contractId] of Object.entries(BRIDGE.duskEvm.contracts)) {
      assert.deepEqual(contracts[name], { contractId, evmAddress: evmAddressOf(contractId) }, name);
      // The new contract has the old one's name, and the old one keeps it.
      assert.equal(labelFor(deployment, contractId), labelFor(testnet, /** @type {any} */ (testnet.duskEvm).contracts[name].contractId));
      assert.equal(labelFor(deployment, /** @type {any} */ (testnet.duskEvm).contracts[name].contractId), labelFor(deployment, contractId));
      assert.equal(labelFor(testnet, contractId), null);
    }

    assert.equal(labelFor(deployment, BRIDGE.duskEvm.contracts.optimism_portal), "DuskEVM bridge portal");
    assert.deepEqual(contracts.mips, testnet.duskEvm?.contracts.mips);
    assert.equal(Object.keys(contracts).length, 22);
    assert.deepEqual(validate(read("schema.json"), networkOf(deployment)), []);
    assert.ok(frozen(deployment));
  });

  it("gives a contract of its own the address duskevm-genesis would: the file's ID gives the file's address", () => {
    const { contracts } = /** @type {NonNullable<typeof testnet.duskEvm>} */ (testnet.duskEvm);
    const ids = Object.fromEntries(Object.keys(BRIDGE.duskEvm.contracts).map((name) => [name, `0x${contracts[name].contractId.toUpperCase()}`]));

    assert.deepEqual(networkOf(compileDeployment(2, { duskEvm: { contracts: ids } })), testnet);
  });

  it("has one DuskEVM endpoint: the RPC in `duskEvm` is the one its routes reach", () => {
    const deployment = compileDeployment(2, { duskEvm: { explorerUrl: "https://explorer.example/", rpcUrl: "http://localhost:9545" } });

    assert.equal(deployment.duskEvm?.rpcUrl, "http://localhost:9545");

    for (const route of routes(deployment).filter(({ kind }) => kind.startsWith("duskevm-"))) {
      assert.equal(route.chain.rpcUrl, "http://localhost:9545", route.id);
      assert.equal(route.chain.explorerUrl, "https://explorer.example", route.id);
      assert.equal(route.chain.chainId, 745);
    }
    // Each URL is its own override.
    assert.equal(deployment.duskEvm?.l1AdapterUrl, testnet.duskEvm?.l1AdapterUrl);
    assert.equal(deployment.duskEvm?.blockscoutApiUrl, testnet.duskEvm?.blockscoutApiUrl);
  });

  it("changes the network's services, the routes' chains and the routes themselves", () => {
    const deployment = compileDeployment("testnet", {
      apps: { bridge: null, wallet: "https://wallet.example/" },
      chains: { bsc: { rpcUrl: "https://rpc.example", token: TOKEN.toLowerCase() } },
      contracts: { multicall: `0x${CONTRACT.toUpperCase()}` },
      routes: {
        "bsc-to-dusk": { contract: TOKEN.toLowerCase(), payoutAccount: ` ${ACCOUNT}`.trim(), running: false, typicalSeconds: null },
        "dusk-evm-to-dusk": { typicalSeconds: 604_800 },
        "dusk-to-bsc": { account: ACCOUNT, feeLux: 2n ** 64n - 1n, payoutAddress: null, typicalSeconds: 90 },
      },
      urls: { archive: "https://archive.example", node: "http://127.0.0.1:8080/", prover: "https://prover.example" },
    });
    const [incoming, outgoing, , withdrawal] = routes(deployment);

    assert.deepEqual(deployment.urls, { archive: "https://archive.example", node: "http://127.0.0.1:8080", prover: "https://prover.example" });
    assert.deepEqual(deployment.apps, { bridge: null, explorer: testnet.apps.explorer, wallet: "https://wallet.example" });
    assert.equal(deployment.contracts.multicall, CONTRACT);
    assert.equal(deployment.contracts.transfer, testnet.contracts.transfer);
    assert.equal(labelFor(deployment, CONTRACT), "Multicall for Dusk");
    assert.ok(incoming.kind === "migration" && outgoing.kind === "service");
    assert.deepEqual([incoming.contract, incoming.payoutAccount, incoming.running, incoming.typicalSeconds], [TOKEN, ACCOUNT, false, null]);
    assert.deepEqual([incoming.chain.rpcUrl, incoming.chain.token, incoming.chain.chainId], ["https://rpc.example", TOKEN, 745745]);
    assert.deepEqual([outgoing.account, outgoing.feeLux, outgoing.payoutAddress, outgoing.typicalSeconds, outgoing.running], [ACCOUNT, 2n ** 64n - 1n, null, 90, true]);
    assert.equal(withdrawal.typicalSeconds, 604_800);
    // Its transfers are found by its own accounts, and the file's are named still.
    assert.equal(routeForAccount(deployment, ACCOUNT, "out"), outgoing);
    assert.equal(routeForAccount(deployment, testnet.routes.services[0].account, "out"), null);
    assert.equal(labelFor(deployment, ACCOUNT), "BSC test chain bridge");
    assert.equal(labelFor(deployment, testnet.routes.services[0].account), "BSC test chain bridge");
    assert.deepEqual(validate(read("schema.json"), networkOf(deployment)), []);
  });

  it("leaves the file's network, and the overrides, as they were", () => {
    const before = structuredClone(networks);
    const overrides = structuredClone(BRIDGE);

    compileDeployment("testnet", overrides);
    assert.deepEqual(networks, before);
    assert.deepEqual(overrides, BRIDGE);
    assert.equal(Object.isFrozen(overrides.duskEvm.contracts), false);
    assert.equal(networks.testnet, testnet);
  });

  it("takes an override left undefined as left out, as one read from an unset variable is", () => {
    assert.deepEqual(
      compileDeployment(2, { chains: undefined, contracts: { multicall: undefined }, duskEvm: { contracts: { optimism_portal: undefined }, rpcUrl: undefined }, routes: { "dusk-to-bsc": { feeLux: undefined } } }),
      compileDeployment(2)
    );
  });

  it("leaves the anchor state registry out when it's null, and no other contract", () => {
    const deployment = compileDeployment(2, { duskEvm: { contracts: { anchor_state_registry: null } } });

    assert.equal(Object.hasOwn(/** @type {any} */ (deployment.duskEvm).contracts, "anchor_state_registry"), false);
    assert.deepEqual(validate(read("schema.json"), networkOf(deployment)), []);
    assert.deepEqual(problems(2, { duskEvm: { contracts: { optimism_portal: null } } }), ["duskEvm.contracts.optimism_portal isn't a contract ID"]);
  });

  it("names every override it can't use at once", () => {
    assert.deepEqual(
      problems("testnet", {
        chains: { bsc: { chainId: 56, token: "0x8617E340B3D01FA5F11F306F4090FD50E238070d" }, solana: { rpcUrl: "https://x.example" } },
        contracts: { transfer: CONTRACT },
        duskEvm: { chainId: 1, contracts: { mips: CONTRACT, optimism_portal: "ab" }, rpcURL: "https://x.example" },
        name: "mainnet",
        routes: { "dusk-to-bsc": { contract: TOKEN, feeLux: -1 }, "ethereum-to-dusk": { running: true } },
        urls: { node: "http://nodes.dusk.network" },
      }).sort(),
      [
        "chains.bsc.chainId isn't one of testnet's",
        "chains.bsc.token isn't an EVM address",
        "chains.solana isn't one of testnet's",
        "contracts.transfer isn't one of testnet's",
        "duskEvm.chainId isn't one of testnet's",
        "duskEvm.contracts.mips isn't one of testnet's",
        "duskEvm.contracts.optimism_portal isn't a contract ID",
        "duskEvm.rpcURL isn't one of testnet's",
        "name isn't one of testnet's",
        "routes.dusk-to-bsc.contract isn't one of testnet's",
        "routes.dusk-to-bsc.feeLux isn't a whole number of lux",
        "routes.ethereum-to-dusk isn't one of testnet's",
        "urls.node isn't an https URL",
      ].sort()
    );
  });

  it("refuses each value that isn't valid where it's given", () => {
    const blocked = testnet.display.blocklist[0].account;
    // One byte off a key: base58 of the right length, off the curve or its subgroup.
    const off = `${ACCOUNT.slice(0, -1)}${ACCOUNT.endsWith("x") ? "y" : "x"}`;

    for (const [overrides, problem] of /** @type {[any, string][]} */ ([
      ...["", "nodes.dusk.network", "https://user:secret@nodes.dusk.network", "https://nodes.dusk.network/?key=1", "ws://nodes.dusk.network", 1, null].map((node) => [{ urls: { node } }, "urls.node isn't an https URL"]),
      [{ apps: { wallet: "javascript:alert(1)" } }, "apps.wallet isn't an https URL"],
      ...["", CONTRACT.slice(1), `${CONTRACT}00`, "zz".repeat(32), 1].map((multicall) => [{ contracts: { multicall } }, "contracts.multicall isn't a contract ID"]),
      ...[off, blocked, "", null, CONTRACT].map((account) => [{ routes: { "dusk-to-bsc": { account } } }, "routes.dusk-to-bsc.account isn't a Dusk account the apps send to"]),
      ...[off, blocked, ""].map((payoutAccount) => [{ routes: { "bsc-to-dusk": { payoutAccount } } }, "routes.bsc-to-dusk.payoutAccount isn't a Dusk account the apps send to"]),
      ...["1.5", "1e9", "", null, 1.5, 2 ** 53, 2n ** 64n, -1n].map((feeLux) => [{ routes: { "dusk-to-bsc": { feeLux } } }, "routes.dusk-to-bsc.feeLux isn't a whole number of lux"]),
      ...[0, -1, 1.5, "60", Number.NaN].map((typicalSeconds) => [{ routes: { "bsc-to-dusk": { typicalSeconds } } }, "routes.bsc-to-dusk.typicalSeconds isn't a number of seconds"]),
      ...["false", 0, null].map((running) => [{ routes: { "bsc-to-dusk": { running } } }, "routes.bsc-to-dusk.running isn't true or false"]),
      [{ routes: { "bsc-to-dusk": { contract: null } } }, "routes.bsc-to-dusk.contract isn't an EVM address"],
      [{ routes: { "dusk-to-dusk-evm": { feeLux: 1n } } }, "routes.dusk-to-dusk-evm.feeLux isn't one of testnet's"],
      [{ urls: "https://nodes.dusk.network" }, "urls isn't an object"],
      [{ routes: [] }, "routes isn't an object"],
      [{ duskEvm: null }, "duskEvm isn't an object"],
      [{ routes: { "bsc-to-dusk": null } }, "routes.bsc-to-dusk isn't an object"],
      [JSON.parse('{"routes":{"__proto__":{"running":false}}}'), "routes.__proto__ isn't one of testnet's"],
      [{ chains: { constructor: {} } }, "chains.constructor isn't one of testnet's"],
    ])) {
      assert.deepEqual(problems(2, overrides), [problem], JSON.stringify(overrides, (_, value) => (typeof value === "bigint" ? `${value}n` : value)));
    }

    assert.deepEqual(problems(2, null), ["The overrides aren't an object"]);
    assert.deepEqual(problems(2, []), ["The overrides aren't an object"]);
    assert.deepEqual(
      problems(2, { hyperlane: { tokens: ["DUSK"] }, routes: { "sepolia-to-dusk-eurd": { running: "yes", typicalSeconds: -5 } } }).sort(),
      ["routes.sepolia-to-dusk-eurd.running isn't true or false", "routes.sepolia-to-dusk-eurd.typicalSeconds isn't a number of seconds"]
    );
  });

  it("has no DuskEVM or Hyperlane to override where the network has none", () => {
    assert.deepEqual(problems("mainnet", { duskEvm: { rpcUrl: "https://rpc.example" } }), ["duskEvm isn't one of mainnet's"]);
    assert.deepEqual(problems("mainnet", { hyperlane: { tokens: [] } }), ["hyperlane isn't one of mainnet's"]);
    assert.deepEqual(problems("devnet", { routes: { "dusk-to-dusk-evm": { running: false } } }), ["routes.dusk-to-dusk-evm isn't one of devnet's"]);
  });
});

describe("Hyperlane's routes", () => {
  const schema = read("hyperlane.schema.json");
  const file = read("hyperlane/testnet-sepolia.json");

  it("pass their schema, with checksummed addresses and a chain the network reaches, by its domain", () => {
    assert.deepEqual(readdirSync(new URL("../hyperlane/", import.meta.url)), ["testnet-sepolia.json"]);
    assert.deepEqual(validate(schema, file), []);
    assert.equal(testnet.routes.chains[file.chain].chainId, file.evm.domain);

    for (const address of [file.evm.mailbox, ...file.tokens.map((/** @type {any} */ token) => token.evmToken)]) {
      assert.equal(address, checksumAddress(address));
    }

    assert.notDeepEqual(validate(schema, { ...file, tokens: [{ ...file.tokens[0], route: "0x" }] }), []);
    assert.notDeepEqual(validate(schema, { ...file, extra: 1 }), []);
  });

  it("are the deployment's record: DUSK's contracts and the issued tokens', each in one place", () => {
    // deploy/out/dusk-testnet-sepolia/deployment.json of hyperlane-dusk, read 18 Nov 2026.
    assert.deepEqual(file.dusk, {
      domain: 1_146_442_572,
      interchainGasPaymaster: "990f30ef9747782fe40bd355d74d044cc8103d6f403267e1b1c3af7c87c22e4b",
      mailbox: "d6948f7b67469a2223e16002560ce0f90730104054fd16aced9ec8d7b1613412",
    });
    assert.deepEqual(
      file.tokens.map((/** @type {any} */ token) => [token.symbol, token.decimals, token.route, token.token, token.evmToken.toLowerCase()]),
      [
        ["DUSK", 9, "979fb72774e1d45a07abd0d57479578513917ab855bb4027acdfd48ac8ee5a0b", null, "0x213fa2a0e69624c70c23156616b813919d040a54"],
        ["EURd", 6, "78ff6b1dcbccb55020655c0abccdaef3d81f97f5c376519fb3195deaa4d6aef8", "1f636d4fe3c7b0692e16f1a357a54ffadd6e5496c31908a9e093ef3d712ffd1a", "0xcd283386e79006e8e03a8cb6734b14a70733aacc"],
        ["USDd", 6, "5399349f33a5b119d91ded159be4d7acfbf067b10dc5590696c129f92bec0998", "670e34d05c2f52cede5791ce206d139715babb2ac4fb3cafe92e889e7f595a24", "0xc2d59c37d94adf346fae6a4fe24f42caafd8fcb6"],
      ]
    );

    const ids = [file.dusk.interchainGasPaymaster, file.dusk.mailbox, ...file.tokens.flatMap((/** @type {any} */ token) => [token.route, token.token])].filter(Boolean);

    assert.equal(new Set(ids.map(parseContractId)).size, 7);
  });

  it("have an ID each way for every token, which no other route has", () => {
    const ids = file.tokens.flatMap((/** @type {any} */ token) => [token.routes.in.id, token.routes.out.id]);

    assert.deepEqual(ids, ["sepolia-to-dusk", "dusk-to-sepolia", "sepolia-to-dusk-eurd", "dusk-to-sepolia-eurd", "sepolia-to-dusk-usdd", "dusk-to-sepolia-usdd"]);
    for (const id of ids) assert.equal(routes(2).some((route) => route.id === id), false, id);
  });

  it("run for the tokens a deployment names, and all of them without any", () => {
    const symbols = (/** @type {string[] | undefined} */ tokens) => compileDeployment(2, { hyperlane: { tokens } }).hyperlane?.tokens.map((token) => token.symbol);

    assert.deepEqual(symbols(undefined), ["DUSK", "EURd", "USDd"]);
    assert.deepEqual(symbols(["usdd", "DUSK"]), ["DUSK", "USDd"]);
    assert.deepEqual(symbols([]), []);
    assert.deepEqual(problems(2, { hyperlane: { tokens: ["DUSK", "GBPd"] } }), ["hyperlane.tokens: testnet has no route for gbpd"]);
    assert.deepEqual(problems(2, { hyperlane: { tokens: "DUSK" } }), ["hyperlane.tokens isn't a list of symbols"]);
  });

  it("name every EVM contract of theirs, whichever tokens run", () => {
    const all = [file.evm.mailbox, ...file.tokens.map((/** @type {any} */ token) => token.evmToken)];

    for (const tokens of [undefined, ["DUSK"], []]) {
      assert.deepEqual(compileDeployment(2, { hyperlane: { tokens } }).hyperlane?.evmContracts, all);
    }
  });

  it("take the same route overrides as the others", () => {
    const deployment = compileDeployment(2, { routes: { "dusk-to-sepolia-eurd": { running: false, typicalSeconds: 40 } } });
    const [dusk, eurd] = /** @type {NonNullable<typeof deployment.hyperlane>} */ (deployment.hyperlane).tokens;

    assert.deepEqual(eurd.routes, { in: file.tokens[1].routes.in, out: { id: "dusk-to-sepolia-eurd", running: false, typicalSeconds: 40 } });
    assert.deepEqual(dusk, file.tokens[0]);
    assert.ok(frozen(deployment.hyperlane));
    assert.deepEqual(problems(2, { routes: { "dusk-to-sepolia": { account: ACCOUNT } } }), ["routes.dusk-to-sepolia.account isn't one of testnet's"]);
  });
});
