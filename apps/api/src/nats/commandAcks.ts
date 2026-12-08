import type { CommandAckStatus } from "@spectado/shared-types";

/**
 * Waiters for the encoder's CommandAck of one command (by commandId), fed by the encoder-status subscriber. Used
 * where an HTTP request answers with the encoder's outcome ("Apply and Restart", POST /settings/stream/apply). Register the
 * waiter BEFORE publishing the command, so an ack that arrives at once cannot be missed.
 */
const waiters = new Map<string, (ack: CommandAckStatus | null) => void>();

/** Resolves with the ack, or with null after `timeoutMs` (or when cancelled). */
export function waitForCommandAck(commandId: string, timeoutMs: number): { ack: Promise<CommandAckStatus | null>; cancel: () => void } {
  let settle: (ack: CommandAckStatus | null) => void = () => {};
  const ack = new Promise<CommandAckStatus | null>((resolve) => {
    const timer = setTimeout(() => settle(null), timeoutMs);
    settle = (value) => {
      clearTimeout(timer);
      waiters.delete(commandId);
      resolve(value);
    };
    waiters.set(commandId, settle);
  });
  return { ack, cancel: () => settle(null) };
}

/** Hands an ack to its waiter, if any (most acks have none: the api fires most commands and forgets them). */
export function resolveCommandAck(ack: CommandAckStatus): void {
  waiters.get(ack.commandId)?.(ack);
}
