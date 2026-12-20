import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  loadCogmemConfig,
  resolveCogmemConfigPath,
} from '../src/config/CogmemConfig.js';
import { createMemoryKernelFromConfig } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

test('loadCogmemConfig parses TOML and resolves paths relative to the config file', () => {
  const root = makeTempDir('cogmem-config-');
  const configPath = join(root, '.cogmem', 'config.toml');
  mkdirSync(join(root, '.cogmem'), { recursive: true });
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    'vector_backend = "sqlite-vec"',
    '',
    '[paths]',
    'snapshots_dir = "snapshots"',
    '',
    '[embedding]',
    'provider = "openai_compatible"',
    'base_url = "http://localhost:11434/v1"',
    'model = "nomic-embed-text"',
    '',
    '[memory_model]',
    'provider = "openai_compatible"',
    'base_url = "http://localhost:11434/v1"',
    'model = "qwen2.5:3b"',
    'api_key = "${COGMEM_TEST_API_KEY}"',
    '',
    '[governance]',
    'pii_redact_email = true',
    'pii_redact_phone = false',
    'pii_redact_ssn = true',
    'encryption = false',
    '',
    '[dream]',
    'sediment_distillation = true',
  ].join('\n'));

  const loaded = loadCogmemConfig({
    configPath,
    env: { COGMEM_TEST_API_KEY: 'test-secret' },
  });

  expect(loaded.configPath).toBe(configPath);
  expect(loaded.homeDir).toBe(join(root, '.cogmem'));
  expect(loaded.options.dbPath).toBe(join(root, '.cogmem', 'memory.db'));
  expect(loaded.options.redactionPolicy).toEqual({ email: true, phone: false, ssn: true });
  expect(loaded.options.sedimentDistillation).toBe(true);
  expect(loaded.paths.snapshotsDir).toBe(join(root, '.cogmem', 'snapshots'));
  expect(loaded.modelRegistry.getRoleConfig('memory').apiKey).toBe('test-secret');
  expect(loaded.diagnostics).toEqual([]);
});

test('loadCogmemConfig maps vector_dimension to kernel options only', () => {
  const root = makeTempDir('cogmem-vector-dimension-');
  const configPath = join(root, '.cogmem', 'config.toml');
  mkdirSync(join(root, '.cogmem'), { recursive: true });
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    'vector_backend = "sqlite-vec"',
    'vector_dimension = 4096',
  ].join('\n'));

  const loaded = loadCogmemConfig({ configPath, env: {} });

  expect(loaded.options.vectorDimension).toBe(4096);
  expect(loaded.diagnostics).toContainEqual(expect.objectContaining({
    severity: 'warning',
    code: 'high_vector_dimension',
  }));
});

test('loadCogmemConfig rejects invalid vector dimensions without imposing a hard upper bound', () => {
  const root = makeTempDir('cogmem-invalid-vector-dimension-');
  const configPath = join(root, 'config.toml');
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    'vector_dimension = 0',
  ].join('\n'));

  const loaded = loadCogmemConfig({ configPath, env: {} });

  expect(loaded.options.vectorDimension).toBeUndefined();
  expect(loaded.diagnostics).toContainEqual(expect.objectContaining({
    severity: 'error',
    code: 'invalid_vector_dimension',
  }));
});

test('loadCogmemConfig rejects partially numeric vector dimensions', () => {
  const root = makeTempDir('cogmem-partial-vector-dimension-');
  const configPath = join(root, 'config.toml');
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    'vector_dimension = "4096px"',
  ].join('\n'));

  const loaded = loadCogmemConfig({ configPath, env: {} });

  expect(loaded.options.vectorDimension).toBeUndefined();
  expect(loaded.diagnostics).toContainEqual(expect.objectContaining({
    severity: 'error',
    code: 'invalid_vector_dimension',
  }));
});

