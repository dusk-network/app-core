import { after } from "node:test";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("", { url: "https://dapp.example" });
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "customElements",
  "localStorage",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "Node",
]) {
  Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
}
after(() => window.close());
