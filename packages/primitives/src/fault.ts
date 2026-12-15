/**
 * The one shape of an error in Dusk's packages: what went wrong, how far the
 * work had come, and, above all, whether a transaction may be out.
 *
 * @module
 */

import { messageOf } from "./values.ts";

/**
 * Whether the transaction an error is about reached the network:
 * - "not_sent": it didn't, for certain. Sending again can't pay twice;
 * - "unknown": it may have. Look for it on the chain before sending again;
 * - "sent": it did, whatever failed after.
 */
export type Submission = "not_sent" | "unknown" | "sent";

/**
 * How far the work had come:
 * - "input": what the caller gave was being checked;
 * - "read": the node or the archive was being read, and nothing was to be sent;
 * - "approve": the person was being asked;
 * - "submit": the transaction was being sent;
 * - "confirm": a transaction sent was being followed.
 */
export type FaultPhase = "input" | "read" | "approve" | "submit" | "confirm";

/**
 * What went wrong:
 * - "invalid_input": the caller gave what can't be used;
 * - "aborted": the caller's signal stopped it;
 * - "timeout": no answer in the time allowed;
 * - "unreachable": the request failed, or its answer broke off;
 * - "busy": the other side kept answering that it's busy or down;
 * - "http": it answered with another error status;
 * - "refused": it understood and said no, in the message's words;
 * - "bad_response": its answer isn't one the API gives;
 * - "unsupported": it, or this platform, can't do that;
 * - "user_rejected", "unauthorized", "disconnected", "context_changed": a
 *   wallet's: the person said no, the app isn't connected, the wallet went
 *   away, or its account or network changed under the work;
 * - "internal": a bug.
 */
export type FaultCode =
  | "invalid_input"
  | "aborted"
  | "timeout"
  | "unreachable"
  | "busy"
  | "http"
  | "refused"
  | "bad_response"
  | "unsupported"
  | "user_rejected"
  | "unauthorized"
  | "disconnected"
  | "context_changed"
  | "internal";

/** Facts beside the message, for code to read: a status, a hash. Never a secret. */
export type FaultDetail = Readonly<Record<string, string | number | boolean | null>>;

/** Structured fields passed to construct a {@link Fault}. */
export type FaultOptions = {
  code: FaultCode;
  phase: FaultPhase;
  /** Left out, "not_sent" before anything is submitted, else "unknown": never more certain than the phase is. */
  submission?: Submission;
  detail?: FaultDetail;
  cause?: unknown;
};

const submissionAt = (phase: FaultPhase): Submission => (phase === "submit" || phase === "confirm" ? "unknown" : "not_sent");

/** An error any Dusk package throws. Its message is for a person; code reads the rest. */
export class Fault extends Error {
  override readonly name: string = "Fault";
  readonly code: FaultCode;
  readonly phase: FaultPhase;
  readonly submission: Submission;
  readonly detail?: FaultDetail;

  constructor(message: string, { cause, code, detail, phase, submission = submissionAt(phase) }: FaultOptions) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.phase = phase;
    this.submission = submission;
    if (detail) this.detail = Object.freeze({ ...detail });
  }

  /** Whether the transaction may be on the network, so sending it again could pay twice. */
  get mayBeSent(): boolean {
    return this.submission !== "not_sent";
  }
}

/** Whether a thrown value is a `Fault`, and with that code where one is given. */
export const isFault = (error: unknown, code?: FaultCode): error is Fault => error instanceof Fault && (code === undefined || error.code === code);

/** A thrown value as a `Fault`: itself where it's one already, as what threw it knew more; else its message with what's said here. */
export const toFault = (error: unknown, options: Omit<FaultOptions, "cause">): Fault =>
  error instanceof Fault ? error : new Fault(messageOf(error) || options.code, { ...options, cause: error });
