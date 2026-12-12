import { connect, type Socket } from 'node:net';
import type { AttachClientMessage, AttachServerMessage, AttachSnapshot } from './server.ts';
export class AttachClient {
  private socket?: Socket;
  private buffer = '';
  private snapshotResolve?: (snapshot: AttachSnapshot) => void;
  private snapshotReject?: (error: Error) => void;
  private closed = false;
  snapshot?: AttachSnapshot;
  onEvent: (message: AttachServerMessage) => void = () => {};
  onClose: (reason: string) => void = () => {};
  connect(path: string, timeoutMs = 5_000): Promise<AttachSnapshot> {
    return new Promise<AttachSnapshot>((resolvePromise, rejectPromise) => {
      this.snapshotResolve = resolvePromise;
      this.snapshotReject = rejectPromise;
      const timer = setTimeout(() => {
        this.fail(new Error(`attach_connect_timeout: ${path}`));
      }, timeoutMs);
      this.socket = connect(path);
      this.socket.setEncoding('utf8');
      this.socket.on('connect', () => clearTimeout(timer));
      this.socket.on('data', (chunk: string) => this.onData(chunk));
      this.socket.on('error', (error) => {
        clearTimeout(timer);
        this.fail(error);
      });
      this.socket.on('close', () => {
        this.closed = true;
        this.onClose('socket_closed');
      });
    });
  }
  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === '') continue;
      let message: AttachServerMessage;
      try {
        message = JSON.parse(line) as AttachServerMessage;
      } catch {
        continue; // A malformed line is the resident's bug; dropping it must not kill the view.
      }
      if (message.t === 'snapshot' && this.snapshotResolve) {
        this.snapshot = message;
        const resolvePromise = this.snapshotResolve;
        this.snapshotResolve = undefined;
        this.snapshotReject = undefined;
        resolvePromise(message);
      } else {
        this.onEvent(message);
      }
    }
  }
  private fail(error: Error): void {
    if (this.snapshotReject) {
      const rejectPromise = this.snapshotReject;
      this.snapshotReject = undefined;
      this.snapshotResolve = undefined;
      rejectPromise(error);
      return;
    }
    if (!this.closed) {
      this.closed = true;
      this.onClose(error.message);
    }
  }
  send(message: AttachClientMessage): void {
    if (!this.socket || this.socket.destroyed) return;
    try {
      this.socket.write(`${JSON.stringify(message)}\n`);
    } catch {
    }
  }
  close(): void {
    if (!this.socket) return;
    this.closed = true;
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
    }
    this.socket = undefined;
  }
  get isOpen(): boolean {
    return this.socket !== undefined && !this.socket.destroyed;
  }
}
