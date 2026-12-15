import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';
let kernel: MemoryKernel | undefined;
afterEach(() => { kernel?.close(); kernel = undefined; });
describe('profile snapshots and rollback', () => {
  test('versions carry source refs and rollback switches live entries', async () => {
    const dir = makeTempDir('cogmem-profile-ver-');
    kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), projectTimeZone: 'UTC' });
    const projectId = 'p';
    await kernel.ingest({ content: '我喜欢喝乌龙茶。', projectId });
    kernel.profile.compile({ projectId, now: 1000 });
    await kernel.ingest({ content: '我也喜欢手冲咖啡。', projectId });
    kernel.profile.compile({ projectId, now: 2000 });
    const versions = kernel.profile.versions(projectId);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions.every((v) => v.entries.every((e) => e.sourceRefs.length > 0))).toBe(true);
    for (const ref of versions[0]!.entries[0]!.sourceRefs) expect(kernel.eventStore.getEvent(ref.eventId!)?.eventId).toBe(ref.eventId);
    kernel.profile.rollback({ projectId, version: 1, actor: 'user', reason: 'owner test' });
    expect(kernel.profile.entries({ projectId, ledger: 'preferences' }).map((e) => e.value)).toEqual(['喝乌龙茶']);
    expect(kernel.profile.versions(projectId).map((v) => [v.version, v.status])).toEqual([[2, 'superseded'], [1, 'current']]);
  });
  test('self-check deprecates bad snapshot and rolls back to previous', async () => {
    const dir = makeTempDir('cogmem-profile-check-');
    kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), projectTimeZone: 'UTC' });
    const projectId = 'q';
    await kernel.ingest({ content: '我喜欢喝乌龙茶。', projectId });
    kernel.profile.compile({ projectId, now: 1000 });
    const entries = kernel.profile.entries({ projectId });
    kernel.eventStore.append({ streamId: `profile-snapshot:${projectId}:2`, streamType: 'system', eventType: 'PROFILE_SNAPSHOT_COMPILED', projectId, sourceId: 'profile', occurredAt: 2000, payload: { version: 2, createdAt: 2000, entries: entries.map((e) => ({ ...e, sourceRefs: [{ eventId: 'missing-source' }] })) } });
    const result = kernel.profile.recheck(projectId);
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(true);
    expect(result.version).toBe(1);
    expect(kernel.profile.versions(projectId).find((v) => v.version === 2)?.status).toBe('deprecated');
    expect(kernel.profile.entries({ projectId, ledger: 'preferences' }).map((e) => e.value)).toEqual(['喝乌龙茶']);
  });
  test('first version failure degrades without throwing', async () => {
    const dir = makeTempDir('cogmem-profile-first-');
    kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), projectTimeZone: 'UTC' });
    const projectId = 'r';
    kernel.eventStore.append({ streamId: `profile-snapshot:${projectId}:1`, streamType: 'system', eventType: 'PROFILE_SNAPSHOT_COMPILED', projectId, sourceId: 'profile', occurredAt: 1000, payload: { version: 1, createdAt: 1000, entries: [{ entryId: 'bad', ledger: 'facts', key: 'k', value: 'v', sourceRefs: [], recordedAt: 1, compiledAt: 1, version: 1, status: 'current' }] } });
    const result = kernel.profile.recheck(projectId);
    expect(result.rolledBack).toBe(true);
    expect(kernel.profile.versions(projectId)[0]?.status).toBe('deprecated');
  });
});
