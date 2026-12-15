import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseServiceUrl } from "@dusk-network/primitives";

describe("parseServiceUrl", () => {
  it("gives a service's base URL, without the slashes at its end", () => {
    for (const [given, url] of [
      ["https://nodes.dusk.network", "https://nodes.dusk.network"],
      ["https://nodes.dusk.network/", "https://nodes.dusk.network"],
      ["https://Rpc.Testnet.evm.dusk.network/l1//", "https://rpc.testnet.evm.dusk.network/l1"],
      ["https://nodes.dusk.network:443", "https://nodes.dusk.network"],
      ["http://localhost:8080/", "http://localhost:8080"],
      ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
      ["http://[::1]:8080", "http://[::1]:8080"],
    ]) {
      assert.equal(parseServiceUrl(given), url, given);
    }
  });

  it("refuses http anywhere else, and hosts that only look like this machine", () => {
    for (const url of ["http://nodes.dusk.network", "http://localhost.example.com", "http://127.0.0.1.example.com", "http://10.0.0.1", "http://notlocalhost", "ws://localhost", "javascript:alert(1)", "file:///etc/passwd", "data:text/plain,x"]) {
      assert.equal(parseServiceUrl(url), null, url);
    }
  });

  it("refuses credentials, queries, fragments and what isn't a URL", () => {
    for (const url of ["https://user@dusk.network", "https://:secret@dusk.network", "https://dusk.network/?", "https://dusk.network/?a=1", "https://dusk.network/#x", "https://dusk.network#", "dusk.network", "", "https://", null, undefined, 1, {}, new URL("https://dusk.network")]) {
      assert.equal(parseServiceUrl(url), null, String(url));
    }
  });
});
