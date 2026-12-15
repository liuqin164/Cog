import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';
import { decodeDataUrl, storeAttachment, validateAttachment } from '../src/channels/multimodal.ts';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nAAAAABJRU5ErkJggg==';
const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
describe('multimodal attachments', () => {
  test('valid image stores a reference without embedding bytes or path', () => {
    const dir = makeTempDir('mm-store-');
    const decoded = decodeDataUrl(`data:image/png;base64,${PNG}`)!;
    const stored = storeAttachment(dir, { kind: 'image', mime: decoded.mime, bytes: decoded.bytes });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.attachment.ref.startsWith('attachment:')).toBe(true);
    expect(existsSync(join(dir, 'attachments', `${stored.attachment.id}.png`))).toBe(true);
    expect(stored.attachment.ref).not.toContain(dir);
  });
  test('rejects corrupt, oversized, unsupported and untranscribed audio', () => {
    const dir = makeTempDir('mm-reject-');
    expect(validateAttachment({ kind: 'image', bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) })).toEqual({ ok: false, error: 'unsupported_or_corrupt_image' });
    expect(validateAttachment({ kind: 'image', bytes: new Uint8Array(5 * 1024 * 1024 + 1) })).toEqual({ ok: false, error: 'image_too_large' });
    expect(validateAttachment({ kind: 'voice', bytes: new Uint8Array([1, 2, 3]) })).toEqual({ ok: false, error: 'voice_transcription_unavailable' });
    const stored = storeAttachment(dir, { kind: 'voice', bytes: new Uint8Array([1, 2, 3]) });
    expect(stored.ok).toBe(false);
  });
  test('image turn enters context with honest vision policy and ledger reference', async () => {
    const dir = makeTempDir('mm-shell-');
    const provider = new ScriptedProvider([{ text: '我看不了图片像素，只按你的文字记下。', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { plugins: ['builtin:web-channel'], dream: NO_DREAM });
    await shell.start();
    try {
      const decoded = decodeDataUrl(`data:image/png;base64,${PNG}`)!;
      await shell.submitWithAttachments('图里是红色三角形和 HELLO', [{ kind: 'image', mime: decoded.mime, bytes: decoded.bytes }], 'web');
      const prompt = JSON.stringify(provider.calls[0]);
      expect(prompt).toContain('不能直接读取图片像素');
      expect(prompt).toContain('attachment:');
      const row = shell.kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE event_type='RAW_EVENT_RECORDED' AND role='user' AND project_id=? ORDER BY global_seq DESC LIMIT 1").get(shell.config.projectId) as { payload_json: string };
      expect(row.payload_json).toContain('attachment:');
      expect(row.payload_json).toContain('红色三角形');
      expect(row.payload_json).not.toContain(PNG.slice(0, 20));
      expect(row.payload_json).not.toContain(dir);
    } finally { await shell.stop(); }
  });
});