test('resolveCogmemConfigPath prefers TOML configs and ignores legacy env files', () => {
  const root = makeTempDir('cogmem-discovery-');
  const nested = join(root, 'packages', 'demo');
  const home = join(root, 'home');
  const emptyHome = join(root, 'empty-home');
  mkdirSync(join(nested, '.cogmem'), { recursive: true });
  mkdirSync(join(home, '.cogmem'), { recursive: true });
  mkdirSync(join(emptyHome, '.cogmem'), { recursive: true });
  writeFileSync(join(nested, '.cogmem', 'config.toml'), '[core]\ndb_path = "project.db"\n');
  writeFileSync(join(home, '.cogmem', 'config.toml'), '[core]\ndb_path = "global.db"\n');
  writeFileSync(join(root, '.cogmem.env'), 'COGMEM_DB=legacy.db\n');
  // Note: we do NOT create a config in emptyHome/.cogmem

  const projectConfig = join(nested, '.cogmem', 'config.toml');
  const emptyConfig = join(emptyHome, '.cogmem', 'config.toml');

  // Project config takes precedence over any global config
  expect(resolveCogmemConfigPath({ cwd: nested, env: { HOME: home } })).toEqual({
    kind: 'toml',
    path: projectConfig,
  });

  // Root has no project config; global config resolution depends on environment.
  // In environments with a real ~/.cogmem/config.toml, that will be found by findUp.
  // We only assert it's a toml config (not missing) and not the legacy env file.
  const rootResult = resolveCogmemConfigPath({ cwd: root, env: { HOME: home } });
  expect(rootResult.kind).toBe('toml');
  expect(rootResult.path).toContain('.cogmem/config.toml');
  expect(rootResult.path).not.toContain('.cogmem.env');

  // An isolated HOME with no config must stay missing; don't make this test depend
  // on whether the machine running it has its own global Cogmem config.
  const emptyResult = resolveCogmemConfigPath({ cwd: root, env: { HOME: emptyHome } });
  expect(emptyResult).toEqual({ kind: 'missing', path: emptyConfig });
});

test('resolveCogmemConfigPath honours COGMEM_CONFIG before project and global discovery (#277)', () => {
  const root = makeTempDir('cogmem-env-config-');
  const home = join(root, 'home');
  const nested = join(root, 'packages', 'demo');
  const companionConfig = join(root, 'companion', 'cogmem-cli.toml');
  mkdirSync(join(nested, '.cogmem'), { recursive: true });
  mkdirSync(join(home, '.cogmem'), { recursive: true });
  mkdirSync(join(root, 'companion'), { recursive: true });
  writeFileSync(join(nested, '.cogmem', 'config.toml'), '[core]\ndb_path = "project.db"\n');
  writeFileSync(join(home, '.cogmem', 'config.toml'), '[core]\ndb_path = "global.db"\n');
  writeFileSync(companionConfig, '[core]\ndb_path = "memory.sqlite"\n');

  const env = { HOME: home, COGMEM_CONFIG: companionConfig };
  expect(resolveCogmemConfigPath({ cwd: nested, env })).toEqual({ kind: 'toml', path: companionConfig });
  expect(loadCogmemConfig({ cwd: nested, env }).options.dbPath).toBe(join(root, 'companion', 'memory.sqlite'));

  // An env path that is not a file is a named miss, not a silent fall-through to another database.
  expect(resolveCogmemConfigPath({ cwd: nested, env: { ...env, COGMEM_CONFIG: join(root, 'missing.toml') } })).toEqual({
    kind: 'missing',
    path: join(root, 'missing.toml'),
  });
});

test('loadCogmemConfig builds model registry directly from TOML', () => {
  const root = makeTempDir('cogmem-model-registry-');
  const configPath = join(root, 'config.toml');
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    '',
    '[embedding]',
    'provider = "openai_compatible"',
    'base_url = "http://localhost:11434/v1"',
    'model = "nomic-embed-text"',
    'api_key = "${EMBEDDING_KEY}"',
    '',
    '[memory_model]',
    'provider = "openai_compatible"',
    'base_url = "http://localhost:11434/v1"',
    'model = "qwen2.5:3b"',
    'api_key = "${MEMORY_KEY}"',
  ].join('\n'));
  const loaded = loadCogmemConfig({
    configPath,
    env: { EMBEDDING_KEY: 'embedding-secret', MEMORY_KEY: 'memory-secret' },
  });

  expect(loaded.modelRegistry.getRoleConfig('embedding')).toMatchObject({
    provider: 'openai_compatible',
    modelName: 'nomic-embed-text',
    apiKey: 'embedding-secret',
  });
  expect(loaded.modelRegistry.getRoleConfig('memory')).toMatchObject({
    provider: 'openai_compatible',
    modelName: 'qwen2.5:3b',
    apiKey: 'memory-secret',
  });
});

