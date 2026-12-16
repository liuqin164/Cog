import type { Goal, GoalBook } from 'cogmem';
export interface GoalAdvanceDecision { admitted: Array<{ id: string; text: string; source?: string }>; outcomes: Array<{ outcome: string }>; }
export interface GoalAdvanceResult { goalId: string; note: string; outcome: string; delivered: boolean; }
function stepsFor(goal: Goal): string[] {
  const parts = goal.objective.split(/[，,；;、]|\s+(?:然后|再|并|和)\s+|然后|接着|并且/u).map((part) => part.trim()).filter((part) => part.length >= 2);
  if (parts.length <= 1) return [ '明确下一步最小可执行动作', '完成核心内容并自检', goal.criteria ];
  const steps = parts.slice(0, 3);
  if (!steps.some((step) => step.includes(goal.criteria))) steps.push(goal.criteria);
  return steps.slice(0, 4);
}
export async function advanceActiveGoals(input: { goals: GoalBook; projectId: string; now: number; admit: (candidates: Array<{ id: string; text: string; reason: string; source?: string; urgent?: boolean; observedAt?: number }>) => Promise<GoalAdvanceDecision> }): Promise<GoalAdvanceResult[]> {
  const results: GoalAdvanceResult[] = [];
  const lastProgressAt = (goal: Goal): number => goal.progress.reduce((max, entry) => Math.max(max, entry.at), 0);
  for (const goal of input.goals.list(input.projectId).filter((entry) => entry.status === 'active').sort((a, b) => lastProgressAt(a) - lastProgressAt(b) || a.createdAt - b.createdAt)) {
    const planned = goal.progress.find((entry) => entry.note.startsWith('拆解计划：'));
    const steps = stepsFor(goal);
    if (!planned) {
      const plan = steps.map((step, index) => `${index + 1}) ${step}`).join('；');
      const text = `目标「${goal.objective}」拆解并排期：${plan}（按生命循环分轮推进）。`;
      const decision = await input.admit([{ id: `goal:plan:${goal.goalId}`, text, reason: '自主目标拆解与排期', source: `goal:${goal.goalId}`, urgent: false }]);
      const delivered = decision.admitted.some((candidate) => candidate.id === `goal:plan:${goal.goalId}`);
      const outcome = String(decision.outcomes.find((entry) => entry.outcome !== 'delivered')?.outcome ?? (delivered ? 'delivered' : 'suppressed'));
      if (delivered) input.goals.progress({ projectId: input.projectId, goalId: goal.goalId, note: `拆解计划：${plan}；排期：按生命循环推进`, now: input.now });
      results.push({ goalId: goal.goalId, note: text, outcome, delivered });
      continue;
    }
    const advanced = goal.progress.filter((entry) => entry.note.startsWith('推进第')).length;
    if (advanced >= steps.length) continue;
    const step = steps[advanced]!;
    const text = `推进目标「${goal.objective}」第 ${advanced + 1}/${steps.length} 步：${step}`;
    const decision = await input.admit([{ id: `goal:step:${goal.goalId}:${advanced + 1}`, text, reason: '自主目标推进', source: `goal:${goal.goalId}`, urgent: false }]);
    const delivered = decision.admitted.some((candidate) => candidate.id === `goal:step:${goal.goalId}:${advanced + 1}`);
    const outcome = String(decision.outcomes.find((entry) => entry.outcome !== 'delivered')?.outcome ?? (delivered ? 'delivered' : 'suppressed'));
    if (delivered) input.goals.progress({ projectId: input.projectId, goalId: goal.goalId, note: `推进第 ${advanced + 1}/${steps.length} 步：${step}`, now: input.now });
    results.push({ goalId: goal.goalId, note: text, outcome, delivered });
  }
  return results;
}
