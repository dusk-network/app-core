/*
 * The data files as the code reads them. Nothing here checks them: the tests
 * hold each to its schema, its accounts to be keys and its EVM addresses to
 * their checksums.
 */

declare module "*/mainnet.json" {
  const network: import("./types.js").Network;

  export default network;
}

declare module "*/testnet.json" {
  const network: import("./types.js").Network;

  export default network;
}

declare module "*/devnet.json" {
  const network: import("./types.js").Network;

  export default network;
}

declare module "*/testnet-sepolia.json" {
  const hyperlane: import("./types.js").Hyperlane;

  export default hyperlane;
}
