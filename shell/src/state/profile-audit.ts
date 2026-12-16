import type { CompanionShell } from '../app.ts';
import type { ProfileCompileResult } from 'cogmem';
const MAX_SAMPLE = 2;
export async function auditProfileSemantics(shell: CompanionShell, profile: ProfileCompileResult, now: number): Promise<boolean> {
  const router = shell.modelRouter;
  if (!router || router.name === 'scripted' || profile.written <= 0 || !profile.snapshotVersion) return false;
  const projectId = profile.projectId; const entries = shell.kernel.profile.entries({ projectId }).filter((entry) => entry.compiledAt === profile.compiledAt).slice(0, MAX_SAMPLE);
  let checked = 0;
  for (const entry of entries) {
    const sources = entry.sourceRefs.map((ref) => (ref.eventId ? shell.kernel.eventStore.getEvent(ref.eventId) : undefined)).map((event) => String((event?.payload as { text?: unknown } | undefined)?.text ?? '')).filter(Boolean).slice(0, 2).join('\n---\n').slice(0, 1200);
    if (!sources) continue;
    try {
      checked += 1;
      const turn = await router.complete({ messages: [{ role: 'user', content: `来源原文：\n${sources}\n\n画像条目（${entry.ledger}/${entry.key}）：${entry.value}\n判断条目是否忠实于来源原文。允许同义改写、缩写和正确翻译（如 乌龙茶→oolong 合法；乌龙茶→black tea/红茶 错误）。只回答 JSON：{"ok":true|false,"reason":"简短理由"}` }], tools: [], systemPrompt: '你是记忆画像语义审查器。只判断条目是否忠实于来源原文；不确定时判 ok=true。只回答 JSON。', model: router.model, signal: AbortSignal.timeout(8_000) });
      const json = /\{[\s\S]*\}/u.exec(turn.text); if (!json) continue;
      const verdict = JSON.parse(json[0]) as { ok?: unknown; reason?: unknown };
      if (verdict.ok === false) {
        const reason = `semantic_mismatch:${entry.ledger}/${entry.key}:${String(verdict.reason ?? '')}`;
        const previous = shell.kernel.profile.versions(projectId).filter((snapshot) => snapshot.version < profile.snapshotVersion! && snapshot.status !== 'deprecated').sort((a, b) => b.version - a.version)[0];
        try { if (previous) shell.kernel.profile.rollback({ projectId, version: previous.version, actor: 'self_check', reason }); } catch {}
        shell.trace.append('profile_semantic_rollback', { projectId, version: profile.snapshotVersion, ...(previous ? { toVersion: previous.version } : {}), entryId: entry.entryId, value: entry.value, reason }, now);
        return true;
      }
    } catch {}
  }
  if (checked > 0) shell.trace.append('profile_semantic_checked', { projectId, version: profile.snapshotVersion, checked }, now);
  return false;
}
