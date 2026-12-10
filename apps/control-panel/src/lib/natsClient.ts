import { useEffect, useState } from "react";
import { wsconnect, type NatsConnection } from "@nats-io/nats-core";
import type { NatsCredentialsDTO } from "@spectado/shared-types";
import { apiClient } from "./apiClient";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

type StatusHandler = (status: ConnectionStatus) => void;
type MessageHandler = (data: unknown, subject: string) => void;

const INITIAL_RECONNECT_DELAY_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 30_000;

type IncomingMessage = { subject: string; json(): unknown };

/**
 * Feeds every message of one subscription to the handlers registered for its exact subject.
 * A bad payload or a handler that throws is logged and skipped: leaving the `for await` would
 * tear the subscription down, and subscriptions are wildcards, so every realtime topic under it
 * (heartbeat, now playing, live levels, presence, ...) would freeze at once. Rejects only when
 * the subscription itself ends with an error.
 */
export async function dispatchMessages(
  messages: AsyncIterable<IncomingMessage>,
  handlersFor: (subject: string) => Iterable<MessageHandler> | undefined,
): Promise<void> {
  for await (const msg of messages) {
    let data: unknown;
    try {
      data = msg.json();
    } catch {
      continue;
    }
    for (const handler of handlersFor(msg.subject) ?? []) {
      try {
        handler(data, msg.subject);
      } catch (err) {
        console.error(`[nats] handler for ${msg.subject} threw`, err);
      }
    }
  }
}

/**
 * Subscribe-only NATS-over-websocket client. Fetches short-lived credentials
 * from the API (never talks to NATS directly for auth) and fans out incoming
 * messages, keyed by their exact subject, to whoever registered interest via
 * `onMessage`/`useNatsSubject`. Control-panel never publishes here — all
 * commands go browser -> HTTP -> api -> NATS.
 *
 * Self-healing: nats.js itself reconnects forever (`maxReconnectAttempts: -1`
 * -- its default gives up after ~20s, e.g. across a `docker compose restart
 * nats`), and a failed first connect or a closed connection schedules a full
 * reconnect with backoff (re-fetching credentials), until disconnect() (logout).
 */
class NatsClient {
  private nc: NatsConnection | null = null;
  private status: ConnectionStatus = "disconnected";
  private connecting: Promise<void> | null = null;
  private statusHandlers = new Set<StatusHandler>();
  private messageHandlers = new Map<string, Set<MessageHandler>>();
  /** Set by disconnect() so a deliberate close doesn't trigger a reconnect. */
  private stopped = false;
  /** Bumped by disconnect(); lets an in-flight doConnect notice it was cancelled. */
  private epoch = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;

  getStatus(): ConnectionStatus {
    return this.status;
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  /** Register interest in an exact NATS subject (e.g. NATS_SUBJECTS.encoderStatus.nowPlaying). */
  onMessage(subject: string, handler: MessageHandler): () => void {
    let set = this.messageHandlers.get(subject);
    if (!set) {
      set = new Set();
      this.messageHandlers.set(subject, set);
    }
    set.add(handler);
    return () => set!.delete(handler);
  }

  async connect(): Promise<void> {
    this.stopped = false;
    if (this.status === "connected" || this.connecting) {
      return this.connecting ?? Promise.resolve();
    }

    const attempt: Promise<void> = this.doConnect().finally(() => {
      if (this.connecting === attempt) this.connecting = null;
    });
    this.connecting = attempt;
    return attempt;
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {});
    }, this.reconnectDelayMs);
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS);
  }

  private setStatus(status: ConnectionStatus) {
    this.status = status;
    this.statusHandlers.forEach((h) => h(status));
  }

  private async doConnect(): Promise<void> {
    this.setStatus("connecting");
    // disconnect() bumps the epoch; a connect that was in flight across it must discard its
    // connection instead of adopting it (this.nc is still null while natsConnect is pending, so
    // disconnect() had nothing to close).
    const epoch = this.epoch;
    try {
      const creds = await apiClient.get<NatsCredentialsDTO>("/realtime/nats-credentials");
      if (epoch !== this.epoch) return;
      const nc = await wsconnect({
        servers: realtimeSocketUrl(creds.url),
        user: creds.user,
        pass: creds.password,
        maxReconnectAttempts: -1,
      });
      if (epoch !== this.epoch) {
        await nc.close().catch(() => {});
        return;
      }
      this.nc = nc;
      this.reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
      this.setStatus("connected");

      void nc.closed().then(() => {
        if (this.nc === nc) this.nc = null;
        this.setStatus("disconnected");
        this.scheduleReconnect();
      });

      for (const subject of creds.allowedSubjects) {
        const sub = nc.subscribe(subject);
        void dispatchMessages(sub, (subj) => this.messageHandlers.get(subj)).catch((err: unknown) => {
          console.warn(`[nats] subscription ${subject} ended with an error`, err);
        });
      }
    } catch (err) {
      this.nc = null;
      this.setStatus("error");
      this.scheduleReconnect();
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    this.epoch++;
    this.connecting = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
    await this.nc?.close();
    this.nc = null;
    this.setStatus("disconnected");
  }
}

export const natsClient = new NatsClient();

/** React hook: live connection status -- consumed by useEncoderOnAirStatus, not
 * a reliable "is the encoder on air" signal by itself (see that hook's doc). */
export function useConnectionStatus(): ConnectionStatus {
  const [status, setStatus] = useState(natsClient.getStatus());
  useEffect(() => natsClient.onStatusChange(setStatus), []);
  return status;
}

/** React hook: subscribe a component to a single exact NATS subject's messages. */
export function useNatsSubject<T = unknown>(subject: string, handler: (data: T) => void): void {
  useEffect(() => {
    return natsClient.onMessage(subject, (data) => handler(data as T));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject]);
}

/**
 * The realtime websocket on the address the panel itself was opened on, keeping only the path the api names.
 * Since 0.8.1 Caddy lets a websocket through to NATS only with this browser's session cookies, and those belong
 * to the panel's own host: the api's `PUBLIC_BASE_URL` may be another name for the same station (a LAN address,
 * an alias), where the cookies would not be sent.
 */
export function realtimeSocketUrl(credentialsUrl: string, location: Pick<Location, "protocol" | "host"> = window.location): string {
  let path = "/realtime/";
  try {
    path = new URL(credentialsUrl).pathname || path;
  } catch {
    // keep the default path
  }
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${path}`;
}
