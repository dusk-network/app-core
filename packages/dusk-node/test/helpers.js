// A node that answers as it's told, and a WebSocket whose node is the test.

export const NODE = "https://testnet.nodes.dusk.network";

/** A real account of Testnet's. */
export const ACCOUNT = "26JfWKvhYdVY71bdSPVLNJ51Buy4GjimCT7zcsoxNQtydDbdoH2AwZaH8W7rjcAc9riAu39Vw9Lx1w7yrkBgotSjWmUdkSyQuaTKDZWVCKp9g1GxiEnnksv3W3onToB5NsNi";
export const HASH = "ab".repeat(32);
export const CONTRACT = "0100000000000000000000000000000000000000000000000000000000000000";

/**
 * A `fetch` that gives each answer in turn, the last one again and again, and
 * keeps what it was asked. An answer is a Response, a text, or what makes one.
 *
 * @param {...(Response | string | Error | ((init: RequestInit) => unknown))} answers
 */
export function answering(...answers) {
  const calls = [];
  const fetch = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init.headers));

    calls.push({ body: init.body, headers, method: init.method, url });

    const answer = answers[Math.min(calls.length, answers.length) - 1];
    const given = typeof answer === "function" ? await answer(init) : answer;

    if (given instanceof Error) throw given;

    return given instanceof Response ? given.clone() : new Response(given);
  };

  return { calls, fetch };
}

/** A request that's never answered, and says when its signal stops it. */
export const never = (init) =>
  new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });

const encoder = new TextEncoder();

/**
 * An event's frame, as Rusk's `RuesEvent::to_bytes` writes it.
 *
 * @param {unknown} headers
 * @param {string | Uint8Array} body
 * @returns {ArrayBuffer}
 */
export function frameOf(headers, body) {
  const head = encoder.encode(typeof headers === "string" ? headers : JSON.stringify(headers));
  const data = typeof body === "string" ? encoder.encode(body) : body;
  const frame = new Uint8Array(4 + head.length + data.length);

  new DataView(frame.buffer).setUint32(0, head.length, true);
  frame.set(head, 4);
  frame.set(data, 4 + head.length);

  return frame.buffer;
}

/** A WebSocket class whose sockets are in `sockets`, for a test to be the node of. */
export function socketsOf() {
  const sockets = [];

  class FakeWebSocket extends EventTarget {
    closed = false;
    readyState = 1;
    sent = [];

    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }

    close() {
      this.closed = true;
      this.readyState = 3;
    }

    send(data) {
      this.sent.push(data);
    }

    /** The node sends a frame. */
    hears(data) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
  }

  return { sockets, WebSocket: FakeWebSocket };
}
