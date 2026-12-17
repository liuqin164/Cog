import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

describe('channel and plugin configuration errors stay readable', () => {
  test('malformed telegram channel config degrades to an error state without stack text', async () => {
    const dir = makeTempDir('bad-telegram-config-');
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'telegram-channel.json'), '{"ownerId":', 'utf8');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dream: NO_DREAM,
      plugins: ['builtin:telegram-channel'],
    });
    await shell.start();
    try {
      const card = shell.channelRegistry.list().find((entry) => entry.id === 'telegram')!;
      expect(card.state).toBe('error');
      expect(card.detail).toContain(`invalid_telegram_config: ${join(dataDir, 'telegram-channel.json')}`);
      expect(card.detail).not.toContain('\n    at ');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('unknown channel actions return unknown_channel without throwing', async () => {
    const dir = makeTempDir('unknown-channel-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      expect(shell.channelRegistry.begin('missing')).toEqual({ ok: false, error: 'unknown_channel' });
      expect(shell.channelRegistry.start('missing', 'ref')).toEqual({ ok: false, error: 'unknown_channel' });
      expect(shell.channelRegistry.disconnect('missing')).toEqual({ ok: false, error: 'unknown_channel' });
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a missing plugin directory is a failed load result, not a startup crash', async () => {
    const dir = makeTempDir('missing-plugin-dir-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dream: NO_DREAM,
      plugins: ['./plugins'],
    });
    await shell.start();
    try {
      const failed = shell.pluginResults.find((entry) => entry.spec === './plugins');
      expect(failed?.status).toBe('failed');
      expect(failed?.reason).toContain('plugin_not_found');
      expect(failed?.reason).not.toContain('\n    at ');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('malformed plugins.json fails the CLI with a readable prefix and no stack', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const dir = makeTempDir('bad-plugins-cli-');
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'plugins.json'), '{"plugins":', 'utf8');
    const result = spawnSync(process.execPath, ['run', cli, 'start', '--data', dataDir, '--no-terminal', '--no-http'], {
      env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('invalid_plugins_config:');
    expect(result.stderr).not.toContain('\n    at ');
  });
});
