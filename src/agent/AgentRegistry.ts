import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultCogmemHome, findUp, resolveWorkspaceRoot } from '../config/CogmemConfig.js';
export interface RegisteredAgent {
  hostId: string;
  projectId?: string;
}
export interface AgentRegistry {
  list(): RegisteredAgent[];
}
export function createAgentRegistry(agents: RegisteredAgent[]): AgentRegistry {
  const ordered: RegisteredAgent[] = [...agents];
  return {
    list: () => [...ordered],
  };
}
export function parseAgentRegistry(raw: unknown): RegisteredAgent[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('agents file must be an object with an "agents" array');
  }
  const list = (raw as { agents?: unknown }).agents;
  if (!Array.isArray(list)) {
    throw new Error('agents file must contain an "agents" array');
  }
  const agents: RegisteredAgent[] = [];
  const hostIds = new Set<string>();
  for (const [index, entry] of list.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`agents[${index}] must be an object`);
    }
    const record = entry as Record<string, unknown>;
    const hostId = typeof record.hostId === 'string' ? record.hostId.trim() : '';
    if (!hostId) throw new Error(`agents[${index}].hostId must be a non-empty string`);
    if (hostIds.has(hostId)) throw new Error(`duplicate agent hostId: ${hostId}`);
    hostIds.add(hostId);
    const projectId = typeof record.projectId === 'string' && record.projectId.trim() ? record.projectId : undefined;
    agents.push({ hostId, projectId });
  }
  return agents;
}
export function loadAgentRegistry(path: string): AgentRegistry | undefined {
  const agents = loadRegisteredAgents(path);
  return agents === undefined ? undefined : createAgentRegistry(agents);
}
export function loadRegisteredAgents(path: string): RegisteredAgent[] | undefined {
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`agents file is not valid JSON: ${path}`);
  }
  return parseAgentRegistry(parsed);
}
export function defaultAgentRegistryPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(defaultCogmemHome(env), 'agents.json');
}
export interface AgentRegistryLookup {
  path?: string;
  explicit: boolean;
}
export function resolveAgentRegistryPath(
  options: { explicit?: string; configPath?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): AgentRegistryLookup {
  const env = options.env ?? process.env;
  const explicit = options.explicit?.trim();
  if (explicit) {
    const named = resolve(explicit);
    if (!existsSync(named)) {
      throw new Error(`agent_registry_not_found: ${named} was named but does not exist. A roster that cannot be read is not the single-agent case.`);
    }
    return { path: named, explicit: true };
  }
  const workspaceRegistry = join(resolveWorkspaceRoot({ cwd: options.cwd, configPath: options.configPath, env }), '.cogmem', 'agents.json');
  if (existsSync(workspaceRegistry)) return { path: workspaceRegistry, explicit: false };
  const inTree = findUp(options.cwd ?? process.cwd(), join('.cogmem', 'agents.json'));
  if (inTree) return { path: inTree, explicit: false };
  const homeRegistry = defaultAgentRegistryPath(env);
  if (existsSync(homeRegistry)) return { path: homeRegistry, explicit: false };
  return { explicit: false };
}
