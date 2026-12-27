import { describe, expect, test } from 'bun:test';
import { createObservatoryRoutes, type ObservatoryTaskFace } from '../src/observatory/routes.js';

const TOKEN = 't'.repeat(64);

type RouteHandle = (request: Request, remoteAddress?: string) => Promise<Response | undefined>;

function makeRoutes(face?: ObservatoryTaskFace) {
  return createObservatoryRoutes({} as never, {} as never, undefined, { token: TOKEN, tasks: face });
}

function call(handle: RouteHandle, path: string, init: RequestInit = {}, remote = '127.0.0.1') {
  return handle(new Request(`http://127.0.0.1:7338${path}`, init), remote);
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-observatory-token': TOKEN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

describe('observatory task panel routes', () => {
  test('reads and actions require the observatory token and loopback', async () => {
    const calls: string[] = [];
    const face: ObservatoryTaskFace = {
      list: () => ({ tasks: [{ id: 't1' }], approvals: [] }),
      decideApproval: (input) => {
        calls.push(`approval:${input.id}:${input.decision}:${input.requestHash}`);
        return input.requestHash === 'good' ? { ok: true } : { ok: false, error: 'approval_request_mismatch' };
      },
      cancelTask: (input) => {
        calls.push(`cancel:${input.id}`);
        return input.id === 'running-1' ? { ok: true, cancelRequested: true } : { ok: true, alreadyFinished: true, status: 'succeeded' };
      },
    };
    const handle = makeRoutes(face);

    expect((await call(handle, '/observatory/tasks'))!.status).toBe(403);
    expect((await call(handle, '/observatory/tasks', { headers: { 'x-observatory-token': 'wrong' } }))!.status).toBe(403);
    const listed = await call(handle, '/observatory/tasks', { headers: { 'x-observatory-token': TOKEN } });
    expect(listed!.status).toBe(200);
    expect(await listed!.json()).toEqual({ tasks: [{ id: 't1' }], approvals: [] });

    expect((await call(handle, '/observatory/tasks', { headers: { 'x-observatory-token': TOKEN } }, '10.0.0.7'))!.status).toBe(403);
    expect((await call(handle, '/observatory/tasks', { headers: { host: 'rebind.evil.example:7338', 'x-observatory-token': TOKEN } }))!.status).toBe(403);
    expect((await call(handle, '/observatory/tasks', { method: 'POST', headers: { 'content-type': 'application/json', 'x-observatory-token': TOKEN }, body: '{}' }))!.status).toBe(405);

    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'good' }, { 'x-observatory-token': '' })))!.status).toBe(403);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'good' }, { origin: 'http://evil.example' })))!.status).toBe(403);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'good' }, { 'content-type': 'text/plain' })))!.status).toBe(415);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', '{bad', {})))!.status).toBe(400);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'good' }, { origin: 'http://127.0.0.1:7338' })))!.status).toBe(200);
    expect(await (await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'bad' })))!.json()).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve', requestHash: 'bad' })))!.status).toBe(409);
    expect(calls).toEqual(['approval:a1:approve:good', 'approval:a1:approve:bad', 'approval:a1:approve:bad']);
  });

  test('validates approval and cancel bodies, method guards and unavailable face', async () => {
    const face: ObservatoryTaskFace = {
      list: () => ({ tasks: [], approvals: [] }),
      decideApproval: () => ({ ok: false, error: 'approval_expired' }),
      cancelTask: (input) => ({ ok: input.id === 'ok', error: input.id === 'ok' ? undefined : 'unknown_task' }),
    };
    const handle = makeRoutes(face);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'approve' })))!.status).toBe(400);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'maybe', requestHash: 'h' })))!.status).toBe(400);
    expect((await call(handle, '/observatory/tasks/approval', { method: 'GET', headers: { 'x-observatory-token': TOKEN } }))!.status).toBe(405);
    expect((await call(handle, '/observatory/tasks/approval', post('/observatory/tasks/approval', { id: 'a1', decision: 'deny', requestHash: 'h' })))!.status).toBe(409);
    expect((await call(handle, '/observatory/tasks/cancel', post('/observatory/tasks/cancel', {})))!.status).toBe(400);
    expect((await call(handle, '/observatory/tasks/cancel', post('/observatory/tasks/cancel', { id: 'missing' })))!.status).toBe(409);
    const ok = await call(handle, '/observatory/tasks/cancel', post('/observatory/tasks/cancel', { id: 'ok' }));
    expect(ok!.status).toBe(200);
    expect(await ok!.json()).toEqual({ ok: true, error: undefined });
    expect((await call(makeRoutes(), '/observatory/tasks', { headers: { 'x-observatory-token': TOKEN } }))!.status).toBe(404);
    expect((await call(makeRoutes(), '/observatory/tasks/cancel', post('/observatory/tasks/cancel', { id: 'ok' })))!.status).toBe(404);
  });
});
