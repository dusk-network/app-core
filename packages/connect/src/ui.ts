/**
 * Optional zero-dependency modal, custom element button, and AppKit UI helpers for Dusk Connect.
 *
 * @module
 */

export {
  createDuskConnectModal,
  type DuskConnectModal,
  type DuskConnectModalOptions,
  type DuskWalletInstallTarget,
} from "./ui/modal.ts";

export * from "./ui/connect-button.ts";
export * from "./ui/appkit.ts";
