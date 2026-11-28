import type { ClientMessage, ServerMessage } from '@voxelcloud/shared/protocol';
import type { ConnectionStatus } from '../session/WorldSession';

export class SocketClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private intentionalClose = false;
  private reconnectAttempts = 0;

  onOpen: (() => void) | null = null;
  onMessage: ((msg: ServerMessage) => void) | null = null;
  onStatusChange: ((status: ConnectionStatus) => void) | null = null;
  onFatalError: ((err: Error) => void) | null = null;

  constructor(private readonly url: string) {}

  connect(): Promise<void> {
    this.intentionalClose = false;
    return this.openSocket(true);
  }

  private openSocket(isInitial: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.url);
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectAttempts = 0;
        this.onStatusChange?.('connected');
        this.onOpen?.();
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        try {
          const parsed = JSON.parse(ev.data) as ServerMessage;
          this.onMessage?.(parsed);
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onerror = () => {
        if (isInitial && !settled) {
          settled = true;
          reject(new Error(`WebSocket connection failed (${this.url})`));
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.intentionalClose) {
          this.onStatusChange?.('disconnected');
          return;
        }
        if (isInitial && !settled) {
          settled = true;
          reject(new Error(`Unable to connect to ${this.url}`));
          return;
        }
        this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose || this.reconnectTimer !== null) return;
    this.onStatusChange?.('reconnecting');
    const delay = Math.min(8000, 1000 * Math.pow(1.5, this.reconnectAttempts));
    this.reconnectAttempts++;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionalClose) return;
      void this.openSocket(false).catch((err) => {
        this.onFatalError?.(err instanceof Error ? err : new Error('Reconnect failed'));
      });
    }, delay);
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.onStatusChange?.('disconnected');
  }
}
