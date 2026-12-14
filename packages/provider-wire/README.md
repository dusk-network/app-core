# @dusk-network/provider-wire

What a dApp and a Dusk wallet say to each other, with no dependencies: the provider's methods, and `dusk.connect.popup` v1, the messages between a dApp's page and the web wallet's window.

```js
import { encodePopupEnvelope, isAllowedOpenerOrigin, parsePopupEnvelope, toPlainJson } from "@dusk-network/provider-wire";

addEventListener("message", (event) => {
  if (event.source !== opener || !isAllowedOpenerOrigin(event.origin, location.origin)) return;

  const parsed = parsePopupEnvelope(event.data);

  if (!parsed.ok) return; // parsed.reasonCode, parsed.reason
  if (parsed.msg.type === "REQ") handle(parsed.msg.method, toPlainJson(parsed.msg.params));
});
```

- **The wallet and the SDK both import this, and each still checks for itself.** A message from the other side is text until `parsePopupEnvelope` has read it there, and its origin is checked where it arrives.
- **`parsePopupEnvelope` never throws.** A message is at most 256 KiB of UTF-8, 16 levels deep, with 256 keys to an object and 1,024 items to an array. `__proto__`, `constructor` and `prototype` are refused as keys anywhere, objects come back without a prototype, and a type has its own fields and no other.
- **`params`, `result` and `state` are bounded, not checked.** They're `unknown` to whoever reads them.
- **`RPC_METHODS`** says of each method whether it needs a connected site, whether `expected` pins it, who answers it over the popup, and whether the popup ends with it.
