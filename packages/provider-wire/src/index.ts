/**
 * What a dApp and a Dusk wallet say to each other: the provider's methods,
 * and the popup protocol between a page and the web wallet's window. It has
 * no dependencies, and no state: a wallet and an SDK each bundle their own.
 *
 * @module
 */

export * from "./methods.js";
export * from "./origin.js";
export * from "./popup.js";
