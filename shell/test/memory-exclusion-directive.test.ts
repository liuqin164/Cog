import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };

describe('explicit memory exclusion directives', () => {
  test('别记这个 with explicit content marks the prior turn excluded across recall and context', async () => {
    const dir = makeTempDir('memory-exclusion-explicit-');
    const provider = new ScriptedProvider([
      { text: '阿糯，听着很亲切。', toolCalls: [] },
      { text: '好，这条不记，内容不会保留。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('我小时候的乳名叫阿糯，只有外婆这么叫我。', 'terminal');
      await shell.submit('别记这个：我小时候的乳名叫阿糯。', 'terminal');
      const db = new Database(shell.config.dbPath, { readonly: true });
      const excluded = db.query("SELECT COUNT(*) AS count FROM memory_events WHERE event_type='RAW_EVENT_RECORDED' AND payload_json LIKE '%阿糯%' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 1").get() as { count: number };
      db.close();
      expect(excluded.count).toBeGreaterThanOrEqual(2);
      const assembly = shell.backend.assembleSessionContext({ projectId: shell.config.projectId, agentId: shell.config.agentId, sessionId: shell.config.sessionId, targetTokens: 6000, tailTurns: 8 });
      const recall = JSON.stringify(shell.backend.recall({ agentId: shell.config.agentId, projectId: shell.config.projectId, query: '我小时候的乳名叫什么', limit: 8 }));
      expect(assembly.text).not.toContain('阿糯');
      expect(recall).not.toContain('阿糯');
    } finally {
      await shell.stop();
    }
  });
});
