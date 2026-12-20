import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMemoryKernel, KernelAgentMemoryBackend, ledgerProbeMatches, probeLedgerFile, type MemoryKernel } from 'cogmem';
import { readSoul } from '../install/soul.ts';
import { readTreeVersion, treeOfThisProcess } from './paths.ts';
import type { UpgradeCheck } from './records.ts';
export interface UpgradeGateInput {
  dataDir: string;
  dbPath: string;
  agentId: string;
  projectId: string;
  probeToken?: string;
}
export interface UpgradeGateResult {
  ok: boolean;
  checks: UpgradeCheck[];
  treeVersion: string;
}
function mode(path: string): number {
  return statSync(path).mode & 0o777;
}
export async function runUpgradeGate(input: UpgradeGateInput): Promise<UpgradeGateResult> {
  const checks: UpgradeCheck[] = [];
  const treeVersion = readTreeVersion(treeOfThisProcess());
  try {
    checks.push({ id: 'data-dir', ok: mode(input.dataDir) === 0o700, detail: `${input.dataDir} mode ${mode(input.dataDir).toString(8)}` });
  } catch (error) {
    checks.push({ id: 'data-dir', ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const snapshots = join(input.dataDir, 'snapshots');
  try {
    checks.push({ id: 'snapshot-dir', ok: existsSync(snapshots) && mode(snapshots) === 0o700, detail: `${snapshots} mode ${existsSync(snapshots) ? mode(snapshots).toString(8) : 'missing'}` });
  } catch (error) {
    checks.push({ id: 'snapshot-dir', ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const ledgerExisted = existsSync(input.dbPath);
  const ledgerBefore = ledgerExisted ? probeLedgerFile(input.dbPath) : undefined;
  let kernel: MemoryKernel | undefined;
  try {
    kernel = createMemoryKernel({ dbPath: input.dbPath });
    const health = kernel.getHealthStatus();
    checks.push({
      id: 'kernel-migration',
      ok: health.status === 'ok' && health.package === 'cogmem' && health.dbPath === input.dbPath,
      detail: `status=${health.status} package=${health.package} db=${health.dbPath}`,
    });
    const ledgerAfter = probeLedgerFile(input.dbPath);
    checks.push({
      id: 'ledger-probe',
      ok: ledgerAfter !== undefined
        && (!ledgerExisted || ledgerBefore !== undefined)
        && (ledgerBefore === undefined || ledgerProbeMatches(ledgerBefore, ledgerAfter)),
      detail: ledgerAfter === undefined
        ? '升级后账本不可读'
        : ledgerExisted && ledgerBefore === undefined
          ? '升级前账本不可读'
          : ledgerBefore && ledgerAfter
            ? `${ledgerBefore.count} → ${ledgerAfter.count} 条，召回探针 ${ledgerBefore.ids.length} → ${ledgerAfter.ids.length}`
            : '没有升级前账本',
    });
  } catch (error) {
    checks.push({ id: 'kernel-migration', ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  if (kernel) {
    try {
      const soul = readSoul(input.dbPath, input.agentId);
      checks.push({ id: 'soul', ok: soul !== undefined && soul.content.trim() !== '', detail: soul ? `v${soul.version} ${Buffer.byteLength(soul.content)} bytes` : 'no soul row' });
    } catch (error) {
      checks.push({ id: 'soul', ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  if (kernel) {
    const token = input.probeToken ?? `upgrade-probe-${randomUUID().slice(0, 8)}`;
    const backend = new KernelAgentMemoryBackend(kernel, {
      binding: kernel.occasionScope.register({ channelId: 'upgrade-gate', occasion: 'private' }),
    });
    try {
      await backend.rememberTurnWithResult({
        agentId: input.agentId,
        projectId: input.projectId,
        sessionId: `upgrade-gate-${input.probeToken ?? 'auto'}`,
        turnId: `upgrade-gate-${token}`,
        userText: `升级自检记忆：口令 ${token}。`,
      });
      const recalled = backend.recall({ agentId: input.agentId, projectId: input.projectId, query: token, limit: 5 });
      const hit = recalled.items.some((item) => item.text.includes(token));
      checks.push({ id: 'recall-self-check', ok: hit, detail: hit ? `${token} 写入后召回命中` : `${token} 写入后召回未命中（${recalled.items.length} 条）` });
    } catch (error) {
      checks.push({ id: 'recall-self-check', ok: false, detail: error instanceof Error ? error.message : String(error) });
    } finally {
      kernel.close();
    }
  }
  return { ok: checks.every((check) => check.ok), checks, treeVersion };
}
