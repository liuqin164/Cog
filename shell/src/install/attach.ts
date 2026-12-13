import { connect, type Socket } from 'node:net';
export interface ProbeReply {
  ok: boolean;
  text: string;
  dimensions?: number;
}
export interface ProbeSession {
  remember(text: string, turnId?: string): Promise<ProbeReply>;
  recall(query: string): Promise<ProbeReply>;
  embed(text: string): Promise<ProbeReply>;
  close(): void;
}
export async function openProbeSession(socketPath: string, timeoutMs = 10_000): Promise<ProbeSession> {
  const socket = await connectWithRetry(socketPath, timeoutMs);
  const pending: Array<{ resolve: (reply: ProbeReply) => void; reject: (error: Error) => void }> = [];
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline === -1) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim() === '') continue;
      let message: { t?: string; ok?: unknown; text?: unknown; dimensions?: unknown };
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        continue; // A malformed line is not this client's to fix; it is not a probe reply either.
      }
      if (message.t !== 'probe') continue;
      const dimensions = typeof message.dimensions === 'number' ? message.dimensions : undefined;
      pending.shift()?.resolve({ ok: message.ok === true, text: String(message.text ?? ''), ...(dimensions !== undefined ? { dimensions } : {}) });
    }
  });
  const fail = (error: Error) => {
    for (const entry of pending.splice(0)) entry.reject(error);
  };
  socket.on('error', fail);
  socket.on('close', () => fail(new Error(`attach_probe_closed: ${socketPath}`)));
  const request = (message: Record<string, unknown>, requestTimeoutMs = timeoutMs): Promise<ProbeReply> =>
    new Promise<ProbeReply>((resolvePromise, rejectPromise) => {
      const reject = (error: Error) => {
        clearTimeout(timer);
        rejectPromise(error);
      };
      const timer = setTimeout(() => {
        const index = pending.findIndex((entry) => entry.reject === reject);
        if (index >= 0) pending.splice(index, 1);
        reject(new Error(`attach_probe_timeout: ${socketPath}`));
      }, requestTimeoutMs);
      pending.push({ resolve: (reply) => { clearTimeout(timer); resolvePromise(reply); }, reject });
      socket.write(`${JSON.stringify(message)}\n`);
    });
  return {
    remember: (text, turnId) => request({ t: 'probe-remember', text, ...(turnId ? { turnId } : {}) }),
    recall: (query) => request({ t: 'probe-recall', query }),
    embed: (text) => request({ t: 'probe-embed', text }, 60_000),
    close: () => {
      socket.destroy();
    },
  };
}
async function connectWithRetry(socketPath: string, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await new Promise<Socket>((resolvePromise, rejectPromise) => {
        const socket = connect(socketPath);
        socket.once('connect', () => resolvePromise(socket));
        socket.once('error', rejectPromise);
      });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
    }
  }
}
