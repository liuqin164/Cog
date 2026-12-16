import type { CompanionShell } from '../app.ts';
import type { ProfileCompileResult } from 'cogmem';
const MAX_SAMPLE = 2;
export async function auditProfileSemantics(shell: CompanionShell, profile: ProfileCompileResult, now: number): Promise<boolean> {
  const router = shell.modelRouter;
  if (!router || router.name === 'scripted' || profile.written <= 0 || !profile.snapshotVersion) return false;
  const projectId = profile.projectId; const entries = shell.kernel.profile.entries({ projectId }).filter((entry) => entry.compiledAt === profile.compiledAt).slice(0, MAX_SAMPLE);
  let checked = 0; let skipped = 0; let tokens = 0;
  for (const entry of entries) {
    const sources = entry.sourceRefs.map((ref) => (ref.eventId ? shell.kernel.eventStore.getEvent(ref.eventId) : undefined)).map((event) => String((event?.payload as { text?: unknown } | undefined)?.text ?? '')).filter(Boolean).slice(0, 2).join('\n---\n').slice(0, 1200);
    if (!sources) continue;
    try {
      checked += 1;
      const turn = await router.complete({ messages: [{ role: 'user', content: `来源原文：\n${sources}\n\n画像条目（${entry.ledger}/${entry.key}）：${entry.value}\n判断条目是否忠实于来源原文。允许同义改写、缩写、数字格式变化、敬称省略、日文假名/汉字写法差异和正确翻译（如 乌龙茶→oolong 合法；乌龙茶→black tea/红茶 错误；人名/日期/否定改变则错误）。不确定时 uncertain=true 且 ok=true。只回答 JSON：{"ok":true|false,"uncertain":true|false,"reason":"简短理由"}` }], tools: [], systemPrompt: '你是记忆画像语义审查器。只判断条目是否忠实于来源原文；不确定时判 ok=true。只回答 JSON。', model: router.model, signal: AbortSignal.timeout(8_000) });
      tokens += (turn.usage?.input ?? 0) + (turn.usage?.output ?? 0);
      const json = /\{[\s\S]*\}/u.exec(turn.text); if (!json) { skipped += 1; shell.trace.append('profile_semantic_skipped', { projectId, version: profile.snapshotVersion, entryId: entry.entryId, reason: 'invalid_response' }, now); continue; }
      const verdict = JSON.parse(json[0]) as { ok?: unknown; uncertain?: unknown; reason?: unknown };
      if (verdict.uncertain === true) { skipped += 1; shell.trace.append('profile_semantic_skipped', { projectId, version: profile.snapshotVersion, entryId: entry.entryId, reason: 'uncertain', detail: String(verdict.reason ?? '') }, now); continue; }
      if (verdict.ok === false) {
        const reason = `semantic_mismatch:${entry.entryId}:${entry.ledger}/${entry.key}:${String(verdict.reason ?? '')}`;
        const previous = shell.kernel.profile.versions(projectId).filter((snapshot) => snapshot.version < profile.snapshotVersion! && snapshot.status !== 'deprecated').sort((a, b) => b.version - a.version)[0];
        const streamId = `profile-snapshot:${projectId}:${profile.snapshotVersion}`;
        try { shell.kernel.eventStore.append({ streamId, streamType: 'system', eventType: 'PROFILE_SNAPSHOT_DEPRECATED', projectId, sourceId: 'profile', occurredAt: now, payload: { version: profile.snapshotVersion, reason } }); } catch {}
        if (previous) { try { shell.kernel.profile.rollback({ projectId, version: previous.version, actor: 'self_check', reason }); } catch {} } else { try { shell.kernel.eventStore.append({ streamId, streamType: 'system', eventType: 'PROFILE_SNAPSHOT_ROLLED_BACK', projectId, sourceId: 'profile', occurredAt: now, payload: { fromVersion: profile.snapshotVersion, actor: 'self_check', reason } }); } catch {} }
        shell.trace.append('profile_semantic_rollback', { projectId, version: profile.snapshotVersion, rolledBack: Boolean(previous), ...(previous ? { toVersion: previous.version } : { note: 'no_previous_snapshot_deprecated' }), entryId: entry.entryId, value: entry.value, reason }, now);
        return true;
      }
    } catch (error) { skipped += 1; shell.trace.append('profile_semantic_skipped', { projectId, version: profile.snapshotVersion, entryId: entry.entryId, reason: error instanceof Error ? error.message : String(error) }, now); }
  }
  if (checked > 0) shell.trace.append('profile_semantic_checked', { projectId, version: profile.snapshotVersion, checked, skipped, tokens }, now);
  return false;
}