test('createMemoryKernelFromConfig ignores stale process env without mutating it', async () => {
  const root = makeTempDir('cogmem-kernel-default-env-');
  const configPath = join(root, '.cogmem', 'config.toml');
  mkdirSync(join(root, '.cogmem'), { recursive: true });
  writeFileSync(configPath, '[core]\ndb_path = "memory.db"\n');

  const previousProvider = process.env.AGENT_BRAIN_MODEL_EMBEDDING_PROVIDER;
  const previousMemoryProvider = process.env.AGENT_BRAIN_MODEL_MEMORY_PROVIDER;
  process.env.AGENT_BRAIN_MODEL_EMBEDDING_PROVIDER = 'openai_compatible';
  process.env.AGENT_BRAIN_MODEL_MEMORY_PROVIDER = 'anthropic';

  const kernel = createMemoryKernelFromConfig({ configPath });
  try {
    const neuron = await kernel.ingest({
      projectId: 'toml-only',
      content: 'TOML configuration must not read stale process env model settings.',
    });
    expect(neuron.content).toContain('TOML configuration');
    expect(process.env.AGENT_BRAIN_MODEL_EMBEDDING_PROVIDER).toBe('openai_compatible');
    expect(process.env.AGENT_BRAIN_MODEL_MEMORY_PROVIDER).toBe('anthropic');
  } finally {
    kernel.close();
    if (previousProvider === undefined) delete process.env.AGENT_BRAIN_MODEL_EMBEDDING_PROVIDER;
    else process.env.AGENT_BRAIN_MODEL_EMBEDDING_PROVIDER = previousProvider;
    if (previousMemoryProvider === undefined) delete process.env.AGENT_BRAIN_MODEL_MEMORY_PROVIDER;
    else process.env.AGENT_BRAIN_MODEL_MEMORY_PROVIDER = previousMemoryProvider;
  }
});

test('loadCogmemConfig does not expose env projection output', () => {
  const root = makeTempDir('cogmem-no-env-projection-');
  const configPath = join(root, 'config.toml');
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    '',
    '[embedding]',
    'provider = "openai_compatible"',
    'model = "nomic-embed-text"',
    '',
    '[memory_model]',
    'provider = "rule_only"',
    'model = "rule_only"',
  ].join('\n'));
  const loaded = loadCogmemConfig({ configPath, env: {} });

  expect('env' in loaded).toBe(false);
});

test('loadCogmemConfig reports invalid model providers', () => {
  const root = makeTempDir('cogmem-invalid-provider-');
  const configPath = join(root, 'config.toml');
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    '',
    '[embedding]',
    'provider = "anthropic"',
    'model = "nomic-embed-text"',
  ].join('\n'));

  const loaded = loadCogmemConfig({ configPath, env: {} });

  expect(loaded.diagnostics).toContainEqual(expect.objectContaining({
    severity: 'error',
    code: 'invalid_model_provider',
  }));
});

test('createMemoryKernelFromConfig opens the TOML configured database', () => {
  const root = makeTempDir('cogmem-kernel-config-');
  const configPath = join(root, '.cogmem', 'config.toml');
  const dbPath = join(root, '.cogmem', 'memory.db');
  mkdirSync(join(root, '.cogmem'), { recursive: true });
  writeFileSync(configPath, [
    '[core]',
    'db_path = "memory.db"',
    'vector_backend = "sqlite-vec"',
  ].join('\n'));

  const kernel = createMemoryKernelFromConfig({ configPath });

  expect(kernel.getHealthStatus().dbPath).toBe(dbPath);
  kernel.close();
});

test('the config source matrix is explicit, project, global, companion', () => {
  const root = makeTempDir('cogmem-config-matrix-');
  const home = join(root, 'home');
  const project = join(root, 'project');
  const companionDir = join(home, '.cogmem', 'companion');
  const explicit = join(root, 'explicit.toml');
  const envConfig = join(root, 'env.toml');
  const projectConfig = join(project, '.cogmem', 'config.toml');
  const globalConfig = join(home, '.cogmem', 'config.toml');
  const companionConfig = join(companionDir, 'cogmem-cli.toml');
  mkdirSync(dirname(projectConfig), { recursive: true });
  mkdirSync(dirname(globalConfig), { recursive: true });
  mkdirSync(companionDir, { recursive: true });
  writeFileSync(explicit, '[core]\ndb_path = "explicit.db"\n');
  writeFileSync(envConfig, '[core]\ndb_path = "env.db"\n');
  writeFileSync(projectConfig, '[core]\ndb_path = "project.db"\n');
  writeFileSync(globalConfig, '[core]\ndb_path = "global.db"\n');
  writeFileSync(companionConfig, '[core]\ndb_path = "companion.db"\n');
  writeFileSync(join(companionDir, 'install.json'), JSON.stringify({
    schema: 1,
    done: [],
    choices: { dataDir: companionDir },
    updatedAt: 0,
  }));
  const env = { HOME: home };

  expect(resolveCogmemConfigPath({ cwd: project, env: { ...env, COGMEM_CONFIG: envConfig } }).path).toBe(envConfig);
  expect(resolveCogmemConfigPath({ cwd: project, env, configPath: explicit }).path).toBe(explicit);
  expect(resolveCogmemConfigPath({ cwd: project, env }).path).toBe(projectConfig);

  rmSync(projectConfig);
  expect(resolveCogmemConfigPath({ cwd: project, env }).path).toBe(globalConfig);

  rmSync(globalConfig);
  expect(resolveCogmemConfigPath({ cwd: project, env }).path).toBe(companionConfig);
});

