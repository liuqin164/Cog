import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export type ApprovalMode = 'free' | 'ask';
const MUTATING_COMMITMENT_VERBS: Record<string, true> = { reschedule: true, cancel: true, correct: true, complete: true, lead: true, tentative: true, snooze: true };
export function normalizeShellCommand(command: string, args = ''): { command: string; args: string } {
  const [name = '', ...rest] = command.trim().replace(/^\/+/u, '').split(/\s+/u);
  const extra = rest.join(' ').trim();
  const explicit = args.trim();
  return { command: name.toLowerCase(), args: explicit !== '' ? explicit : extra };
}
export function isReadOnlyCommand(command: string, args = ''): boolean {
  const { command: name, args: rest } = normalizeShellCommand(command, args);
  if (name === 'status') return !/^budget\b/u.test(rest);
  if (name === 'pet') return rest === '';
  if (name === 'context' || name === 'help' || name === 'settings') return true;
  if (name === 'proactivity') return rest === '';
  if (name === 'soul' || name === 'model') return rest === '';
  if (name === 'commitments') {
    const [verb = ''] = rest.split(/\s+/u);
    if (MUTATING_COMMITMENT_VERBS[verb.toLowerCase()] === true) return false;
    return !(verb !== '' && Number.isFinite(Date.parse(verb)));
  }
  return false;
}
export function requiresCommandApproval(command: string, args: string, mode: ApprovalMode): boolean {
  return mode === 'ask' && !isReadOnlyCommand(command, args);
}
export function parseApprovalSwitch(text: string): ApprovalMode | null {
  const line = text.trim().replace(/[。.!！]+$/u, '');
  if (line === '' || line.length > 40) return null;
  if (
    /^(?:以后)?(?:不用|不要|别)(?:再)?(?:弹|发|要)?(?:批准卡|批准|确认卡|提案|确认|问我)(?:了|啦)?(?:就好|就行|吧)?$/u.test(line)
    || /^(?:关掉|关闭|取消|去掉)(?:所有|全部|其余|的)*批准(?:卡|确认|开关)?(?:吧|了|就行)?$/u.test(line)
    || /^批准(?:卡|开关)?(?:关掉|关了|关闭|取消|去掉|免了|不用了)(?:吧|了)?$/u.test(line)
    || /^(?:以后)?(?:都)?(?:直接做|直接执行|自由执行|免批准|无需批准)(?:就好|就行|吧|了|就行吧)?$/u.test(line)
  ) return 'free';
  if (
    /^(?:打开|开启|恢复|启用)(?:所有|全部)?(?:的)?(?:批准|确认)(?:卡|开关)?(?:吧|了)?$/u.test(line)
    || /^(?:以后)?(?:操作前|做事前|执行前|做之前)(?:先)?(?:问我|确认)(?:吧|就行)?$/u.test(line)
    || /^(?:每次|都)(?:先)?(?:问|确认)(?:我)?(?:一下)?(?:吧|就行)?$/u.test(line)
  ) return 'ask';
  return null;
}
export function readApprovalMode(dataDir: string): ApprovalMode {
  const path = join(dataDir, 'approvals.json');
  if (!existsSync(path)) return 'free';
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { mode?: unknown };
    return parsed.mode === 'ask' ? 'ask' : 'free';
  } catch {
    return 'free';
  }
}
export function persistApprovalMode(dataDir: string, mode: ApprovalMode): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, 'approvals.json');
  writeFileSync(path, `${JSON.stringify({ mode })}\n`, { encoding: 'utf8', mode: 0o600 });
  chmodSync(path, 0o600);
}
