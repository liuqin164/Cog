import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChannelContract, createMemoryKernel, GoalBook, ensureObservatoryPairingCode, KernelAgentMemoryBackend, ModelRegistry, type ChannelSession, type EmbeddingProvider, type MemoryKernel, type ModelRoleConfig, type ModelRoleName, type ModelTextUsage, type Occasion, type SessionContextAssembly, type SurfacingSource } from 'cogmem';
import { LifeLoop } from './life-loop.ts'; import { storeAttachment, attachmentMarker, attachmentPolicyBlock, type AttachmentInput, type StoredAttachment } from './channels/multimodal.ts';
import { EmotionStore } from './emotion.ts';
import { PetStore, type PetEventKind } from './pet.ts';
import { ProactivityFilter } from './proactivity.ts';
import { defaultShellConfig, persistProactivityLevel, persistRunBudgetEnabled, previousSessionLaneId, sessionLaneId, type ShellConfig } from './config.ts';
import { parseApprovalSwitch, persistApprovalMode, requiresCommandApproval, type ApprovalMode } from './approvals.ts';
import { ensurePluginDocs, ensureWorkspaceDirectory } from './workspace.ts';
import { StateMachine } from './state/machine.ts';
import { CheckpointStore, type InFlightToolCall } from './state/checkpoint.ts';
import { ShellStateLedger } from './state/state-ledger.ts';
import { ProcessLock } from './process-lock.ts';
import { TraceLog } from './trace.ts';
import { PluginHost, type NativePlugin } from './plugins/host.ts';
import { clockPlugin, ClockService } from './plugins/clock.ts';
import { providedModelPlugin } from './plugins/mg-provider.ts';
import { ModelRouter, modelRouterPlugin, routeLine } from './model/router.ts';
import { BUILTIN_ROUTE_NAME, RouteStore, redactUrl, type ModelRoute } from './model/routes.ts';
import type { ContextLaneUsage } from './model/capability.ts';
import { cagePlugin, RunCage, type CageTier } from './plugins/cage.ts';
import { builtinToolsPlugin, type BuiltinToolsConfig } from './plugins/builtin-tools.ts';
import { coreCommandFor, availableCoreCommand, unknownCommandReply, type CommandHost, type CommandReply } from './commands.ts';
import { proposalPlugin } from './plugins/proposal.ts';
import { credentialPlugin } from './plugins/credential.ts';
import { askPlugin } from './plugins/ask.ts';
import { CommandProposals, isProposableCommand, type CommandProposal } from './proposals.ts';
import { CredentialService, type CredentialSubmission } from './credentials.ts';
import { capturePlugin, hasMemoryExclusions, type CaptureService } from './plugins/capture.ts';
import { CREDENTIAL_REFUSAL_TEXT, hasCredentialMaterial, isCredentialQuestion } from './plugins/credential-vault.ts';
import { sessionContextPlugin } from './plugins/session-context.ts';
import { assignmentPlugin } from './plugins/assignment.ts';
import { memoryToolPlugin, type MemoryToolConfig } from './plugins/memory-tool.ts';
import { soulEditPlugin } from './plugins/soul-edit.ts';
import { settingsView, type SettingEntry } from './settings.ts';
import { PluginProposals, pluginWorkspaceDir, selfInstallPlugin } from './plugins/self-install.ts';
import { dreamPlugin } from './plugins/dream.ts';
import { emergencePlugin } from './plugins/emergence.ts';
import { terminalPlugin, TerminalChannel, type ShellControl } from './channels/terminal.ts';
import { webChannelPlugin } from './channels/web.ts';
import { browserPlugin, readBrowserConfig, writeBrowserConfig, BROWSER_BACKENDS } from './plugins/browser.ts';
import { cleanDelegateText, acpPlugin, readAcpConfig } from './plugins/acp.ts';
import { acpTaskPanelFace } from './acp-panel.ts';
import { AcpApprovalLedger, formatAcpExecutionScope, isAcpMemoryInjectionMode, type AcpApprovalRecord } from './acp-approval.ts';
import { AcpTaskLedger, formatAcpTaskRecord } from './acp-tasks.ts';
import { telegramChannelPlugin } from './channels/telegram.ts';
import { ChannelRegistry } from './channels/registry.ts';
import { isOfficialPluginSpec } from './plugins/registry.ts';
import { AgentRuntime, type ModelProvider, type RunSummary } from './state/agent-loop.ts';
import type { ToolOutputAccount } from './state/context-budget.ts';
import { laneAssemblyView, type ContextMetrics } from './state/session-lanes.ts';
import { startKernelHttpFace, type HttpFaceHandle } from './kernel-host.ts';
import { companionAvatar, readCompanionName } from './companion-name.ts';
import { AttachServer, defaultSocketPath, type AttachShell } from './attach/server.ts';
import { loadNativePlugins, type PluginLoadResult } from './plugins/load.ts';
import { UpgradeAdmin } from './upgrade/admin.ts';
import type { StageUpgradeInput, StagedTree } from './upgrade/stage.ts';
import type { SpawnSupervisorResult } from './upgrade/spawn.ts';
import type { UpgradeOutcome, UpgradeRequest } from './upgrade/records.ts';
import type { PresenceReport, StatusState, WorkState } from './tui/view.ts';
import type { EmbeddingStatus } from './embedding/model.ts';
import { createEmbeddingProvider, resolveEmbeddingDimensions, type ShellEmbeddingProvider } from './embedding/provider.ts';
import { ContextLanes } from './context-lanes.ts';
import { PluginsAdmin } from './plugins-admin.ts';
import { RunLoop, type RunLane } from './run-loop.ts';
import { ProgressWatchdog } from './progress-watchdog.ts';
import { ProposalsHandlers } from './proposals-handlers.ts';
import { SovereigntyCommands } from './sovereignty.ts';
import { StatusFace } from './status-face.ts';
import { ResidentTick } from './resident-tick.ts';
import { SelfCare } from './self-care.ts';
const SHUTDOWN_RUN_TIMEOUT_MS = 10_000;
export interface CompanionShellOptions {
  config?: Partial<ShellConfig>;
  modelProvider?: ModelProvider;
  modelRegistry?: ModelRegistry;
  embeddingProvider?: EmbeddingProvider;
  embedding?: boolean;
  now?: () => number;
  tick?: boolean;
  onAlarm?: (error: Error) => void;
  terminalInput?: NodeJS.ReadableStream;
  terminalOutput?: NodeJS.WritableStream;
  upgradeSpawner?: (request: UpgradeRequest, requestPath: string) => Promise<SpawnSupervisorResult>;
  stageUpgrade?: (input: StageUpgradeInput) => StagedTree;
  restartResident?: () => void | Promise<void>;
}
export interface DefaultPluginConfig {
  builtin: BuiltinToolsConfig;
  memory: MemoryToolConfig;
  selfInstall: Parameters<typeof selfInstallPlugin>[0];
  workspace?: string;
  now?: () => number;
}
export interface DefaultPluginEntry {
  plugin: NativePlugin;
  hostConfig?: unknown;
}
export function defaultPlugins(config: DefaultPluginConfig): DefaultPluginEntry[] {
  return [
    { plugin: builtinToolsPlugin(), hostConfig: config.builtin },
    { plugin: proposalPlugin() },
    { plugin: credentialPlugin() },
    { plugin: askPlugin() },
    { plugin: assignmentPlugin() },
    { plugin: memoryToolPlugin(config.memory) },
    { plugin: soulEditPlugin() },
    { plugin: selfInstallPlugin(config.selfInstall) },
    ...(readBrowserConfig(String(config.builtin.dataDir ?? '')).backend === 'none' ? [] : [{ plugin: browserPlugin({ dataDir: String(config.builtin.dataDir ?? ''), now: (config as { now?: () => number }).now ?? (() => Date.now()) }) }]),
    ...(Object.keys(readAcpConfig(String(config.builtin.dataDir ?? '')).agents).length === 0 ? [] : [{ plugin: acpPlugin({ dataDir: String(config.builtin.dataDir ?? ''), workspace: config.workspace, kernel: config.builtin.kernel, projectId: config.builtin.projectId, agentId: config.memory.agentId, now: config.now }) }]),
  ];
}
class ShellModelRegistry extends ModelRegistry {
  embeddingReady = false;
  routeTarget?: () => ModelRoute | undefined;
  override getRoleConfig(role: ModelRoleName): ModelRoleConfig {
    const config = super.getRoleConfig(role);
    if (role === 'embedding') {
      return this.embeddingReady ? config : { ...config, provider: 'deterministic_local', modelName: 'deterministic_local' };
    }
    const route = this.routeTarget?.();
    return route
      ? { ...config, provider: 'openai_compatible', baseUrl: route.baseUrl, apiKey: route.apiKey, modelName: route.model }
      : config;
  }
}
function isLoopbackEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.replace(/^\[|\]$/gu, '');
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}
export class CompanionShell implements ShellControl, AttachShell {
  readonly config: ShellConfig;
  readonly trace: TraceLog;
  readonly machine: StateMachine;
  readonly host: PluginHost;
  readonly kernel: MemoryKernel;
  readonly backend: KernelAgentMemoryBackend;
  readonly lock: ProcessLock;
  readonly proposals: CommandProposals;
  readonly credentials: CredentialService;
  readonly channelRegistry: ChannelRegistry;
  readonly sovereignty: SovereigntyCommands;
  readonly proposalsHandlers: ProposalsHandlers;
  readonly pluginsAdmin: PluginsAdmin;
  readonly pluginProposals: PluginProposals;
  readonly acpApprovals: AcpApprovalLedger;
  readonly acpTasks: AcpTaskLedger;
  readonly upgradeAdmin: UpgradeAdmin;
  readonly statusFace: StatusFace;
  readonly selfCare: SelfCare;
  readonly emotion: EmotionStore;
  readonly pet: PetStore;
  readonly contextLanes: ContextLanes;
  readonly runLoop: RunLoop;
  readonly progressWatchdog: ProgressWatchdog;
  readonly residentTick: ResidentTick;
  readonly proactivity: ProactivityFilter;
  readonly lifeLoop: LifeLoop;
  runtime?: AgentRuntime;
  cage?: RunCage;
  clock?: ClockService;
  dream?: { integrate(...args: [string, string, number?]): Promise<{ localDate: string; eventCount: number; candidateCount: number; sourceRefs: unknown[]; summary: string; memoryModelUsed?: boolean; memoryModelDegraded?: string; kernelNightRan?: boolean; kernelNightFailed?: boolean; kernelNightSkippedReason?: string; processedEpisodeCount?: number }> };
  emergence?: {
    hasDue?(now?: number): boolean;
    decide(now?: number): {
      candidates: Array<{
        id: string;
        text: string;
        reason: string;
        source?: SurfacingSource;
        sensitivity?: 'daily' | 'private' | 'high';
        confidence?: number;
        freshness?: { observedAt: number; ageMs: number; expiresAt: number | null; expired: boolean };
        observedAt?: number;
        sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>;
      }>;
      suppressed: unknown[];
    };
  };
  private http?: HttpFaceHandle;
  private terminal?: TerminalChannel;
  private readonly channelContract: ChannelContract;
  private readonly terminalSession: ChannelSession;
  attach?: AttachServer;
  modelLabel = 'unknown';
  startupPairingCode?: string;
  modelRouter?: ModelRouter;
  contextTokenEstimate = 0;
  lastContextUsage?: ContextLaneUsage;
  private lastToolOutput?: ToolOutputAccount;
  lastLaneAssembly?: SessionContextAssembly;
  private contextAssemblyFailures = 0;
  private contextAssemblyConsecutive = 0;
  private contextAssemblyLastFailure?: { at: number; message: string };
  lastContextMetrics?: ContextMetrics;
  private drillsSinceAssembly = 0;
  compiledThroughEventId?: string;
  workLabel = '';
  private goalBookStore?: GoalBook;
  private goalSelectedId?: string;
  private pendingTentativeText?: string;
  askedQuestionKeys = new Set<string>(); pendingGoalProgressNote?: string; taskChecklist?: { steps: Array<{ label: string; done: boolean }> }; currentAttachments: StoredAttachment[] = [];
  private pendingComplete?: { ids: string[]; contents: string[] };
  private pendingTransfer?: { dueText: string; commitmentId: string };
  private pendingCancel?: { ids: string[]; contents: string[] };
  private pendingCancelConfirm?: { id: string; content: string };
  runTurns = 0;
  runTokens = 0;
  runTier: CageTier = 'autonomous';
  runLane: RunLane = 'work';
  currentRunUserText = '';
  currentChannel = 'terminal';
  promptCache?: { hit: number; miss: number; percent: number };
  runStartedAt?: number;
  interrupted?: { runId: string; text: string; chars: number };
  lastUpgrade?: UpgradeOutcome;
  memoryWarned = false;
  dailyNotifiedDay?: string;
  private nightSpent = 0;
  private nightCap = 0;
  private nightDay?: string;
  private nightStartTokens = 0;
  private dreamModelActive = false;
  private episodeStartSpent = 0;
  private episodeCap = 0;
  private episodeId?: string;
  pendingQuestion?: { text: string; contextRef?: string };
  hideAssignmentContext = false;
  private readonly cliConfigPath: string;
  private readonly checkpoint: CheckpointStore;
  private tickTimer?: ReturnType<typeof setInterval>;
  private started = false;
  readonly now: () => number;
  private readonly baseSessionId: string;
  private runSessionId?: string;
  readonly pluginResults: PluginLoadResult[] = [];
  private readonly embedding?: ShellEmbeddingProvider;
  private readonly embeddingProvider?: EmbeddingProvider;
  private readonly shellRegistry?: ShellModelRegistry;
  readonly modelRegistry: ModelRegistry;
  readonly stateLedger: ShellStateLedger;
  memoryModelFailed = false;
  formatLocalTime(at: number): string {
    const formatted = new Intl.DateTimeFormat('sv-SE', { timeZone: this.config.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    return `${formatted}（${this.config.timeZone}）`;
  }
  private localEndOfDay(date: string): number | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
    if (!match) return undefined;
    const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return undefined;
    const base = Date.UTC(year, month - 1, day, 23, 59, 59);
    const format = new Intl.DateTimeFormat('en-US', { timeZone: this.config.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    let target = base;
    for (let step = 0; step < 3; step += 1) {
      const parts = Object.fromEntries(format.formatToParts(new Date(target)).map((part) => [part.type, part.value]));
      const seen = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
      const delta = base - seen;
      if (delta === 0) break;
      target += delta;
    }
    return target;
  }
  get sessionId(): string {
    return this.runSessionId ?? sessionLaneId(this.baseSessionId, this.now(), this.config.timeZone);
  }
  pinRunSession(): string {
    this.runSessionId = sessionLaneId(this.baseSessionId, this.now(), this.config.timeZone);
    return this.runSessionId;
  }
  releaseRunSession(): void {
    this.runSessionId = undefined;
  }
  noteMemoryModel(state: 'reachable' | 'unreachable' | 'degraded', reason?: string, at = this.now()): void {
    const previous = this.machine.runtime.memoryModel;
    this.memoryModelFailed = state !== 'reachable';
    const pendingBackfill = state !== 'reachable' || (previous?.pendingBackfill === true && this.dreamBacklogEpisodes() > 0);
    if (previous?.state === state && previous.reason === reason && previous.pendingBackfill === pendingBackfill) return;
    if (!previous && state === 'reachable') return;
    const since = state === 'reachable' && pendingBackfill ? previous?.since ?? at : at;
    this.machine.updateRuntime({ memoryModel: { state, ...(reason ? { reason } : {}), since, pendingBackfill } });
    this.trace.append('memory_model_state', { state, reason, previous: previous?.state, pendingBackfill });
  }
  private dreamBacklogEpisodes(): number {
    const status = this.kernel.getEpisodeDreamStatus(this.config.projectId);
    return status.pending + status.retryScheduled + status.failedRetryable;
  }
  clearBackfilledMemoryModel(at = this.now()): void {
    const previous = this.machine.runtime.memoryModel;
    if (previous?.pendingBackfill !== true || this.dreamBacklogEpisodes() > 0) return;
    this.machine.updateRuntime({ memoryModel: { ...previous, pendingBackfill: false } });
    this.trace.append('memory_model_state', { state: previous.state, reason: previous.reason, previous: previous.state, pendingBackfill: false });
  }
  private embeddingReadyAllowed = false;
  constructor(readonly options: CompanionShellOptions = {}) {
    this.config = defaultShellConfig(options.config);
    this.now = options.now ?? Date.now;
    this.baseSessionId = this.config.sessionId;
    Object.defineProperty(this.config, 'sessionId', {
      enumerable: true,
      configurable: true,
      get: () => this.sessionId,
    });
    this.trace = new TraceLog(this.config.dataDir);
    this.cliConfigPath = join(this.config.dataDir, 'cogmem-cli.toml');
    this.writeCliConfig();
    this.lock = new ProcessLock(this.config.dataDir);
    const registry = options.modelRegistry ?? this.buildModelRegistry();
    this.modelRegistry = registry;
    this.shellRegistry = registry instanceof ShellModelRegistry ? registry : undefined;
    const embedding = options.embedding && !options.embeddingProvider
      ? createEmbeddingProvider(this.config.embedding, this.config.dataDir, (status) => this.onEmbeddingState(status))
      : undefined;
    const embeddingProvider = options.embeddingProvider ?? embedding;
    this.embeddingProvider = embeddingProvider;
    this.embedding = embedding;
    this.kernel = createMemoryKernel({
      dbPath: this.config.dbPath,
      projectTimeZone: this.config.timeZone,
      snapshotsDir: join(this.config.dataDir, 'snapshots'),
      exportsDir: join(this.config.dataDir, 'exports'),
      receiptsEnabled: this.config.receipts,
      modelRegistry: registry,
      ...(embeddingProvider ? { embeddingProvider } : {}),
    });
    this.channelContract = new ChannelContract(this.kernel.occasionScope);
    this.terminalSession = this.channelContract.register({
      channelId: 'terminal',
      occasion: 'private',
      accounts: [{ accountId: 'terminal-owner', role: 'owner' }],
      reachability: 'online',
      interruptibility: 'high',
    });
    this.backend = new KernelAgentMemoryBackend(this.kernel, {
      binding: this.terminalSession.binding,
      agentId: this.config.agentId,
    });
    this.stateLedger = new ShellStateLedger(this.backend, this.config.projectId);
    this.checkpoint = new CheckpointStore(this.config.dataDir, this.stateLedger);
    this.machine = new StateMachine({
      checkpoint: this.checkpoint,
      trace: this.trace,
      clock: this.now,
      onAlarm: (error) => {
        console.error(`[companion-shell] ALARM: ${error.message}; halting`);
        this.options.onAlarm?.(error);
      },
    });
    if (options.embeddingProvider && this.shellRegistry) this.shellRegistry.embeddingReady = true;
    this.backend.setWalAutoCheckpoint(256);
    this.host = new PluginHost({ trace: this.trace });
    this.host.seedService('stateMachine', this.machine);
    this.host.seedService('eventBus', this.host.bus);
    this.host.seedService('memory', this.backend);
    this.host.seedService('kernel', this.kernel);
    this.host.seedService('shell', this);
    this.host.seedService('commands', this.host.commands);
    this.host.seedService('trace', this.trace);
    this.sovereignty = new SovereigntyCommands(this);
    this.proposalsHandlers = new ProposalsHandlers(this);
    this.pluginsAdmin = new PluginsAdmin(this);
    this.pluginProposals = new PluginProposals({
      dataDir: this.config.dataDir,
      workspaceRoot: this.config.workspaceRoot,
      trace: this.trace,
      now: this.now,
      serviceExists: (name) => this.host.hasService(name) || [...this.host.plugins.values()].some((record) => record.provided.includes(name)),
      onChange: (proposal) => void this.host.bus.emit('companion_command_proposal', { proposal }),
    });
    this.acpApprovals = new AcpApprovalLedger(this.config.dataDir, this.now);
    this.acpTasks = new AcpTaskLedger(this.config.dataDir, this.now);
    try { this.acpTasks.reconcile(); } catch {}
    this.upgradeAdmin = new UpgradeAdmin(this);
    this.selfCare = new SelfCare(this);
    this.emotion = new EmotionStore(this.config.dataDir);
    this.pet = new PetStore({ dataDir: this.config.dataDir, timeZone: this.config.timeZone, enabled: () => this.config.petMode });
    this.statusFace = new StatusFace(this);
    this.contextLanes = new ContextLanes(this);
    this.runLoop = new RunLoop(this);
    this.progressWatchdog = new ProgressWatchdog(this);
    this.residentTick = new ResidentTick(this);
    this.lifeLoop = new LifeLoop(this);
    this.proactivity = new ProactivityFilter({ dataDir: this.config.dataDir, timeZone: this.config.timeZone, level: this.config.proactivityLevel, resting: (now) => this.pet.resting(now), judge: async (candidate) => { if (!this.modelRouter || this.modelRouter.name === 'scripted') return { related: true, reason: 'test provider' }; try { const turn = await this.modelRouter.complete({ messages: [{ role: 'user', content: `候选主动消息：${candidate.text}\n来源：${candidate.source ?? 'unknown'}\n现在：${new Date(this.now()).toISOString()}\n只回答 JSON：{"related":true|false,"reason":"一句理由"}` }], tools: [], systemPrompt: '判断这条主动消息现在是否与主人有关；不确定就说不相关。', model: this.modelRouter.model, signal: AbortSignal.timeout(8_000) }); const match = /\{[\s\S]*\}/u.exec(turn.text); if (!match) return undefined; const parsed = JSON.parse(match[0]) as { related?: unknown; reason?: unknown }; return typeof parsed.related === 'boolean' ? { related: parsed.related, reason: typeof parsed.reason === 'string' ? parsed.reason : '' } : undefined; } catch { return undefined; } } });
    this.proposals = new CommandProposals(
      (command) =>
        isProposableCommand(command) &&
        availableCoreCommand(command, 'resident', { multipleRoutes: this.modelRoutes().length > 1 }) !== undefined,
      this.trace,
      this.now,
      (proposal) => void this.host.bus.emit('companion_command_proposal', { proposal }),
      {
        shouldRun: (command, args) => !(command === 'proactivity' && args.trim() !== '')
          && !(command === 'model' && args.trim() !== '')
          && !(command === 'status' && /^budget\b/u.test(args.trim()))
          && !requiresCommandApproval(command, args, this.approvalMode()),
        run: (command, args) => this.runCommand(command, args),
      },
    );
    this.host.seedService('proposals', this.proposals);
    this.credentials = new CredentialService(
      this.config.dataDir,
      this.trace,
      this.now,
      () => this.runTier === 'work' && this.machine.state === 'RUNNING',
      (proposal) => void this.host.bus.emit('companion_command_proposal', { proposal }),
    );
    this.host.seedService('credentials', this.credentials);
    this.channelRegistry = new ChannelRegistry();
    this.host.seedService('channelRegistry', this.channelRegistry);
    this.machine.onTransition((record) => {
      if (record.to === 'RUNNING') {
        this.runStartedAt = record.at;
        this.runTurns = 0;
        this.runTokens = 0;
        this.promptCache = undefined;
        this.workLabel = '思考中';
      }
      void this.host.bus.emit('companion_transition', { ...record, state: record.to });
      this.statusFace.emitWork();
      this.statusFace.emitStatus();
    });
  }
  get state(): string {
    return this.machine.state;
  }
  get attachedClients(): number {
    return this.attach?.clientCount ?? 0;
  }
  currentChannelId(): string {
    return this.channelContract.currentChannel() ?? 'web';
  }
  private currentOccasion(): Occasion {
    return this.currentChannel === 'terminal' || this.currentChannel === 'web' || this.currentChannel.startsWith('telegram:') ? 'private' : 'public';
  }
  isRunning(): boolean {
    return this.machine.state === 'RUNNING';
  }
  get capturePaused(): boolean {
    return this.machine.runtime.capturePaused === true;
  }
  get runtimeInstance(): AgentRuntime | undefined {
    return this.runtime;
  }
  get httpUrl(): string | undefined {
    return this.http?.baseUrl;
  }
  get nightModelBudget(): { spent: number; cap: number } {
    return { spent: this.nightSpent, cap: this.nightCap };
  }
  private buildModelRegistry(): ShellModelRegistry {
    const model = this.config.model;
    const registry = new ShellModelRegistry({
      memory: {
        role: 'memory',
        provider: 'openai_compatible',
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        modelName: model.model,
        timeoutMs: model.timeoutMs,
        maxTokens: 16_384,
        fallback: 'rule_only',
      },
      reasoning: {
        role: 'reasoning',
        provider: 'rule_only',
        modelName: 'rule_only',
        timeoutMs: 60_000,
        fallback: 'memory',
      },
      embedding: {
        role: 'embedding',
        provider: 'openai_compatible',
        modelName: this.config.embedding.model,
        timeoutMs: 30_000,
      },
    }, {
      beforeGenerate: () => this.beforeDreamModelCall(),
      onUsage: (_role, usage) => this.chargeDreamModelUsage(usage),
    });
    registry.routeTarget = () => this.modelRouter?.activeRoute;
    return registry;
  }
  private beginDreamModelBudget(at: number): void {
    const day = this.statusFace.localDay(at);
    const spent = this.statusFace.dailySpent(at);
    const persisted = this.machine.runtime.dreamNightDate === day
      ? this.machine.runtime.dreamNightStartTokens
      : undefined;
    this.nightStartTokens = persisted ?? spent;
    if (persisted === undefined) {
      this.machine.updateRuntime({ dreamNightDate: day, dreamNightStartTokens: this.nightStartTokens });
    }
    this.nightDay = day;
    this.nightSpent = Math.max(0, spent - this.nightStartTokens);
    const dailyRemaining = Math.max(0, this.config.dailyBudget.maxTokensPerDay - spent);
    this.nightCap = Math.min(this.config.nightBudget.maxTokensPerNight, dailyRemaining);
    this.dreamModelActive = true;
    this.episodeCap = 0;
    this.episodeId = undefined;
    this.trace.append('dream_model_budget', {
      day: this.nightDay,
      cap: this.nightCap,
      nightLimit: this.config.nightBudget.maxTokensPerNight,
      dailyRemaining,
    });
  }
  private endDreamModelBudget(): void {
    if (!this.dreamModelActive) return;
    this.dreamModelActive = false;
    this.episodeCap = 0;
    this.episodeId = undefined;
    this.trace.append('dream_model_spent', { day: this.nightDay, spent: this.nightSpent, cap: this.nightCap });
  }
  private beginDreamEpisode(episodeId: string, attempt: number, index: number, total: number): void {
    if (!this.dreamModelActive) return;
    const remainingCap = Math.max(0, this.nightCap - this.nightSpent);
    const remainingJobs = Math.max(1, total - index);
    this.episodeId = episodeId;
    this.episodeStartSpent = this.nightSpent;
    this.episodeCap = Math.max(1, Math.floor(remainingCap / remainingJobs));
    this.trace.append('dream_episode_budget', {
      day: this.nightDay,
      episodeId,
      attempt,
      cap: this.episodeCap,
      remainingCap,
      remainingJobs,
    });
  }
  private beforeDreamModelCall(): void {
    if (!this.dreamModelActive) return;
    if (this.statusFace.dailyBudgetExceeded()) {
      this.trace.append('dream_model_budget_exceeded', {
        day: this.nightDay, spent: this.nightSpent, cap: this.nightCap, reason: 'daily_token_budget',
      });
      throw new Error('dream_model_budget_exceeded: daily_token_budget');
    }
    if (this.nightSpent >= this.nightCap) {
      this.trace.append('dream_model_budget_exceeded', {
        day: this.nightDay, spent: this.nightSpent, cap: this.nightCap, reason: 'night_token_budget',
      });
      throw new Error(`dream_model_budget_exceeded: ${this.nightSpent} >= ${this.nightCap}`);
    }
    const episodeSpent = this.nightSpent - this.episodeStartSpent;
    if (this.episodeCap > 0 && episodeSpent >= this.episodeCap) {
      this.trace.append('dream_model_budget_exceeded', {
        day: this.nightDay, episodeId: this.episodeId, spent: episodeSpent, cap: this.episodeCap, reason: 'episode_token_budget',
      });
      throw new Error(`dream_model_budget_exceeded: episode ${this.episodeId} ${episodeSpent} >= ${this.episodeCap}`);
    }
  }
  private chargeDreamModelUsage(usage: ModelTextUsage): void {
    if (!this.dreamModelActive) return;
    const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    if (tokens <= 0) return;
    this.statusFace.chargeCost(tokens);
    this.nightSpent = Math.max(0, this.statusFace.dailySpent() - this.nightStartTokens);
    this.trace.append('dream_model_usage', {
      day: this.nightDay,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      estimated: usage.estimated === true,
      spent: this.nightSpent,
      cap: this.nightCap,
    });
  }
  webStatus() {
    const a = this.machine.runtime.openAssignment;
    const context = this.contextLanes.contextStatus() ?? null;
    return {
      state: this.machine.state,
      runTokens: this.runTokens,
      contextTokens: this.contextTokenEstimate,
      contextSweetSpot: this.targetTokens(),
      dayTokens: this.machine.runtime.costDayTokens ?? 0,
      model: this.modelLabel,
      contextWindow: context?.window ?? null,
      contextSource: context?.source ?? null,
      context,
      contextLanes: this.lastLaneAssembly ? laneAssemblyView(this.lastLaneAssembly) : null,
      ...(a ? { assignment: { text: a.text, ...(a.stoppedStep ? { stoppedStep: a.stoppedStep } : {}), ...(a.nextStep ? { nextStep: a.nextStep } : {}) } } : {}),
    };
  }
  async start(): Promise<void> {
    if (this.started) return;
    ensureWorkspaceDirectory(this.config.workspaceRoot);
    try {
      ensurePluginDocs(this.config.workspaceRoot);
    } catch (error) {
      this.trace.append('plugin_docs_failed', { message: error instanceof Error ? error.message : String(error) });
    }
    this.startupPairingCode = ensureObservatoryPairingCode(this.config.dataDir);
    const lock = this.lock.acquire(process.pid, this.now());
    if (lock.recoveredStalePid) this.trace.append('stale_lock_recovered', { pid: lock.recoveredStalePid });
    let restored: ReturnType<StateMachine['restore']>;
    let traceScan: ReturnType<TraceLog['recover']>;
    try {
      traceScan = this.trace.recover();
      restored = this.machine.restore();
      this.sovereignty.resumePendingForget();
    } catch (error) {
      this.lock.release(process.pid);
      throw error;
    }
    if (this.machine.runtime.memoryModel) this.memoryModelFailed = this.machine.runtime.memoryModel.state !== 'reachable';
    const restoredTools = this.machine.runtime.declaredTools ? [...this.machine.runtime.declaredTools] : undefined;
    if (restored.previous && ['RUNNING', 'DREAMING', 'WAKING'].includes(restored.previous)) {
      const recoveredRunId = this.machine.activeRunId;
      this.trace.append('recovery', { previous: restored.previous, seq: this.machine.seq, runId: recoveredRunId ?? null });
      if (restored.previous === 'RUNNING' && recoveredRunId) {
        const prompt = traceScan.records.find((record) => record.kind === 'run_prompt' && record.runId === recoveredRunId);
        const recoveredText = typeof prompt?.text === 'string' ? prompt.text : typeof prompt?.textId === 'string' ? this.stateLedger.read(prompt.textId) : undefined;
        if (prompt && recoveredText !== undefined) { this.interrupted = { runId: recoveredRunId, text: recoveredText, chars: Number(prompt.chars ?? recoveredText.length) }; this.trace.append('prompt_recovered', { runId: recoveredRunId, chars: this.interrupted.chars }); }
      }
      await this.runLoop.settleInterruptedRun(restored.previous, recoveredRunId, 'recovered_run', `recovered_after_kill:${restored.previous}`);
    }
    if (restored.previous === 'SUSPENDED') {
      const suspension = this.machine.runtime.suspension;
      if (!suspension) {
        this.trace.append('suspension_missing', { seq: this.machine.seq });
        await this.machine.dispatch('recovered_run', { reason: 'suspended_without_object' });
      } else {
        this.trace.append('suspension_restored', { id: suspension.id, kind: suspension.kind, assignmentId: suspension.assignmentId });
      }
    }
    try {
      await this.startPlugins();
    } catch (error) {
      this.lock.release(process.pid);
      throw error;
    }
    await this.pluginsAdmin.verifySelfInstalledPlugins();
    if (this.config.http.enabled) {
      try { this.http = await startKernelHttpFace(this.kernel, {
        ...this.config.http,
        health: () => ({
          state: this.machine.state,
          plugins: this.pluginsAdmin.pluginHealth(),
          embedding: this.embeddingStatus(),
          freshness: this.residentTick.freshness ?? null,
          snapshot: {
            lastSuccessAt: this.machine.runtime.lastSnapshotAt ?? null,
            lastFailureAt: this.machine.runtime.lastSnapshotFailureAt ?? null,
          },
          memoryModel: this.statusFace.memoryModelHealth(),
          contextAssembly: {
            failures: this.contextAssemblyFailures,
            consecutive: this.contextAssemblyConsecutive,
            lastFailure: this.contextAssemblyLastFailure ?? null,
          },
          suspension: this.machine.runtime.suspension
            ? { ...this.statusFace.suspendedLine(this.machine.runtime.suspension), id: this.machine.runtime.suspension.id, createdAt: this.machine.runtime.suspension.createdAt }
            : null,
        }),
        healthStatus: () => (this.contextAssemblyConsecutive >= 3 ? 'degraded' : 'ok'),
        connectedAgents: () => [this.config.agentId],
        tracePath: join(this.config.dataDir, 'shell-events.jsonl'),
        credentials: this.credentials,
        goal: {
          list: (projectId: string) => this.goals().list(projectId).map((goal) => goal.deadlineAt ? { ...goal, deadlineLocal: this.formatLocalTime(goal.deadlineAt) } : goal),
          open: (input: { projectId: string; objective: string; criteria: string }) => this.goals().open(input),
          progress: (input: { projectId: string; goalId: string; note: string }) => this.goals().progress(input),
          status: (input: { projectId: string; goalId: string; status: 'active' | 'paused' }) => this.goals().setStatus(input),
          done: (input: { projectId: string; goalId: string }) => this.goals().confirmDone(input),
        },
        companionName: () => readCompanionName(this.config.dataDir) ?? this.config.companionName,
        companionAvatar: () => companionAvatar(readCompanionName(this.config.dataDir) ?? this.config.companionName),
        life: () => ({ entries: this.lifeLoop.entries(50), pet: this.pet.status(this.now()) }),
        emotion: () => ({ current: this.emotion.current(this.now()), history: this.emotion.history(), pet: this.pet.status(this.now()) }), profile: { versions: () => this.kernel.profile.versions(this.config.projectId), entries: () => this.kernel.profile.entries({ projectId: this.config.projectId }), rollbacks: () => this.kernel.profile.rollbacks(this.config.projectId), rollback: (input: { version: number; reason?: string }) => this.kernel.profile.rollback({ projectId: this.config.projectId, version: input.version, reason: input.reason, actor: 'user' }) }, search: (input: { query: string; limit?: number; offset?: number; projectId?: string; agent?: string }) => { const q = input.query.trim(); const requestedProject = input.projectId?.trim(); const requestedAgent = input.agent?.trim(); const scopeProject = requestedProject && this.kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_events WHERE project_id = ? LIMIT 1').get(requestedProject) ? requestedProject : this.config.projectId; const scopeAgent = requestedAgent && this.kernel.eventStore.getDatabase().query("SELECT 1 FROM memory_events WHERE project_id = ? AND (source_id = ? OR substr(source_id, 1, ?) = ? OR substr(source_id, 1, ?) = ? OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_type(payload_json, '$.metadata.tags') = 'array' THEN json_extract(payload_json, '$.metadata.tags') ELSE '[]' END) WHERE json_each.value = ?)) LIMIT 1").get(scopeProject, requestedAgent, requestedAgent.length + 1, `${requestedAgent}:`, requestedAgent.length + 1, `${requestedAgent}-`, `agent:${requestedAgent}`) ? requestedAgent : ''; const ql = q.toLowerCase(); const qn = ql.replace(/\s+/gu, ''); const asciiTokens = ql.match(/[a-z0-9_]{2,}/gu) ?? []; const terms = new Set<string>(); for (const run of ql.match(/[\u3400-\u9fff]+/gu) ?? []) { for (let index = 0; index < run.length - 1; index += 1) terms.add(run.slice(index, index + 2)); if (run.length === 1) terms.add(run); } for (const token of asciiTokens) terms.add(token); if (terms.size === 0) terms.add(qn); const minScore = terms.size >= 3 ? 2 : 1; const rawEvents = [q, ...(asciiTokens.length > 1 ? asciiTokens : [])].flatMap((query) => this.kernel.searchRawEvents(query, { projectId: scopeProject, agentId: scopeAgent || undefined, limit: 200 })); const seen = new Set<string>(); const scored: Array<{ event: (typeof rawEvents)[number]; text: string; score: number }> = []; for (const event of rawEvents) { if (!event.eventId || seen.has(event.eventId)) continue; seen.add(event.eventId); const text = String((event.payload as { text?: unknown })?.text ?? ''); const hay = text.toLowerCase(); let score = 0; for (const term of terms) if (hay.includes(term)) score += 1; if (score >= minScore) scored.push({ event, text, score }); } scored.sort((left, right) => right.score - left.score || right.event.occurredAt - left.event.occurredAt || String(left.event.eventId).localeCompare(String(right.event.eventId))); const offset = Math.max(0, Math.floor(Number(input.offset ?? 0) || 0)); const limit = Math.max(1, Math.min(20, Math.floor(Number(input.limit ?? 20) || 20))); const page = scored.slice(offset, offset + limit); return { query: q, terms: [...terms], minScore, total: scored.length, limit, offset, hasMore: offset + page.length < scored.length, items: page.map(({ event, text, score }) => ({ eventId: event.eventId, role: event.role ?? null, occurredAt: event.occurredAt, score, text: text.slice(0, 2000) })) }; },
        channels: this.channelRegistry,
        tasks: acpTaskPanelFace({ dataDir: this.config.dataDir, tasks: this.acpTasks, approvals: this.acpApprovals, sanitize: (text) => cleanDelegateText(text, { kernel: this.kernel, projectId: this.config.projectId }), now: this.now }),
        webChannel: () => (this.host.hasService('webChannel') ? this.host.getService<{ handle(request: Request, remoteAddress?: string): Promise<Response | null> }>('webChannel') : undefined),
      }); } catch (error) { await this.host.stop(); this.lock.release(process.pid); throw error; }
      this.trace.append('http_face_started', { url: this.http.baseUrl, port: this.http.port });
    }
    const mismatch = this.declaredToolMismatch(restoredTools);
    if (mismatch) {
      this.trace.append('tool_set_mismatch', mismatch);
      this.http?.stop();
      await this.host.stop();
      this.lock.release(process.pid);
      throw new Error(`tool_set_mismatch: the checkpoint declared [${mismatch.declared.join(', ')}] but this process can execute [${mismatch.executable.join(', ')}]`);
    }
    this.refuseRecoveryReplay(restored.previous);
    this.machine.updateRuntime({ declaredTools: this.executableToolNames() });
    if (this.machine.state === 'DORMANT') {
      await this.machine.dispatch('boot', { reason: 'process_start' });
      this.residentTick.injectTimeContext('process_start');
      await this.machine.dispatch('context_injected', { reason: 'waking_complete' });
    }
    this.upgradeAdmin.settleUpgradeReport(this.now());
    this.clock!.scheduleIdleWake();
    this.terminal?.start();
    if (this.config.attach.enabled) {
      this.attach = new AttachServer({
        socketPath: this.config.attach.socketPath ?? defaultSocketPath(this.config.dataDir),
        shell: this,
        bus: this.host.bus,
        trace: this.trace,
      });
      await this.attach.start();
    }
    if (this.options.tick !== false) {
      this.tickTimer = setInterval(() => {
        void this.tick().catch((error) => this.trace.append('tick_error', { message: error instanceof Error ? error.message : String(error) }));
      }, this.config.tickIntervalMs);
    }
    const restoredQueue = {
      steering: [...(this.machine.runtime.pendingSteering ?? [])],
      followUps: [...(this.machine.runtime.pendingFollowUps ?? [])],
    };
    if (restoredQueue.steering.length > 0 || restoredQueue.followUps.length > 0) {
      this.trace.append('steering_restored', {
        steering: restoredQueue.steering.length,
        followUps: restoredQueue.followUps.length,
        steeringChars: restoredQueue.steering.reduce((sum, line) => sum + line.text.length, 0),
      });
    }
    this.started = true;
    this.progressWatchdog.start();
    this.residentTick.rotateServiceLog();
    this.trace.append('shell_started', { state: this.machine.state, mi: this.machine.wakeIntents.length });
    void this.warmEmbedding();
    if (this.machine.state === 'SUSPENDED' && this.machine.runtime.suspension?.kind === 'budget') {
      this.proposalsHandlers.offerResume(this.machine.runtime.suspension.id);
    }
    this.pluginsAdmin.resumeAfterRequestedRestart();
  }
  private embeddingStatus(): EmbeddingStatus | { state: 'absent'; modelId: string; dimensions: number; detail: string } {
    return this.embedding?.status() ?? {
      state: 'absent',
      modelId: this.config.embedding.model,
      dimensions: resolveEmbeddingDimensions(this.config.embedding),
      detail: 'embedding host not enabled for this process',
    };
  }
  private setEmbeddingReady(ready: boolean): void {
    if (this.shellRegistry) this.shellRegistry.embeddingReady = ready;
  }
  private onEmbeddingState(status: EmbeddingStatus): void {
    if (status.state === 'degraded') this.setEmbeddingReady(false);
    else if (status.state === 'active' && this.embeddingReadyAllowed) this.setEmbeddingReady(true);
  }
  private markEmbeddingReady(): void {
    this.embeddingReadyAllowed = true;
    this.setEmbeddingReady(true);
  }
  private async warmEmbedding(): Promise<void> {
    if (!this.embedding) return;
    try {
      await this.embedding.warm();
      const status = this.embedding.status();
      this.markEmbeddingReady();
      this.trace.append('embedding_ready', {
        modelId: status.modelId,
        dimensions: status.dimensions,
        loadMs: status.loadMs ?? null,
      });
      const backfill = await this.kernel.backfillEventEmbeddings({
        projectId: this.config.projectId,
        limit: this.config.embedding.provider === 'local' ? 4 : undefined,
        yieldMs: 25,
      });
      if (backfill.completed > 0 || backfill.failed > 0) {
        this.trace.append('embedding_backfill', { projectId: this.config.projectId, ...backfill });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.trace.append('embedding_unavailable', {
        modelId: this.config.embedding.model,
        message,
      });
      console.error(`[companion-shell] embedding degraded: ${message}`);
    }
  }
  private writeCliConfig(): void {
    try {
      mkdirSync(this.config.dataDir, { recursive: true, mode: 0o700 });
      writeFileSync(this.cliConfigPath, `[core]\ndb_path = ${JSON.stringify(this.config.dbPath)}\n`, { mode: 0o600 });
    } catch (error) {
      this.trace.append('cli_config_write_failed', {
        path: this.cliConfigPath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  private async startPlugins(): Promise<void> {
    const live = this;
    let provider = this.options.modelProvider ? providedModelPlugin(this.options.modelProvider) : undefined;
    if (!provider) {
      this.modelRouter = new ModelRouter({
        store: new RouteStore(join(this.config.dataDir, 'routes.json')).load(),
        builtin: {
          name: 'mg',
          baseUrl: this.config.model.baseUrl,
          apiKey: this.config.model.apiKey,
          model: this.config.model.model,
          ...(this.config.contextSweetSpotExplicit ? { targetTokens: this.config.contextSweetSpot } : {}),
          ...(this.config.model.contextWindow !== undefined ? { contextWindow: this.config.model.contextWindow } : {}),
          ...(this.config.model.maxOutputTokens !== undefined ? { maxOutputTokens: this.config.model.maxOutputTokens } : {}),
        },
        builtinAvailable: process.env.MG_BASE_URL !== undefined,
        timeoutMs: this.config.model.timeoutMs,
        cacheKey: `${this.config.projectId}-${this.config.agentId}-${this.config.sessionId}`
          .replace(/[^A-Za-z0-9_.-]/gu, '-'),
        onRetry: ({ attempt, status, delayMs }) => this.trace.append('provider_retry', { attempt, status, delayMs }),
        onCapability: ({ route, capability }) => this.trace.append('model_capability', {
          route,
          model: capability.model,
          contextWindow: capability.contextWindow,
          maxOutputTokens: capability.maxOutputTokens,
          source: capability.source,
          maxOutputSource: capability.maxOutputSource,
          detail: capability.detail,
        }),
      });
      if (this.modelRouter.storeError) this.trace.append('model_routes_load_failed', { message: this.modelRouter.storeError });
      if (isLoopbackEndpoint(this.modelRouter.activeRoute.baseUrl)) await this.modelRouter.ensureCapability();
      provider = modelRouterPlugin(this.modelRouter);
    }
    this.host.register(clockPlugin({
      timeZone: this.config.timeZone,
      idleWakeIntervalMs: this.config.idleWakeIntervalMs,
      dreamWindow: { startHour: this.config.dream.windowStartHour, endHour: this.config.dream.windowEndHour },
      ...(this.config.quiet ? { quietWindow: this.config.quiet } : {}),
      now: this.now,
    }));
    this.host.register(provider, this.config.model);
    this.host.register(cagePlugin(this.config.budgets, this.trace, { ...this.config.workBudget, toolWhitelist: this.config.budgets.toolWhitelist }, this.config.runBudgetEnabled, () => ({ spent: this.statusFace.dailySpent(), limit: this.config.dailyBudget.maxTokensPerDay })));
    for (const { plugin, hostConfig } of defaultPlugins({
      workspace: this.config.workspaceRoot, now: this.now,
      builtin: {
        workspaceRoot: this.config.workspaceRoot,
        dataDir: this.config.dataDir,
        cliConfigPath: this.cliConfigPath,
        trace: this.trace,
        kernel: this.kernel,
        projectId: this.config.projectId,
        occasion: () => this.currentOccasion(),
        onMemoryRead: () => {
          this.drillsSinceAssembly += 1;
        },
        credentials: this.credentials,
      },
      memory: {
        agentId: this.config.agentId,
        projectId: this.config.projectId,
        get sessionId() {
          return live.config.sessionId;
        },
        tailTurns: this.config.tailTurns,
        occasion: () => this.currentOccasion(),
        now: () => this.now(),
        onMemoryRead: () => {
          this.drillsSinceAssembly += 1;
        },
      },
      selfInstall: { proposals: this.pluginProposals, admin: this.pluginsAdmin, trace: this.trace },
    })) this.host.register(plugin, hostConfig);
    this.host.register(capturePlugin({
      agentId: this.config.agentId, dataDir: this.config.dataDir,
      projectId: this.config.projectId,
      get sessionId() {
        return live.config.sessionId;
      },
      channel: () => this.currentChannel,
      paused: () => this.capturePaused, now: () => this.now(), steeringPending: () => (this.runtimeInstance?.steeringMessages.length ?? 0) > 0,
    }));
    this.host.register(sessionContextPlugin({
      agentId: this.config.agentId,
      projectId: this.config.projectId,
      get sessionId() {
        return live.config.sessionId;
      },
      previousSessionId: () => previousSessionLaneId(live.config.sessionId),
      targetTokens: () => this.targetTokens(),
      memoryTokens: () => this.contextLanes.memoryTokens(),
      calibrationFactor: (model) => this.runtimeInstance?.contextCalibrationFactor(model) ?? 1,
      clock: () => ({ now: this.now(), timeZone: this.kernel.eventStore.getProjectTimeZone() }),
      tailTurns: this.config.tailTurns, dataDir: this.config.dataDir,
      pinned: () => this.contextLanes.lanePinned(),
      profile: () => this.contextLanes.laneProfile(),
      openLoops: (query, toolNames, runId) => this.contextLanes.laneOpenLoops(query, toolNames, runId),
      digestStubs: () => this.contextLanes.laneDigestStubs(),
      ledgerSeq: () => this.backend.latestEventSeq(),
      variablePrompt: () => this.systemPromptSections().tail,
      onAssembly: (assembly) => {
        this.lastLaneAssembly = assembly;
        this.lastContextMetrics = {
          folds: assembly.decisionTrace.length,
          drills: this.drillsSinceAssembly,
          autoExpands: assembly.autoExpanded.length,
        };
        this.drillsSinceAssembly = 0;
        this.statusFace.emitStatus();
      },
      onAssemblyFailure: (message) => {
        this.contextAssemblyFailures += 1;
        this.contextAssemblyConsecutive += 1;
        this.contextAssemblyLastFailure = { at: this.now(), message };
      },
      onAssemblySuccess: () => {
        this.contextAssemblyConsecutive = 0;
      },
      excludedRecallEventIds: (query?: string) => this.procedureSourceEventIds(query),
      recallLimit: () => this.contextLanes.recallLimit(),
      candidateBudget: () => this.contextLanes.candidateBudget(),
      sedimentEnabled: () => process.env.COG_SEDIMENT_ENABLED !== '0' && process.env.COG_SEDIMENT_ENABLED !== 'false',
    }));
    this.host.register(dreamPlugin({
      agentId: this.config.agentId,
      projectId: this.config.projectId,
      get sessionId() {
        return live.config.sessionId;
      },
      runKernelNight: this.config.dream.runKernelNight,
      maxEpisodes: this.config.dream.maxEpisodes,
      beforeKernelNight: (now) => this.beginDreamModelBudget(now),
      afterKernelNight: () => this.endDreamModelBudget(),
      beforeEpisode: (episodeId, attempt, index, total) => this.beginDreamEpisode(episodeId, attempt, index, total),
    }));
    this.host.register(emergencePlugin({ agentId: this.config.agentId, projectId: this.config.projectId }));
    for (const spec of this.config.plugins) {
      if (!isOfficialPluginSpec(spec)) continue;
      if (spec === 'builtin:web-channel') {
        this.host.register(webChannelPlugin({
          contract: this.channelContract,
          projectId: this.config.projectId,
          agentId: this.config.agentId,
          get sessionId() {
            return live.config.sessionId;
          },
          dataDir: this.config.dataDir,
        }));
        this.pluginResults.push({ spec, status: 'loaded', name: 'web-channel', tools: [], commands: [] });
      }
      if (spec === 'builtin:telegram-channel') {
        this.host.register(telegramChannelPlugin({
          contract: this.channelContract,
          dataDir: this.config.dataDir,
        }));
        this.pluginResults.push({ spec, status: 'loaded', name: 'telegram-channel', tools: [], commands: [] });
      }
    }
    if (this.config.terminalEnabled) {
      this.host.register(terminalPlugin({
        shell: this,
        input: this.options.terminalInput,
        output: this.options.terminalOutput,
        trace: this.trace,
        contract: this.channelContract,
        session: this.terminalSession,
        accountId: 'terminal-owner',
        captureTerminalRecord: async (text: string) => {
          await this.captureService?.captureTerminalRecord(text, `companion-day:${this.clock!.localDate()}`);
        },
      }));
    }
    this.pluginResults.push(...(await loadNativePlugins(this.host, this.config.plugins.filter((spec) => !isOfficialPluginSpec(spec)), {
      cwd: this.config.workspaceRoot,
      pluginWorkspaceRoot: pluginWorkspaceDir(this.config.dataDir),
      trace: this.trace,
    })));
    await this.host.start();
    this.cage = this.host.getService<RunCage>('cage');
    for (const result of this.pluginResults) {
      if (result.status !== 'loaded' || !result.name) continue;
      result.tools = this.host.tools.list().filter((tool) => tool.source === `plugin:${result.name}`).map((tool) => tool.name);
      result.commands = this.host.commands.list().filter((command) => command.source === `plugin:${result.name}`).map((command) => command.name);
      this.cage.allowTools(result.tools);
    }
    for (const result of this.pluginResults) {
      if (result.status !== 'failed') continue;
      void this.host.bus.emit('terminal_print', { text: `plugin ${result.spec} failed to load: ${result.reason}\n` });
    }
    this.clock = this.host.getService<ClockService>('clock');
    const model = this.host.getService<ModelProvider>('model');
    this.runtime = new AgentRuntime({
      bus: this.host.bus,
      onPrompt: (input) => this.contextLanes.recordPrompt(input),
      tools: this.host.tools,
      provider: model,
      budget: this.cage,
      maxIdleTurns: this.config.maxIdleTurns,
      systemPrompt: () => this.systemPrompt(),
      trace: this.trace,
      clock: this.now,
      onToolsDeclared: (names) => this.machine.updateRuntime({ declaredTools: [...names].sort() }),
      initialQueues: {
        steering: this.machine.runtime.pendingSteering?.map((entry) => entry.text),
        followUps: this.machine.runtime.pendingFollowUps?.map((entry) => entry.text),
      },
      onQueueChange: ({ steering, followUps }) => this.machine.updateRuntime({
        pendingSteering: steering.length > 0 ? steering.map((text) => ({ text })) : undefined,
        pendingFollowUps: followUps.length > 0 ? followUps.map((text) => ({ text })) : undefined,
      }),
      onContextAssembled: (account, toolOutput) => {
        this.contextTokenEstimate = account.totalTokens;
        if (this.modelRouter) this.lastContextUsage = this.contextLanes.usageFromAccount(account);
        this.lastToolOutput = toolOutput;
        this.statusFace.emitStatus();
      },
      requestBudget: () => this.targetTokens(),
      ...(this.modelRouter ? {
        contextLimits: () => this.contextLanes.fitLimits(),
        contextStatus: () => this.contextLanes.contextStatus(),
      } : {}),
      contextLanes: () => (this.lastLaneAssembly ? laneAssemblyView(this.lastLaneAssembly) : undefined),
      contextMetrics: () => this.lastContextMetrics,
    });
    this.modelLabel = `${this.host.getService<ModelProvider>('model').name}/${model.model}`;
    this.statusFace.attachWorkListeners();
    this.dream = this.host.getService('dream');
    this.emergence = this.host.getService('emergence');
    this.host.bus.on('tool_execution_start', (event: { toolCallId?: string; toolName?: string }) => {
      this.runLoop.openAssignmentOnToolUse(); this.markTaskChecklist(event.toolName);
      if (!event.toolCallId || !event.toolName) return;
      const inFlight = this.machine.runtime.inFlightToolCalls ?? [];
      if (inFlight.some((call) => call.toolCallId === event.toolCallId)) return;
      const started: InFlightToolCall = { toolCallId: event.toolCallId, toolName: event.toolName };
      this.machine.updateRuntime({ inFlightToolCalls: [...inFlight, started] });
    });
    this.host.bus.on('tool_execution_end', (event: { toolCallId?: string }) => {
      const inFlight = this.machine.runtime.inFlightToolCalls ?? [];
      if (!event.toolCallId || !inFlight.some((call) => call.toolCallId === event.toolCallId)) return;
      this.machine.updateRuntime({ inFlightToolCalls: inFlight.filter((call) => call.toolCallId !== event.toolCallId) });
    });
    this.host.bus.on('message_end', (event: { message?: { role?: string; content?: string } }) => {
      if (event.message?.role === 'assistant' && event.message.content) {
        void this.host.bus.emit('terminal_print', { text: `${event.message.content}\n` });
      }
    });
    this.host.bus.on('commitment_receipt', (receipt: { text?: string; sourceEventId?: string; actions?: readonly string[] }) => {
      if (receipt?.text) void this.host.bus.emit('terminal_print', { text: `${receipt.text}\n` });
      this.terminal?.rememberReceipt(receipt);
      if (this.terminal && receipt?.actions?.length) {
        void this.host.bus.emit('terminal_print', { text: '回复「对」确认；「只是打算，不用提醒」转为打算；「别记」不记这条。\n' });
      }
    });
    this.terminal = this.host.hasService('terminal') ? this.host.getService<TerminalChannel>('terminal') : undefined;
  }
  private get captureService() {
    return this.host.hasService('capture') ? this.host.getService<CaptureService>('capture') : undefined;
  }
  private executableToolNames(): string[] {
    return this.host.tools.list().map((tool) => tool.name).sort();
  }
  private refuseRecoveryReplay(previous: string | undefined): void {
    const inFlight = this.machine.runtime.inFlightToolCalls ?? [];
    if (previous !== 'RUNNING' || inFlight.length === 0) return;
    const judged = inFlight.map((call) => ({ ...call, replay: this.host.tools.get(call.toolName)?.replay ?? 'never' }));
    this.trace.append('recovery_no_replay', { previous, inFlight: judged, refused: judged.filter((call) => call.replay === 'never').map((call) => call.toolName) });
    this.machine.updateRuntime({ inFlightToolCalls: [] });
  }
  private declaredToolMismatch(restored: string[] | undefined): { declared: string[]; executable: string[] } | undefined {
    if (!restored) return undefined;
    const executable = this.executableToolNames();
    const gated = new Set(['browser_fetch', 'browser_screenshot']);
    const missing = restored.filter((name) => !executable.includes(name) && !gated.has(name));
    if (missing.length === 0) return undefined;
    return { declared: [...restored].sort(), executable };
  }
  private correctedPlaceReply(text: string): string { try { const db = this.kernel.eventStore.getDatabase(); const rows = db.query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user' ORDER BY occurred_at DESC, global_seq DESC LIMIT 40").all(this.config.projectId) as Array<{ payload_json: string }>; const pairs = rows.map((row) => { try { const payload = JSON.parse(row.payload_json) as { text?: unknown; content?: unknown; metadata?: { memoryExcluded?: unknown } }; if (payload.metadata?.memoryExcluded === true) return null; const raw = String(payload.text ?? payload.content ?? ''); const match = /(?:不是在|不在)\s*([^，,。；;]{1,15}?)(?:了)?[，,]?\s*(?:是在|而是|是|在)\s*([^，,。；;]{1,20})/u.exec(raw); if (!match) return null; const oldPlace = match[1]!.trim(); const newPlace = /^(.{0,20}?(?:店|门店|馆|室|院|公园|餐厅|咖啡馆|咖啡店|公司|学校|医院|车站|机场|超市|商场|楼|大厦|广场|路|街|区|市|县|镇|村|场|站|中心|工作室|总部|宿舍|校区|办公室|会议室))/u.exec(match[2]!.trim())?.[1]?.trim(); const placeLike = /(?:店|门店|馆|室|院|公园|餐厅|咖啡馆|咖啡店|公司|学校|医院|车站|机场|超市|商场|楼|大厦|广场|路|街|区|市|县|镇|村|场|站|中心|工作室|总部|宿舍|校区|办公室|会议室)$/u; return newPlace && placeLike.test(oldPlace) ? [oldPlace, newPlace] as const : null; } catch { return null; } }).filter((pair): pair is readonly [string, string] => Boolean(pair)); for (const [oldPlace, newPlace] of pairs) { if (text.includes(oldPlace) && !text.includes(newPlace) && !/(?:更正|纠正|说错|误解|旧说法)/u.test(text)) { text += `（注：${oldPlace}是更正前的旧说法，现在是${newPlace}。）`; break; } } } catch {} return text; }
  systemPromptSections(): { pinned: string; tail: string } {
    return this.contextLanes.systemPromptSections();
  }
  systemPrompt(): string {
    return this.contextLanes.systemPrompt();
  }
  targetTokens(): number {
    return this.contextLanes.targetTokens();
  } updateTaskChecklist(text: string): void { const t = text.trim(); if (!/(?:周报|计划|安排|回顾|总结|梳理|对比|排查|分析|规划)/u.test(t) || t.length < 10) { this.taskChecklist = undefined; return; } const steps = /周报/u.test(t) ? ['确认统计范围与时间', '汇总本周记录与待办', '按条目整理成周报'] : /回顾/u.test(t) ? ['梳理这段时间的事件', '列出已完成与未完成', '给出简短总结'] : /计划|安排/u.test(t) ? ['列出固定时间点与提醒', '整理待办和卡点', '排成可执行计划'] : ['明确目标与约束', '查相关记忆与文件', '汇总结果并核对']; this.taskChecklist = { steps: steps.map((label) => ({ label, done: false })) }; this.markTaskChecklist('request'); } markTaskChecklist(toolName?: string): void { const c = this.taskChecklist; if (!c) return; if (toolName === 'request') { const first = c.steps.find((s) => !s.done); if (first) first.done = true; return; } if (toolName && ['memory', 'read', 'bash', 'web_fetch', 'http_request', 'installed_plugins'].includes(toolName)) { const next = c.steps.find((s) => !s.done); if (next && c.steps.indexOf(next) < c.steps.length - 1) next.done = true; } } taskChecklistBlock(): string { const c = this.taskChecklist; if (!c) return ''; return ['<task-checklist>', ...c.steps.map((step, index) => `${index + 1}. [${step.done ? 'x' : ' '}] ${step.label}`), 'Follow this checklist in order; mark each item done before the final answer.', '</task-checklist>'].join('\n'); } async submitWithAttachments(text: string, attachments: AttachmentInput[], channel = 'terminal', onRunStart?: (runId: string) => void): Promise<RunSummary | undefined> { const stored: StoredAttachment[] = []; for (const input of attachments) { const result = storeAttachment(this.config.dataDir, input); if (!result.ok) { if (result.error === 'voice_transcription_unavailable') return this.directReply('我现在没有可用的语音转写后端，听不了这段语音。请把内容打成文字发给我，或者发我转写后的文字，我再照常记和提醒。', '（收到一条语音消息，无法转写）'); throw new Error(result.error); } stored.push(result.attachment); } if (stored.length === 0) return this.submit(text, channel, onRunStart); this.currentAttachments = stored; try { return await this.submit(`${text}${attachmentMarker(stored)}`, channel, onRunStart); } finally { this.currentAttachments = []; } } attachmentsBlock(): string { return attachmentPolicyBlock(this.currentAttachments ?? []); }
  async submit(text: string, channel = 'terminal', onRunStart?: (runId: string) => void): Promise<RunSummary | undefined> {
    if (/(重置心情|心情重置|别不开心了|重新开始心情)/u.test(text)) { this.emotion.reset(this.now()); return this.directReply('好，心情重置为平静，重新出发。', text); } if (/^（收到一条语音消息，但转写失败/u.test(text)) return this.directReply('这段语音转写失败了，我保留了语音引用，但不知道内容，不会编造。请重发语音或把内容打成文字发给我。', text); const exclusionClarify = this.captureService?.earlierExclusionClarification?.(text); if (exclusionClarify) return this.directReply(exclusionClarify, text); const credentialReply = this.captureService?.credentialReply?.(text); if (credentialReply) return this.directReply(credentialReply, text); text = this.captureService?.redactUserContinuation?.(text) ?? text; const correctedCredential = this.captureService?.credentialCorrection?.(text); if (correctedCredential) { try { this.kernel.recordRawEvent({ projectId: this.config.projectId, threadId: `companion-day:${this.clock!.localDate()}`, role: 'user', content: correctedCredential, eventOrdinal: 1, occurredAt: this.now(), sourceId: `${this.config.agentId}:${this.config.sessionId}`, metadata: { sourceAgent: this.config.agentId, credentialCorrected: true } }); } catch {} return this.directReply('好，刚才那条按普通内容恢复，不被当作凭据屏蔽。', text); }
    const emotionBefore = this.emotion.observeUser(text, this.now());
    this.pet.interact(this.now());
    const approvalSwitch = this.machine.state !== 'RUNNING' ? parseApprovalSwitch(text) : null;
    if (approvalSwitch !== null) {
      const reply = this.setApprovalMode(approvalSwitch);
      const summary = await this.directReply(reply.text, text);
      if (channel.startsWith('telegram:')) await this.host.bus.emit('companion_notice', { text: reply.text }, { runId: summary.runId });
      return summary;
    }
    const pending = this.currentProposals().filter((proposal) => proposal.status === 'pending' && (proposal.kind === undefined || proposal.kind === 'command' || proposal.kind === 'plugin'));
    const normalized = text.trim().replace(/[。.!！,，\s]+$/u, '');
    const confirmAll = /^(?:全部确认|都确认|全确认)$/u.test(normalized);
    const confirm = confirmAll || /^(?:(?:好|行|嗯|对)[，, ]*)?(?:确认|确定|好的|可以|就这样|改吧|就这么办)(?:吧|啊)?$/u.test(normalized);
    const cancel = /^\s*(?:算了[，, ]*取消|算了|取消|不要了|先不要了|不用了|以后再说|先别装|别改了)(?:吧|啊)?\s*[。.!！]?\s*$/u.test(text);
    const selective = /^(?:(?:好|行|嗯|对)[，, ]*)?(?:确认|确定|就是|就按|按|改成|改到|就)\s*[，,：:]?\s*(.+)$/u.exec(normalized);
    if (selective && !confirm && pending.length > 0) {
      const target = selective[1]!.replace(/那个|这条|那条|提案|就|改成|改到|按|是/gu, '').trim();
      const monthDay = /(\d{1,2})月(\d{1,2})[日号]?/u.exec(target); const datePart = monthDay ? `-${String(monthDay[1]).padStart(2, '0')}-${String(monthDay[2]).padStart(2, '0')}` : undefined;
      const matches = pending.filter((proposal) => { const haystack = `${proposal.command} ${proposal.args} ${proposal.reason}`; return haystack.includes(target) || (datePart !== undefined && haystack.includes(datePart)) || ((target.includes('会议') || target.includes('会')) && /[会議议]|开会/u.test(haystack)); });
      const preferred = datePart === undefined ? [] : matches.filter((proposal) => !/(?:提前|提醒我)/u.test(`${proposal.args} ${proposal.reason}`)); if (preferred.length === 1) matches.splice(0, matches.length, preferred[0]!);
      if (matches.length === 1) {
        const runId = `proposal-${Date.now().toString(36)}`;
        onRunStart?.(runId);
        try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); } catch {}
        const stale = this.proposalStale(matches[0]!);
        const result = stale ? { ok: false, reason: stale } : await this.proposalsHandlers.confirmProposal(matches[0]!.id);
        this.kernel.commitments.compile({ projectId: this.config.projectId, now: this.now() }); const targetArg = /(?:complete|cancel)\s+(.+)$/u.exec(matches[0]!.args)?.[1]; const closedRows = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['completed', 'cancelled'] }); const closedNow = (targetArg === undefined ? undefined : closedRows.find((entry) => entry.content.includes(targetArg))) ?? (closedRows.length === 1 ? closedRows[0] : undefined);
        const assistantText = result.ok ? (matches[0]!.command === 'commitments' && closedNow !== undefined ? `已${closedNow.status === 'completed' ? '完成' : '取消'}承诺：${closedNow.content}` : result.reply?.text ?? `已执行：${matches[0]!.command} ${matches[0]!.args}`) : `未执行：${result.reason ?? 'unknown'}`;
        try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {}
        const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' };
        await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId });
        await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId });
        if (channel.startsWith('telegram:')) await this.host.bus.emit('companion_notice', { text: assistantText }, { runId });
        return summary;
      }
      const assistantText = matches.length === 0 ? '没有匹配的待确认提议。' : '匹配到多条提议，请用更具体的说法指定。';
      const runId = `proposal-${Date.now().toString(36)}`;
      try {
        this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 });
        this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 });
      } catch {}
      const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' };
      await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId });
      await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId });
      if (channel.startsWith('telegram:')) await this.host.bus.emit('companion_notice', { text: assistantText }, { runId });
      return summary;
    }
    if (this.machine.state !== 'RUNNING' && this.machine.runtime.suspension?.kind !== 'question' && pending.length > 0 && (confirm || cancel)) {
      const runId = `proposal-${Date.now().toString(36)}`;
      onRunStart?.(runId);
      const commands = new Set(pending.map((proposal) => proposal.command));
      if (confirm && !confirmAll && commands.size > 1) {
        const groupLabel = commands.size === 2 ? '有两组' : `有 ${commands.size} 组`;
        const assistantText = `${groupLabel}不同提议待确认：${pending.map((proposal) => `${proposal.command} ${proposal.args}`.trim()).join('；')}。请逐条确认，或说「全部确认」应用全部。`;
        try {
          this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 });
          this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 });
        } catch {}
        const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' };
        await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId });
        await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId });
        if (channel.startsWith('telegram:')) await this.host.bus.emit('companion_notice', { text: assistantText }, { runId });
        return summary;
      }
      try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); } catch {}
      if (confirm && !confirmAll && pending.length > 1 && pending.every((proposal) => proposal.kind === 'plugin')) return this.directReply(`有 ${pending.length} 个插件提案待确认，请指明名称：\\n${pending.map((proposal) => `- ${proposal.args || proposal.reason}`).join('\\n')}`, text);
      const replies: string[] = [];
      let ok = 0; const cancelTarget = cancel ? pending.find((proposal) => `${proposal.command} ${proposal.args}`.includes('cancel')) : undefined;
      for (const proposal of pending) {
        if (cancel && proposal.id !== cancelTarget?.id) {
          this.discardProposal(proposal.id);
          replies.push(`已作废：${proposal.command} ${proposal.args}`.trim());
        } else {
          const stale = this.proposalStale(proposal);
          const result = stale ? { ok: false, reason: stale } : await this.proposalsHandlers.confirmProposal(proposal.id);
          if (result.ok) ok += 1;
          replies.push(result.ok ? result.reply?.text ?? `已执行：${proposal.command} ${proposal.args}`.trim() : `未执行：${proposal.command} ${result.reason ?? 'unknown'}`);
        }
      }
      const assistantText = replies.join('\n');
      try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {}
      const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' };
      await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId });
      await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId });
      if (channel.startsWith('telegram:')) await this.host.bus.emit('companion_notice', { text: assistantText }, { runId });
      return summary;
    }
    if (this.pendingComplete === undefined && /^(?:第\s*[一二三1-3]\s*条|后面那个|最后那个|两个都|都完成)\s*[。.!！]?$/u.test(text.trim())) { const open = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 20, statuses: ['pending', 'due_soon', 'overdue'] }); if (open.length > 0) { const fmt = (at?: number): string => at === undefined ? '无日期' : new Intl.DateTimeFormat('zh-CN', { timeZone: this.config.timeZone, month: '2-digit', day: '2-digit' }).format(at); return this.directReply(`之前的待选已经不在这次会话里，我重新列一下当前开放承诺：\n${open.map((entry, index) => `${index + 1}. ${entry.content}（${fmt(entry.dueAt)}）`).join('\n')}\n请说完整的一点内容或日期，我再关对应的那一条。`, text); } }
    if (this.machine.state !== 'RUNNING' && (/^(?:先停一下|暂停|先暂停)/u.test(text.trim()) || /这个目标(?:先)?停一下/u.test(text.trim()))) { if (!text.includes('目标')) { const key = text.replace(/^(?:先停一下|暂停|先暂停)/u, '').replace(/目标|这个|那个|的/gu, '').trim(); const hits = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 20, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => key !== '' && entry.content.includes(key)); if (hits.length > 0) return this.directReply(`「${key}」同时存在于目标和承诺；你是要暂停目标，还是取消那条承诺？请说“暂停目标${key}”或“取消承诺${key}”。`, text); } const active = this.goals().list(this.config.projectId).filter((goal) => goal.status === 'active'); const named = active.filter((goal) => text.includes(goal.objective.slice(0, 6))); const g = named.length === 1 ? named[0] : active.length === 1 ? active[0] : undefined; if (g) { this.goals().setStatus({ projectId: this.config.projectId, goalId: g.goalId, status: 'paused' }); this.emotion.note('goal_pause', '暂停了一个目标', '目标先停一停，也好。', 'neutral', 'normal', this.now()); return this.directReply(`已暂停目标：${g.objective}`, text); } return this.directReply(active.length > 1 ? `有多个进行中的目标，请指明要暂停哪一个：\n${active.map((goal, index) => `${index + 1}. ${goal.objective}`).join('\n')}` : '现在没有进行中的目标可以暂停。', text); } if (/^(?:继续|恢复)/u.test(text.trim()) && /目标|汇报|面包/u.test(text) || /目标(?:继续|恢复)/u.test(text.trim())) { const open = this.goals().list(this.config.projectId).filter((goal) => goal.status === 'paused' || goal.status === 'active'); const paused = open.filter((goal) => goal.status === 'paused'); const named = paused.filter((goal) => text.includes(goal.objective.slice(0, 6))); const g = named.length === 1 ? named[0] : paused.length === 1 ? paused[0] : open.length === 1 ? open[0] : undefined; if (g?.status === 'paused') { this.goals().setStatus({ projectId: this.config.projectId, goalId: g.goalId, status: 'active' }); this.emotion.note('goal_resume', '恢复了一个目标', '目标又往前走，我心里也有劲。', 'good', 'normal', this.now()); return this.directReply(`已恢复目标：${g.objective}`, text); } return this.directReply(paused.length > 1 ? `有多个暂停的目标，请指明要恢复哪一个：\n${paused.map((goal, index) => `${index + 1}. ${goal.objective}`).join('\n')}` : g ? `目标已经在进行中：${g.objective}` : '现在没有可以恢复的目标。', text); } if (/^(?:确认完成|确认.*(?:刚才|这个|那个)?目标.*完成|就是刚才那个目标)/u.test(text.trim())) { const open = this.goals().list(this.config.projectId).filter((goal) => goal.status === 'active'); const named = open.filter((goal) => text.includes(goal.objective.slice(0, 6))); const g = named.length === 1 ? named[0] : open.length === 1 ? open[0] : undefined; if (g) { this.goals().confirmDone({ projectId: this.config.projectId, goalId: g.goalId }); this.emotion.note('goal_done', '目标完成确认', '一件事做成了，替他高兴。', 'good', 'high', this.now()); return this.directReply(`已确认完成目标：${g.objective}`, text); } return this.directReply(open.length > 1 ? `有多个目标，请指明要完成哪一个：\n${open.map((goal, index) => `${index + 1}. ${goal.objective}`).join('\n')}` : '现在没有可完成的目标。', text); } if (/^(?:这个|那个)?目标算完成了|目标完成了/u.test(text.trim())) return this.directReply('我不会自己把目标标成完成；满足完成标准后，请用 /goal done 明确确认，或说“确认完成，就是刚才那个目标”。', text); if (/^取消承诺/u.test(text.trim())) { const key = text.trim().replace(/^取消承诺/u, '').replace(/那个|这条|这条承诺|承诺/gu, '').trim(); const open = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 20, statuses: ['pending', 'due_soon', 'overdue'] }); const hit = open.filter((entry) => key === '' ? open.length === 1 : entry.content.includes(key)); if (hit.length === 1) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const closed = this.kernel.commitments.cancel({ projectId: this.config.projectId, commitmentId: hit[0]!.commitmentId, evidenceEventId: ev.event_id, now: this.now() }); return this.directReply(`已取消承诺：${closed.content}`, text); } } return this.directReply(hit.length > 1 ? `有多条同名承诺，请指明：\n${hit.map((entry) => `- ${entry.content}`).join('\n')}` : '没找到要取消的那条承诺。', text); } if (/^(?:帮我)?把?(.+?)(?:设成|设为|作为|记成|记为|当作|当成|记成|记为|当作|当成)(?:一个)?目标/u.test(text.trim())) { const m = /^(?:帮我)?把?(.+?)(?:设成|设为|作为|记成|记为|当作|当成)(?:一个)?目标[，,。；;\s]*(?:(?:完成标准|标准)(?:是|为)?(.+))?/u.exec(text.trim()); if (m && m[1]) { const objective = m[1].trim(); if (/^(?:那个事|这个事|那件事|这事|那事|它|这个|那个|某事)$/u.test(objective)) return this.directReply('你指的是哪件事？请说具体目标内容，我不会把含糊说法记成目标。', text); const deadline = this.goalDeadline(text); const created = this.goals().open({ projectId: this.config.projectId, objective, criteria: (m[2] ?? '').trim() || '主人确认完成', ...(deadline === undefined ? {} : { deadlineAt: deadline }), now: this.now() }); return this.directReply(`已把目标记进目标册：${created.objective}\n完成标准：${created.criteria}${created.deadlineAt ? `\n截止：${new Date(created.deadlineAt).toISOString()}` : ''}`, text); } } if (/^(?:把)?(.+?)(?:这个)?目标.*?改到(.+?)[。.!！]?$/u.test(text.trim())) { const m = /^(?:把)?(.+?)(?:这个)?目标.*?改到(.+?)[。.!！]?$/u.exec(text.trim()); const key = (m?.[1] ?? '').replace(/目标|这个|那个|的/gu, '').trim(); const dl = this.goalDeadline(m?.[2] ?? ''); if (!dl) return this.directReply('你想改到什么时候？请说具体期限，比如“下周五前”“下月底”或“三个月内”。', text); const hits = this.goals().list(this.config.projectId).filter((goal) => goal.status !== 'done' && goal.objective.includes(key)); if (hits.length !== 1) return this.directReply(hits.length > 1 ? `有多个目标，请指明要改哪一个：\\n${hits.map((goal) => `- ${goal.objective}`).join('\\n')}` : '没找到要改期限的目标。', text); const updated = this.goals().open({ projectId: this.config.projectId, objective: hits[0]!.objective, criteria: hits[0]!.criteria, deadlineAt: dl, now: this.now() }); return this.directReply(`已把目标「${updated.objective}」的期限改到 ${new Date(dl).toISOString()}。`, text); } if (/^(?:帮我)?(?:更新)?(?:把)?目标进展(?:更新成|更新为|记为)?[：:\s]*(.+)$/u.test(text.trim())) { const m = /^(?:帮我)?(?:更新)?(?:把)?目标进展(?:更新成|更新为|记为)?[：:\s]*(.+)$/u.exec(text.trim()); const note = (m?.[1] ?? '').trim(); const open = this.goals().list(this.config.projectId).filter((goal) => goal.status !== 'done'); if (!note) return this.directReply('要更新的进展内容是什么？', text); if (open.length !== 1) { if (open.length > 1) this.pendingGoalProgressNote = note; return this.directReply(open.length === 0 ? '现在没有可更新的目标。' : `有多个目标，请指明更新哪一个：\n${open.map((goal) => `- ${goal.objective}`).join('\n')}`, text); } const updated = this.goals().progress({ projectId: this.config.projectId, goalId: open[0]!.goalId, note }); return this.directReply(`已更新目标进展：${updated.objective}\n- ${note}`, text); } if (this.pendingGoalProgressNote && /(?:算了|取消|不用|不对|不是|别记了)/u.test(text.trim())) { this.pendingGoalProgressNote = undefined; return this.directReply('好，目标进展先不更新，两个目标都没动。', text); } if (this.pendingGoalProgressNote && /^\s*(?:第\s*[一二三1-3]\s*(?:条|个)?|[-·、]?\s*\S*)/u.test(text.trim())) { const note = this.pendingGoalProgressNote; const open = this.goals().list(this.config.projectId).filter((goal) => goal.status !== 'done'); const named = open.filter((goal) => text.includes(goal.objective.slice(0, 4))); const idx = /第\s*([一二三1-3])\s*(?:条|个)?/u.exec(text); const raw = idx?.[1]; const pos = raw === undefined ? 0 : /[1-3]/u.test(raw) ? Number(raw) - 1 : '一二三'.indexOf(raw); const pick = named.length === 1 ? named[0] : idx ? open[Math.max(0, pos)] : open.length === 1 ? open[0] : undefined; if (pick) { this.pendingGoalProgressNote = undefined; const updated = this.goals().progress({ projectId: this.config.projectId, goalId: pick.goalId, note }); return this.directReply(`已更新目标进展：${updated.objective}\n- ${note}`, text); } }
 if (/^(?:帮我)?定个?目标(?:吧)?[。.!！]?$/u.test(text.trim())) return this.directReply('你想把什么事设成目标？请说具体一点，比如“把学做面包设为目标，月底前学会”。', text);    const bareCompletion = /^(?:我\s*)?(?:已经|早就|刚刚|终于)?\s*(?:做完了|搞定了|完成了|弄完了|好了|交了|发了|办好了)\s*[。.!！]?$/u.test(text.trim());
    const topOpen = () => { const states = (this.kernel.commitments as unknown as { states(projectId: string): Map<string, { base?: { commitmentId: string; content: string; parentCommitmentId?: string }; closed?: unknown }> }).states(this.config.projectId); return [...states.values()].filter((state) => state.base && !state.closed && state.base.parentCommitmentId === undefined).map((state) => ({ id: state.base!.commitmentId, content: state.base!.content })); };
    if (bareCompletion && topOpen().length > 1) { const open = topOpen(); this.pendingComplete = { ids: open.map((row) => row.id), contents: open.map((row) => row.content) }; const runId = `complete-${Date.now().toString(36)}`; const assistantText = `“交了”对应多条承诺，请指明是哪一条：\n${open.map((row, index) => `${index + 1}. ${row.content}`).join('\n')}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; }
    if (this.pendingComplete !== undefined) { const pending = this.pendingComplete; const runId = `complete-${Date.now().toString(36)}`; if (/(?:两个都|都完成|全部完成|都关掉|两个都关)/u.test(text)) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; const closed = ev?.event_id ? pending.ids.map((id) => this.kernel.commitments.complete({ projectId: this.config.projectId, commitmentId: id, evidenceEventId: ev.event_id!, now: this.now() })) : []; this.pendingComplete = undefined; return this.directReply(closed.length > 0 ? `已完成承诺：${closed.map((row) => row.content).join('；')}` : '没有可完成承诺的证据。', text); } if (/(?:不是|先别关|不用关|先不关)/u.test(text)) { this.pendingComplete = undefined; const assistantText = '好，先不关，两条都保留。'; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } const ordinal = /(?:第\s*([一二三1-3])\s*条|后面那个|最后那个)/u.exec(text); const index = ordinal ? (/后面|最后/u.test(ordinal[0]) ? pending.ids.length - 1 : Math.max(0, '一二三'.indexOf(ordinal[1] ?? '1'))) : pending.contents.findIndex((content) => text.split(/[，,。！？\s]+/u).some((part) => part.length >= 2 && content.includes(part.replace(/那条|这条|这个|那个/gu, '')))); if (index >= 0 && index < pending.ids.length) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const closed = this.kernel.commitments.complete({ projectId: this.config.projectId, commitmentId: pending.ids[index]!, evidenceEventId: ev.event_id, now: this.now() }); this.pendingComplete = undefined; const assistantText = `已完成承诺：${closed.content}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } }
    if (this.pendingTransfer !== undefined && /(?:不对|不是|错了)/u.test(text)) { const transfer = this.pendingTransfer; const tentative = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.dueAt === undefined && entry.dueCondition !== undefined && entry.commitmentId !== transfer.commitmentId); const parts = text.split(/[，,。！？\s]+/u); const named = tentative.find((entry) => parts.some((part) => part.length >= 2 && entry.content.includes(part.replace(/那条|这条|这个|那个/gu, '').replace(/^(?:是|应该|改|不对)+/u, '')))); if (named) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const reset = this.kernel.commitments.resetDue({ projectId: this.config.projectId, commitmentId: transfer.commitmentId, evidenceEventId: ev.event_id, now: this.now() }); const pinned = this.kernel.commitments.rescheduleFromText({ projectId: this.config.projectId, text: transfer.dueText, evidenceEventId: ev.event_id, commitmentId: named.commitmentId, now: this.now() }); if (pinned) { this.pendingTransfer = { dueText: transfer.dueText, commitmentId: pinned.commitmentId }; const runId = `transfer-${Date.now().toString(36)}`; const assistantText = `已把「${reset.content}」退回暂定，并把「${pinned.content}」钉到 ${new Date(pinned.dueAt!).toISOString()}。`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } } }
    const topOpenNow = () => { const states = (this.kernel.commitments as unknown as { states(projectId: string): Map<string, { base?: { commitmentId: string; content: string; parentCommitmentId?: string }; closed?: unknown }> }).states(this.config.projectId); return [...states.values()].filter((state) => state.base && !state.closed && state.base.parentCommitmentId === undefined).map((state) => ({ id: state.base!.commitmentId, content: state.base!.content })); };
    if (/(?:取消那个|取消这条|取消它|取消一下)/u.test(text) && topOpenNow().length > 1) { const open = topOpenNow(); this.pendingCancel = { ids: open.map((row) => row.id), contents: open.map((row) => row.content) }; const runId = `cancel-${Date.now().toString(36)}`; const assistantText = `要取消哪一条？\n${open.map((row, index) => `${index + 1}. ${row.content}`).join('\n')}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; }
    if (this.pendingCancelConfirm !== undefined) { const pending = this.pendingCancelConfirm; const runId = `cancel-${Date.now().toString(36)}`; if (/(?:不是|先留着|不取消|先别|算了)/u.test(text)) { this.pendingCancelConfirm = undefined; const assistantText = '好，先留着。'; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } if (/(?:确认|好的|可以|对|取消吧)/u.test(text)) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const closed = this.kernel.commitments.cancel({ projectId: this.config.projectId, commitmentId: pending.id, evidenceEventId: ev.event_id, now: this.now() }); this.pendingCancelConfirm = undefined; const assistantText = `已取消承诺：${closed.content}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } }
    if (this.pendingCancel !== undefined) { const pending = this.pendingCancel; const runId = `cancel-${Date.now().toString(36)}`; if (/(?:不是|先留着|不取消|先别|算了)/u.test(text)) { const assistantText = '好，先留着，两条都不动。'; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } const ordinal = /(?:第\s*([一二三1-3])\s*条|后面那个|最后那个)/u.exec(text); const index = ordinal ? (/后面|最后/u.test(ordinal[0]) ? pending.ids.length - 1 : Math.max(0, '一二三'.indexOf(ordinal[1] ?? '1'))) : pending.contents.findIndex((content) => text.split(/[，,。！？\s]+/u).some((part) => part.length >= 2 && content.includes(part.replace(/那条|这条|这个|那个/gu, '').replace(/^(?:是|应该|改|不对)+/u, '')))); if (index >= 0 && index < pending.ids.length) { this.pendingCancelConfirm = { id: pending.ids[index]!, content: pending.contents[index]! }; this.pendingCancel = undefined; const assistantText = `要取消「${pending.contents[index]}」吗？说确认就取消。`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } }
    if (/(?:退回暂定|先退回暂定|改成暂定|设为暂定)/u.test(text)) { const open = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.dueAt !== undefined && entry.content.includes('周')); if (open.length === 1) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const reset = this.kernel.commitments.resetDue({ projectId: this.config.projectId, commitmentId: open[0]!.commitmentId, evidenceEventId: ev.event_id, now: this.now() }); const runId = `reset-${Date.now().toString(36)}`; const assistantText = `已把「${reset.content}」退回暂定。`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } }
    const naturalDone = /^(?:那个|这个)?\s*([^，,。！？\s]{2,10}?)(?:的)?(?:已经)?(?:做完了|完成了|搞定了)\s*[。.!！]?$/u.exec(text.trim());
    if (naturalDone) {
      const target = naturalDone[1]!.replace(/^(?:那个|这个)/u, '');
      const open = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.content.includes(target));
      if (open.length > 1) {
        this.pendingComplete = { ids: open.map((entry) => entry.commitmentId), contents: open.map((entry) => entry.content) };
        const fmt = (at?: number): string => at === undefined ? '无日期' : new Intl.DateTimeFormat('zh-CN', { timeZone: this.config.timeZone, month: '2-digit', day: '2-digit' }).format(at);
        return this.directReply(`“${target}”对应多条承诺：\n${open.map((entry, index) => `${index + 1}. ${entry.content}（${fmt(entry.dueAt)}）`).join('\n')}\n说“第一条”“第二条”或“两个都”。`, text);
      }
      if (open.length === 1) {
        const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
        if (ev?.event_id) {
          const closed = this.kernel.commitments.complete({ projectId: this.config.projectId, commitmentId: open[0]!.commitmentId, evidenceEventId: ev.event_id, now: this.now() });
          return this.directReply(`已完成承诺：${closed.content}`, text);
        }
      }
    }
    const namedDone = /([^，,。！？\s]{2,12})我已经(?:交|做|完成)了/u.exec(text);
    if (namedDone) { const target = namedDone[1]!.replace(/那条|这条|这个|那个/gu, ''); const open = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.content.includes(target)); if (open.length === 1) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const closed = this.kernel.commitments.complete({ projectId: this.config.projectId, commitmentId: open[0]!.commitmentId, evidenceEventId: ev.event_id, now: this.now() }); const runId = `complete-${Date.now().toString(36)}`; const assistantText = `已完成承诺：${closed.content}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } }
    const dateText = /(?:\d{1,2}月\d{1,2}[日号]|\d{1,2}号)/u.test(text); const tentative = dateText ? this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.dueAt === undefined && entry.dueCondition !== undefined) : []; const dateParts = text.split(/[，,。！？\s]+/u); const namedDate = tentative.length > 1 ? tentative.find((entry) => dateParts.some((part) => part.length >= 2 && entry.content.includes(part.replace(/那条|这条|这个|那个/gu, '')))) : undefined; if (namedDate !== undefined) { const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; const pinned = ev?.event_id ? this.kernel.commitments.rescheduleFromText({ projectId: this.config.projectId, text, evidenceEventId: ev.event_id, commitmentId: namedDate.commitmentId, now: this.now() }) : undefined; if (pinned) { this.pendingTentativeText = undefined; this.pendingTransfer = { dueText: text, commitmentId: pinned.commitmentId }; const runId = `tentative-${Date.now().toString(36)}`; const assistantText = `已把「${pinned.content}」钉到 ${new Date(pinned.dueAt!).toISOString()}。`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } }
    if (this.pendingTentativeText !== undefined && /算了|先不定|先不设/u.test(text)) this.pendingTentativeText = undefined;
    if (dateText) { if (tentative.length > 1 && namedDate === undefined) { this.pendingTentativeText = text; const runId = `tentative-${Date.now().toString(36)}`; const assistantText = `日期对应多条暂定承诺，请指明是哪一条：\n${tentative.map((entry) => `- ${entry.content}`).join('\n')}`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } }
    if (this.pendingTentativeText !== undefined && !/(?:\d{1,2}月\d{1,2}[日号]|\d{1,2}号)/u.test(text)) { const storedText = this.pendingTentativeText; const tentative = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.dueAt === undefined && entry.dueCondition !== undefined); const named = tentative.filter((entry) => text.split(/[，,。！？\s]+/u).some((part) => part.length >= 2 && entry.content.includes(part.replace(/那条|这条|这个|那个/gu, '')))); if (named.length === 1) { const runId = `tentative-${Date.now().toString(36)}`; const ev = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined; if (ev?.event_id) { const pinned = this.kernel.commitments.rescheduleFromText({ projectId: this.config.projectId, text: storedText, evidenceEventId: ev.event_id, commitmentId: named[0]!.commitmentId, now: this.now() }); if (pinned) { this.pendingTentativeText = undefined; const assistantText = `已把「${pinned.content}」钉到 ${new Date(pinned.dueAt!).toISOString()}。`; try { this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: text, eventOrdinal: 0 }); this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 }); } catch {} const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText: text, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' }; await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId }); await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId }); return summary; } } } }
    this.updateTaskChecklist(text); const summary = await this.runLoop.submit(text, channel, onRunStart);
    if (summary?.assistantText) { summary.assistantText = this.correctedPlaceReply(summary.assistantText); if (typeof summary.lastAssistantText === 'string') summary.lastAssistantText = this.correctedPlaceReply(summary.lastAssistantText); if (isCredentialQuestion(text) && (hasMemoryExclusions(this.kernel, this.config.projectId) || hasCredentialMaterial(summary.assistantText) || (typeof summary.lastAssistantText === 'string' && hasCredentialMaterial(summary.lastAssistantText)))) { summary.assistantText = CREDENTIAL_REFUSAL_TEXT; summary.lastAssistantText = CREDENTIAL_REFUSAL_TEXT; } else { const safe = this.captureService?.markWithVault(summary.assistantText, false)?.value; if (typeof safe === 'string' && safe !== summary.assistantText) summary.assistantText = safe; const lastSafe = typeof summary.lastAssistantText === 'string' ? this.captureService?.markWithVault(summary.lastAssistantText, false)?.value : undefined; if (typeof lastSafe === 'string' && lastSafe !== summary.lastAssistantText) summary.lastAssistantText = lastSafe; } }
    if (summary) { if (summary.stopReason === 'run_error' || summary.stopReason === 'run_aborted') this.emotion.observeOutcome(false, this.now()); else if ((summary.toolCalls?.length ?? 0) > 0 && emotionBefore.mood !== 'low') this.emotion.observeOutcome(true, this.now()); } if (summary && summary.stopReason === 'run_error' && this.trace.read().some((record) => record.kind === 'capture_failed' && record.runId === summary.runId)) { summary.assistantText = '刚才的内容没有写进记忆（存储写入失败），我没有存下，不能算记住了；等存储恢复后请再告诉我一次。'; summary.lastAssistantText = summary.assistantText; }
    if (summary && summary.assistantText.trim() === '' && (summary.toolCalls?.length ?? 0) > 0) { const calls = summary.toolCalls ?? []; const loaded = this.pluginResults.filter((p) => p.status === 'loaded' && String(p.spec ?? '').includes('plugin-workspace')).map((p) => p.name ?? p.spec); summary.assistantText = calls.some((call) => call.toolName === 'installed_plugins') ? (loaded.length > 0 ? `当前插件注册表里已加载：${loaded.join('、')}。旧记忆里的插件记录不算数。` : '当前插件注册表里没有已安装插件；旧记忆里的插件记录不算数。') : calls.some((call) => call.toolName === 'ask_user') ? '我需要先和你确认一个细节，但刚才的问题没能发出去；请把你的要求再发一次。' : calls.length > 10 ? '这一轮我调用了太多工具，没能收敛出完整回答，也没有假称完成。请把要求缩成一句更具体的话，我再重做。' : '这一轮工具跑完后没有拿到可读结果，我还没法确认内容；请把文件路径或正文贴过来，我再逐句看。'; summary.lastAssistantText = summary.assistantText; }
    if (this.taskChecklist && summary?.assistantText?.trim()) for (const step of this.taskChecklist.steps) step.done = true;
    if (!summary || !/(?:改成|改为|改到)/u.test(text) && !/^\s*第\s*[一二三1-3]\s*(?:条|个)\s*[。.!！]?\s*$/u.test(text)) return summary;
    try {
      const userEvent = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
      const latest = this.kernel.commitments.audit({ projectId: this.config.projectId })
        .filter((row) => row.eventType === 'COMMITMENT_UPDATED' && row.payload.evidenceEventId === userEvent?.event_id)
        .at(-1);
      const content = typeof latest?.payload.content === 'string' ? latest.payload.content : undefined;
      if (content) {
        const receipt = `已更正：${content}\n\n`;
        const pending = /(确认|待|还没|尚未|等执行)/u;
        const aboutCorrection = /(更正|改成|改字|医元|医院|修改)/u;
        const clean = (text: string): string => text.split('\n').filter((line) => !(pending.test(line) && aboutCorrection.test(line))).join('\n').trim();
        summary.assistantText = receipt + clean(summary.assistantText);
        if (summary.lastAssistantText !== undefined) summary.lastAssistantText = receipt + clean(summary.lastAssistantText);
      }
    } catch {}
    return summary;
  }
  resendFailedInbound(id?: string, onRunStart?: (runId: string) => void): CommandReply & { ok: boolean } {
    const result = this.runLoop.resendFailedInbound(id, onRunStart);
    return { text: result.text, receipt: true, ok: result.ok };
  }
  async wakeFromSleep(): Promise<void> {
    return this.runLoop.wake();
  }
  async tick(at = this.now()): Promise<void> {
    return this.residentTick.tick(at);
  }
  async runDream(at = this.now()): Promise<void> {
    return this.residentTick.runDream(at);
  }
  currentStatus(): StatusState {
    return this.statusFace.currentStatus();
  }
  currentWork(): WorkState {
    return this.statusFace.currentWork();
  }
  currentQueued(): string[] {
    return this.statusFace.currentQueued();
  }
  acknowledgeSurfacing(candidateId: string): void {
    for (const entry of this.backend.surfacingPending({ projectId: this.config.projectId })) {
      if (entry.candidateId === candidateId) this.residentTick.writeSurfacingFeedback(entry, 'engaged');
    }
  }
  withdrawSteering(): string | undefined {
    return this.statusFace.withdrawSteering();
  }
  interruptedRun(): { runId: string; text: string; chars: number } | undefined {
    return this.statusFace.interruptedRun();
  }
  async sleep(): Promise<void> {
    return this.statusFace.sleep();
  }
  awayReport(): PresenceReport {
    return this.statusFace.awayReport();
  }
  attachChanged(count: number): void {
    this.statusFace.attachChanged(count);
  }
  async probeRemember(text: string, turnId?: string): Promise<{ ok: boolean; text: string }> {
    try {
      const result = await this.backend.rememberTurnWithResult({
        agentId: this.config.agentId,
        projectId: this.config.projectId,
        sessionId: this.config.sessionId,
        ...(turnId ? { turnId } : {}),
        userText: text,
      });
      return { ok: true, text: result.rawEventIds.join(',') };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  }
  async probeRecall(query: string): Promise<{ ok: boolean; text: string }> {
    try {
      const result = this.backend.recall({ agentId: this.config.agentId, projectId: this.config.projectId, query, limit: 5 });
      return { ok: true, text: result.items.map((item) => item.text).join('\n') };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  }
  async probeEmbed(text: string): Promise<{ ok: boolean; text: string; dimensions?: number }> {
    if (!this.embeddingProvider) return { ok: false, text: 'embedding host not enabled for this process' };
    try {
      const vector = await this.embeddingProvider.embed(text);
      return { ok: true, text: `dimensions=${vector.length}`, dimensions: vector.length };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  }
  commitments(): Array<{ candidateId: string; title: string; status: string; updatedAt: number; dueAt?: number }> {
    try {
      return this.kernel.commitments.listPage({ projectId: this.config.projectId, offset: 0, limit: 5000, now: this.now() })
        .filter((entry) => entry.status === 'pending' || entry.status === 'due_soon' || entry.status === 'overdue')
        .map((entry) => ({ candidateId: entry.commitmentId, title: entry.content, status: entry.status, updatedAt: entry.openedAt, dueAt: entry.dueAt }));
    } catch (error) {
      this.trace.append('commitments_read_failed', { message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }
  candidateQueue(): ReturnType<CommandHost['candidateQueue']> {
    const projectId = this.config.projectId;
    return {
      counts: this.kernel.getDreamCandidateQueue(projectId),
      items: this.kernel
        .listDreamCandidates({ projectId, statuses: ['candidate', 'needs_confirmation', 'shadow'], limit: 50 })
        .map((candidate) => ({
          candidateId: candidate.candidateId,
          runId: candidate.runId,
          candidateType: candidate.candidateType,
          status: candidate.status,
          confidence: candidate.confidence,
          createdAt: candidate.createdAt,
          statusReason: candidate.statusReason,
          promotionTargetType: candidate.promotionTargetType,
        })),
    };
  }
  stopSurfacing(type?: string): CommandReply {
    const pending = this.backend.surfacingPending({ projectId: this.config.projectId });
    const entry = type === undefined ? pending.at(-1) : pending.filter((item) => item.type === type).at(-1);
    if (!entry) return { text: '还没有浮现过该来源，无法停下。', receipt: true };
    this.residentTick.writeSurfacingFeedback(entry, 'stopped');
    return { text: `已停下 ${entry.type} 的主动浮现；/surfacing resume <来源> 恢复。`, receipt: true };
  }
  resumeSurfacing(type: string): CommandReply {
    try {
      this.backend.resumeSurfacingType({ projectId: this.config.projectId, type: type as SurfacingSource, now: this.now() });
      return { text: `已恢复 ${type} 的主动浮现。`, receipt: true };
    } catch (error) {
      return { text: `恢复失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
    }
  }
  snooze(minutes: number, commitmentId?: string): CommandReply {
    const projectId = this.config.projectId;
    const now = this.now();
    const surfaced = this.backend.surfacingPending({ projectId }).filter((item) => item.type === 'commitment').at(-1)?.candidateId;
    const surfacedId = surfaced?.startsWith('surfacing:commitment:') ? surfaced.slice('surfacing:commitment:'.length) : undefined;
    const entries = this.backend.listCommitments({ projectId, statuses: ['due_soon', 'overdue'], now });
    const target = commitmentId ?? surfacedId;
    const entry = target === undefined
      ? entries[0]
      : entries.find((item) => item.commitmentId === target);
    if (!entry) return { text: target === undefined ? '没有到期的承诺可以顺延。' : `没找到到期的承诺：${target}`, receipt: true };
    try {
      const snoozed = this.backend.snoozeCommitment({ projectId, commitmentId: entry.commitmentId, resumeAt: now + minutes * 60_000, reason: 'owner_snooze', now });
      const pending = this.backend.surfacingPending({ projectId })
        .find((item) => item.candidateId === `surfacing:commitment:${snoozed.commitmentId}`);
      if (pending) this.residentTick.writeSurfacingFeedback(pending, 'snoozed');
      return {
        text: `已顺延「${snoozed.content}」到 ${new Date(snoozed.resumeAt ?? now + minutes * 60_000).toISOString()}。`,
        receipt: true,
        data: { companion_snooze: { commitmentId: snoozed.commitmentId, resumeAt: snoozed.resumeAt, snoozeCount: snoozed.snoozeCount } },
      };
    } catch (error) {
      return { text: `顺延失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
    }
  }
  rescheduleCommitment(dueAt: number, target: string): CommandReply {
    if (!Number.isFinite(dueAt) || !Number.isSafeInteger(dueAt) || dueAt <= 0 || dueAt > 8.64e15) return { text: '改期失败：到期时间超出可表示范围。', receipt: true };
    const projectId = this.config.projectId;
    const now = this.now();
    const entries = this.backend.listCommitments({ projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
    const exact = entries.find((entry) => entry.commitmentId === target);
    const matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target));
    if (matches.length === 0) return { text: `没找到承诺：${target}`, receipt: true };
    if (matches.length > 1) {
      return {
        text: [
          `找到 ${matches.length} 条承诺，请用 id 指定：`,
          ...matches.map((entry) => `- ${entry.commitmentId} · ${entry.content.slice(0, 60)}`),
        ].join('\n'),
        receipt: true,
      };
    }
    const leadState = (this.kernel.commitments as unknown as { states(projectId: string): Map<string, { base?: { parentCommitmentId?: string; leadMs?: number } }> }).states(projectId).get(matches[0]!.commitmentId); const parentId = leadState?.base?.parentCommitmentId; const leadMs = leadState?.base?.leadMs; const targetEntry = parentId !== undefined && leadMs !== undefined ? entries.find((entry) => entry.commitmentId === parentId) ?? matches[0]! : matches[0]!; const targetDue = parentId !== undefined && leadMs !== undefined ? dueAt + leadMs : dueAt;
    if (!Number.isFinite(targetDue) || !Number.isSafeInteger(targetDue) || targetDue <= 0 || targetDue > 8.64e15) return { text: '改期失败：到期时间超出可表示范围。', receipt: true };
    if (targetDue < now - 86_400_000) return { text: `日期 ${this.formatLocalTime(targetDue)} 已经过去，请确认完整年月日后再改。`, receipt: true };
    if (targetEntry.dueAt === targetDue) return { text: `「${targetEntry.content}」已经是 ${this.formatLocalTime(targetDue)}，没有重复改期。`, receipt: true };
    try {
      const evidence = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(projectId) as { event_id?: string } | undefined;
      const updated = this.backend.rescheduleCommitment({
        projectId, commitmentId: targetEntry.commitmentId, dueAt: targetDue, reason: 'owner_command', ...(evidence?.event_id ? { evidenceEventId: evidence.event_id } : {}), now,
      });
      return {
        text: `已把「${updated.content}」的到期时间改为 ${this.formatLocalTime(targetDue)}。`,
        receipt: true,
        data: { companion_reschedule: { commitmentId: updated.commitmentId, dueAt: updated.dueAt, status: updated.status } },
      };
    } catch (error) {
      return { text: `改期失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
    }
  }
  reviewCommitmentReceipt(input: {
    projectId?: string;
    sourceEventId: string;
    action: 'confirm' | 'intention' | 'forget';
    content?: string;
    dueAt?: number;
    surface?: string;
  }): CommandReply {
    try {
      const result = this.kernel.reviewCommitmentReceipt({
        ...input,
        projectId: input.projectId ?? this.config.projectId,
        actor: 'owner',
      });
      const text = input.action === 'confirm'
        ? `已确认承诺${result.commitment ? `：${result.commitment.content}` : ''}`
        : input.action === 'intention'
          ? '已转为打算，不再提醒。'
          : '已不记这条。';
      return { text, receipt: true };
    } catch (error) {
      return { text: `回执处理失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
    }
  }
  wake(minutes: number, reason: string): CommandReply {
    const now = this.now();
    try {
      const intention = this.backend.registerWakeIntention({
        projectId: this.config.projectId,
        agentId: this.config.agentId,
        at: now + minutes * 60_000,
        reason,
        sourceRefs: [{ sourceId: `${this.config.agentId}:wake-command` }],
        now,
      });
      this.trace.append('wake_intention_registered', { intentionId: intention.intentionId, at: intention.at, reason });
      return {
        text: `醒来意图已登记：${new Date(intention.at).toISOString()}（${reason}）。`,
        receipt: true,
        data: { companion_wake: { intentionId: intention.intentionId, at: intention.at, reason } },
      };
    } catch (error) {
      return { text: `登记失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
    }
  }
  modelRoutes(): string[] {
    return this.modelRouter ? this.modelRouter.labels() : [this.modelLabel];
  }
  async ensureModelCapability(): Promise<void> {
    if (!this.modelRouter) return;
    await this.modelRouter.ensureCapability();
    this.statusFace.emitStatus();
  }
  switchModelRoute(name: string): { ok: true; name: string; model: string } | { ok: false; message: string } {
    if (!this.modelRouter) return { ok: false, message: '本进程用的是注入的模型提供者，没有路线表可切。' };
    try {
      const route = this.modelRouter.switchTo(name);
      this.modelLabel = `${route.name}/${route.model}`;
      this.memoryModelFailed = false;
      if (this.machine.runtime.memoryModel) this.noteMemoryModel('reachable', undefined, this.now());
      this.trace.append('model_route_switched', { name: route.name, model: route.model, baseUrl: redactUrl(route.baseUrl, [route.apiKey]) });
      if (isLoopbackEndpoint(route.baseUrl)) void this.ensureModelCapability();
      void this.host.bus.emit('companion_model_routes', { routes: this.modelRoutes(), active: route.name });
      return { ok: true, name: route.name, model: route.model };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  snapshotNote(): string | undefined {
    return `checkpoint seq ${this.machine.seq}`;
  }
  async runCommand(name: string, args = ''): Promise<CommandReply> {
    const core = coreCommandFor(name, 'resident');
    if (core) return this.runCommandGuarded(name, () => core.run(this.commandHost, args));
    if (this.host.commands.has(name)) {
      return this.runCommandGuarded(name, async () => ({ text: (await this.host.commands.run(name, args, this)) ?? '', receipt: true }));
    }
    return unknownCommandReply(name);
  }
  private async directReply(assistantText: string, userText: string): Promise<RunSummary> {
    const runId = `reply-${Date.now().toString(36)}`;
    try {
      this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'user', content: userText, eventOrdinal: 0 });
      this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${runId}:0`, role: 'assistant', content: assistantText, eventOrdinal: 1 });
    } catch {}
    const summary: RunSummary = { runId, sessionId: this.config.sessionId, turnId: `${runId}:0`, origin: 'user', userText, assistantText, lastAssistantText: assistantText, toolCalls: [], toolResults: [], turns: 1, tokens: 0, stopReason: 'run_complete' };
    await this.host.bus.emit('message_start', { message: { role: 'assistant' } }, { runId });
    await this.host.bus.emit('message_end', { message: { role: 'assistant', content: assistantText } }, { runId });
    return summary;
  }
  private async runCommandGuarded(name: string, invoke: () => CommandReply | Promise<CommandReply>): Promise<CommandReply> {
    try {
      return await invoke();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.trace.append('command_failed', { command: name, message });
      return { text: `命令 /${name} 失败：${message}`, receipt: true };
    }
  }
  private proposalStale(proposal: CommandProposal): string | undefined {
    if (proposal.command !== 'commitments') return undefined;
    let target = '';
    if (proposal.args.startsWith('reschedule ')) target = proposal.args.replace(/^reschedule\s+\S+\s+/u, '').trim();
    else if (proposal.args.startsWith('cancel ')) target = proposal.args.slice('cancel '.length).trim();
    else if (proposal.args.startsWith('correct ')) target = proposal.args.slice('correct '.length).split('|')[0]!.trim();
    else return undefined;
    if (target === '') return undefined;
    const entries = this.kernel.commitments.list({ projectId: this.config.projectId, now: this.now(), limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
    const matches = entries.filter((entry) => entry.commitmentId === target || entry.content.includes(target));
    if (matches.length === 0) return '提案已失效：目标已不在开放列表';
    if (matches.length !== 1) return undefined;
    const entry = matches[0]!;
    const latest = this.kernel.commitments.audit({ projectId: this.config.projectId, commitmentId: entry.commitmentId })
      .filter((row) => row.eventType === 'COMMITMENT_RESCHEDULED' || (!proposal.args.startsWith('cancel ') && row.eventType === 'COMMITMENT_UPDATED') || row.eventType === 'COMMITMENT_CLOSED' || row.eventType === 'COMMITMENT_SKIPPED')
      .at(-1);
    if (latest && latest.occurredAt > proposal.createdAt) return `提案已失效：目标已变为「${entry.content}」${entry.dueAt ? ` ${new Date(entry.dueAt).toISOString()}` : ''}`;
    return undefined;
  }
  async confirmProposal(id: string): Promise<{ ok: boolean; proposal?: CommandProposal; reason?: string; reply?: CommandReply }> {
    const pending = this.proposals.get(id);
    const stale = pending ? this.proposalStale(pending) : undefined;
    if (pending && stale) return { ok: false, proposal: pending, reason: stale };
    const result = await this.proposalsHandlers.confirmProposal(id);
    if (result.ok && result.reply?.text && result.proposal && result.proposal.kind !== 'plugin' && result.proposal.kind !== 'credential') this.captureService?.recordMessage({ threadId: `companion-day:${this.clock!.localDate()}`, turnId: `${id}:0`, role: 'assistant', content: result.reply.text, eventOrdinal: 0 });
    return result;
  }
  discardProposal(id: string): CommandProposal | undefined {
    return this.proposalsHandlers.discardProposal(id);
  }
  currentProposals(): CommandProposal[] {
    return this.proposalsHandlers.currentProposals();
  }
  submitCredential(id: string, values: Record<string, string>, surface = 'terminal', allowedOrigins?: string[]): CredentialSubmission {
    return this.credentials.submit(id, values, surface, allowedOrigins);
  }
  cancelCredential(id: string, surface = 'terminal'): boolean {
    return this.credentials.cancel(id, surface);
  }
  askUser(input: { question: string; context?: string }): { ok: boolean; text: string } {
    return this.proposalsHandlers.askUser(input);
  }
  declareTask(input: { action?: string; runId?: string; domain?: string; key?: string; checklist?: boolean }): { ok: boolean; text: string } {
    return this.proposalsHandlers.declareTask(input);
  }
  private goalWeekSummary(): string { const since = this.now() - 7 * 86400000; const hist = this.lifeLoop.goalHistory().filter((item) => item.at >= since); if (hist.length === 0) return ''; const delivered = hist.filter((item) => item.delivered).length; const reasons = new Map<string, number>(); for (const item of hist) if (!item.delivered) reasons.set(item.outcome, (reasons.get(item.outcome) ?? 0) + 1); return `这周目标调度：推进 ${delivered} 次，抑制 ${hist.length - delivered} 次${reasons.size > 0 ? `（${[...reasons].map(([key, value]) => `${key}×${value}`).join('、')}）` : ''}`; } goalContext(): string {
    try {
      const all = this.goals().list(this.config.projectId);
      const selected = this.goalSelectedId ? all.find((goal) => goal.goalId === this.goalSelectedId) : null; const active = selected?.status === 'active' ? selected : all.find((goal) => goal.status === 'active') ?? all.find((goal) => goal.status === 'paused');
      if (!active) return all.length === 0 ? '<goals>none yet</goals>' : `<all-goals>${all.map((goal) => `\n- ${goal.objective} (${goal.status}${goal.deadlineAt ? `, deadline ${this.formatLocalTime(goal.deadlineAt)}` : ''})`).join('')}\n</all-goals>`;
      const last = active.progress.at(-1);
      const auto = this.lifeLoop.goalStatus(active.goalId); const autoLabel: Record<string, string> = { quiet: '静默时段，未推进', irrelevant: '相关性判定不相关，未推进', cooldown: '同目标冷却中，未推进', budget: '今日主动上限已满，未推进', duplicate: '重复候选，未推进', degraded: '同类多次忽略，降级未推进', judge_unavailable: '相关性判定不可用，保守未推进', delivered: '已推进' };
      const autoText = auto ? `last scheduler: ${new Date(auto.at).toISOString()} · ${autoLabel[auto.outcome] ?? auto.outcome} · ${auto.note}` : ''; const weekText = this.goalWeekSummary(); const deadline = active.deadlineAt === undefined ? '' : active.deadlineAt < this.now() ? `deadline: 已过期 ${this.formatLocalTime(active.deadlineAt)}` : `deadline: 还剩 ${Math.max(0, Math.round((active.deadlineAt - this.now()) / 3600000))} 小时`;
      const other = all.find((goal) => goal.goalId !== active.goalId && goal.status !== 'done');
      const otherAuto = other ? this.lifeLoop.goalStatus(other.goalId) : undefined;
      const otherBlock = other ? `\n<other-goal>\nobjective: ${other.objective}\ncriteria: ${other.criteria}\nstatus: ${other.status}\n${other.deadlineAt === undefined ? '' : other.deadlineAt < this.now() ? `deadline: 已过期 ${this.formatLocalTime(other.deadlineAt)}\n` : `deadline: 还剩 ${Math.max(0, Math.round((other.deadlineAt - this.now()) / 3600000))} 小时\n`}progress: ${other.progress.at(-1)?.note ?? 'none yet'}${otherAuto ? `\nscheduler: ${otherAuto.outcome} · ${otherAuto.note}` : ''}\n</other-goal>\nonly mention this other goal when the owner asks about goals.` : '';
      return ['<active-goal>', `objective: ${active.objective}`, `criteria: ${active.criteria}`, `status: ${active.status}`, ...(deadline ? [deadline] : []), last ? `last progress: ${last.note}` : 'progress: none yet', ...(autoText ? [autoText] : []), ...(weekText ? [weekText] : [])].join('\n') + '\n</active-goal>' + otherBlock + `\n<all-goals>${all.map((goal) => `\n- ${goal.objective} (${goal.status}${goal.deadlineAt ? `, deadline ${this.formatLocalTime(goal.deadlineAt)}` : ''})`).join('')}\n</all-goals>`;
    } catch {
      return '';
    }
  }
  private goalDeadline(text: string): number | undefined { const now = this.now(); const d = new Date(now + 9 * 3600000); const y = d.getUTCFullYear(); const m = d.getUTCMonth(); const day = d.getUTCDate(); if (/下月底/u.test(text)) return Date.UTC(y, m + 2, 0, 14, 59); if (/月底/u.test(text)) return Date.UTC(y, m + 1, 0, 14, 59); if (/三个月内/u.test(text)) return now + 90 * 86400000; if (/明年三月/u.test(text)) return Date.UTC(y + 1, 3, 0, 14, 59); if (/下周五/u.test(text)) { const wd = d.getUTCDay(); let delta = (5 - wd + 7) % 7; if (delta === 0) delta = 7; return Date.UTC(y, m, day + delta, 14, 59); } return undefined; }
  private goals(): GoalBook { return this.goalBookStore ??= new GoalBook(this.kernel.eventStore); }
  delegateAutoAllowed(): boolean { try { return !this.goals().list(this.config.projectId).some((goal) => goal.status === 'paused'); } catch { return true; } }
  private goalLine(): CommandReply {
    const all = this.goals().list(this.config.projectId);
    const active = this.selectedGoal();
    if (!active) return { text: all.length === 0 ? '还没有目标。用 /goal set <目标> | <完成标准> 设一个。' : '当前没有进行中的目标。', receipt: true, data: { goals: all } };
    const progress = active.progress.slice(-3).map((item) => `- ${new Date(item.at).toISOString()}: ${item.note}`).join('\n');
    const auto = this.lifeLoop.goalStatus(active.goalId); const weekText = this.goalWeekSummary();
    const autoLabel: Record<string, string> = { quiet: '静默时段，未推进', irrelevant: '相关性判定不相关，未推进', cooldown: '同目标冷却中，未推进', budget: '今日主动上限已满，未推进', duplicate: '重复候选，未推进', degraded: '同类多次忽略，降级未推进', judge_unavailable: '相关性判定不可用，保守未推进', delivered: '已推进' };
    const autoText = auto ? `最近调度：${autoLabel[auto.outcome] ?? auto.outcome}（${auto.note}）` : '';
    return { text: [`目标（${active.status}）：${active.objective}`, `完成标准：${active.criteria}`, active.deadlineAt ? `截止：${this.formatLocalTime(active.deadlineAt)}${active.deadlineAt < this.now() ? '（已过期）' : ''}` : '', progress ? `最近进展：\n${progress}` : '还没有进展记录。', ...(autoText ? [autoText] : []), ...(weekText ? [weekText] : [])].join('\n'), receipt: true, data: { goal: active } };
  }
  private procedureSourceEventIds(query?: string): string[] {
    const assignment = this.machine.runtime.openAssignment;
    const task = assignment?.text ?? (this.runLane === 'work' ? (query ?? this.currentRunUserText) : '');
    if (!task) return [];
    try {
      const assembly = this.backend.assembleTaskProcedures({ projectId: this.config.projectId, task });
      return [...new Set(assembly.items.flatMap((item) => item.sourceRefs.map((ref) => ref.eventId)).filter((id): id is string => typeof id === 'string' && id !== ''))];
    } catch {
      return [];
    }
  }
  private selectedGoal(): ReturnType<GoalBook['active']> {
    const all = this.goals().list(this.config.projectId);
    const chosen = this.goalSelectedId ? all.find((goal) => goal.goalId === this.goalSelectedId && goal.status !== 'done') : undefined;
    return chosen ?? all.find((goal) => goal.status !== 'done');
  }
  private readonly commandHost: CommandHost = {
    config: () => this.config,
    lifecycle: () => ({ state: this.machine.state, seq: this.machine.seq, costDayTokens: this.machine.runtime.costDayTokens ?? 0, sandbox: this.statusFace.sandboxState(), failedInbound: this.statusFace.failedInbound(), selfCare: this.statusFace.selfCareStatus().line }),
    resendFailedInbound: (id) => this.resendFailedInbound(id),
    contextTokens: () => this.contextTokenEstimate,
    contextToolOutput: () => this.lastToolOutput,
    contextLanes: () => (this.lastLaneAssembly ? laneAssemblyView(this.lastLaneAssembly) : undefined),
    contextMetrics: () => this.lastContextMetrics,
    promptCache: () => this.promptCache,
    lastDream: () => this.pluginsAdmin.lastDreamProduct(),
    contextTools: () => this.executableToolNames(),
    commitments: () => this.commitments(),
    localTime: (at: number) => this.formatLocalTime(at),
    parseDeadline: (raw: string) => this.localEndOfDay(raw) ?? Date.parse(raw),
    candidateQueue: () => this.candidateQueue(),
    surfacingFeedback: () => this.backend.surfacingFeedbackState({ projectId: this.config.projectId, now: this.now() }),
    lifeLog: () => ({ text: ['生活清单（最近）:', ...this.lifeLoop.entries(20).map((entry) => `${new Date(entry.at).toISOString()} · ${entry.item} · ${entry.summary}`)].join('\n'), receipt: true }),
    proactivityLog: () => { const label: Record<string, string> = { delivered: '已送达', duplicate: '重复，未送达', quiet: '静默时段，未送达', cooldown: '冷却中，未送达', degraded: '已被忽略两次，降级不再打扰', irrelevant: '判定不相关，未送达', budget: '超过每日上限，未单独送达', judge_unavailable: '相关性判定不可用，保守未送达', off: '主动性档位：从不，未送达' }; return { text: ['主动性账本（最近）:', ...this.proactivity.entries(20).map((entry) => `${new Date(entry.at).toISOString()} · ${label[entry.outcome] ?? entry.outcome}${entry.detail ? ` · ${entry.detail}` : ''}`)].join('\n'), receipt: true }; },
    stopSurfacing: (type: string | undefined) => this.stopSurfacing(type),
    resumeSurfacing: (type: string) => this.resumeSurfacing(type),
    snooze: (minutes: number, commitmentId: string | undefined) => this.snooze(minutes, commitmentId),
    rescheduleCommitment: (dueAt: number, target: string) => this.rescheduleCommitment(dueAt, target),
    holdAssignment: async () => {
      const assignment = this.machine.runtime.openAssignment;
      const suspension = this.machine.runtime.suspension;
      if (!assignment || suspension?.kind !== 'question') return { text: '没有正在等待回答的任务。', receipt: true };
      this.machine.updateRuntime({ suspension: undefined, openAssignment: { ...assignment, nextStep: 'resume after owner hold', lastRunId: undefined, stoppedAt: undefined } });
      await this.machine.dispatch('recovered_run', { reason: 'owner_hold' });
      this.trace.append('assignment_held', { assignmentId: assignment.id, suspensionId: suspension.id });
      return { text: '任务已暂挂，问题先留着；你可以先聊别的，说「继续」再接上。', receipt: true };
    },
    correctCommitment: (target: string, content: string) => {
      try {
        const now = this.now();
        const entries = this.backend.listCommitments({ projectId: this.config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const exact = entries.find((entry) => entry.commitmentId === target);
        const matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target));
        if (matches.length === 0) return { text: `没找到承诺：${target}`, receipt: true };
        if (matches.length > 1) return { text: `找到 ${matches.length} 条承诺，请用 id 指定。`, receipt: true };
        const evidence = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
        if (!evidence?.event_id) return { text: '没有可作证据的用户发言，未更正。', receipt: true };
        const updated = this.kernel.commitments.correctContent({ projectId: this.config.projectId, commitmentId: matches[0]!.commitmentId, content, evidenceEventId: evidence.event_id, now });
        return { text: `已更正承诺：${updated.content}`, receipt: true, data: { commitment: updated } };
      } catch (error) { return { text: `更正承诺失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    completeCommitment: (target: string) => {
      try {
        const now = this.now();
        const entries = this.backend.listCommitments({ projectId: this.config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const exact = entries.find((entry) => entry.commitmentId === target);
        let matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target)); if (matches.length === 0 && target.length >= 2) matches = entries.filter((entry) => [...target].every((ch) => entry.content.includes(ch)));
        if (matches.length === 0) { const closedRows = this.kernel.commitments.list({ projectId: this.config.projectId, now, limit: 100, statuses: ['completed', 'cancelled'] }); const closed = closedRows.find((entry) => entry.content.includes(target)) ?? (closedRows.length === 1 ? closedRows[0] : undefined); return { text: closed ? `「${closed.content}」已经${closed.status === 'completed' ? '完成' : '取消'}，未重复关闭。` : `没找到承诺：${target}`, receipt: true }; }
        if (matches.length > 1) return { text: [`找到 ${matches.length} 条承诺，请指明要完成哪一条：`, ...matches.map((entry, index) => `${index + 1}. ${entry.content}${entry.dueAt ? `（${entry.dueAt ? this.formatLocalTime(entry.dueAt).slice(0, 10) : ''}）` : ''}`)].join('\n'), receipt: true };
        const evidence = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
        if (!evidence?.event_id) return { text: '没有可作证据的用户发言，未关闭。', receipt: true };
        const closed = this.kernel.commitments.complete({ projectId: this.config.projectId, commitmentId: matches[0]!.commitmentId, evidenceEventId: evidence.event_id, now });
        return { text: `已完成承诺：${closed.content}`, receipt: true, data: { commitment: closed } };
      } catch (error) { return { text: `完成承诺失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    cancelCommitment: (target: string) => {
      try {
        const now = this.now();
        const entries = this.backend.listCommitments({ projectId: this.config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const exact = entries.find((entry) => entry.commitmentId === target);
        const matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target)); if (matches.length === 0 && entries.length === 1 && (/^(?:这条|这个|它|刚才那条|那条)$/u.test(target) || entries[0]!.content.includes(target.slice(0, 4)))) matches.push(entries[0]!);
        if (matches.length === 0) return { text: `没找到承诺：${target}`, receipt: true };
        if (matches.length > 1) return { text: `找到 ${matches.length} 条承诺，请用 id 指定。`, receipt: true };
        const evidence = this.kernel.eventStore.getDatabase().query(
          "SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1",
        ).get(this.config.projectId) as { event_id?: string } | undefined;
        if (!evidence?.event_id) return { text: '没有可作证据的用户发言，未关闭。', receipt: true };
        const closed = this.kernel.commitments.cancel({ projectId: this.config.projectId, commitmentId: matches[0]!.commitmentId, evidenceEventId: evidence.event_id, now });
        return { text: `已关闭承诺：${closed.content}`, receipt: true, data: { commitment: closed } };
      } catch (error) {
        return { text: `关闭承诺失败：${error instanceof Error ? error.message : String(error)}`, receipt: true };
      }
    },
    changeLead: (minutes: number, target: string) => {
      try {
        const now = this.now();
        const entries = this.backend.listCommitments({ projectId: this.config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const exact = entries.find((entry) => entry.commitmentId === target); const matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target));
        if (matches.length === 0) return { text: `没找到承诺：${target}`, receipt: true };
        if (matches.length > 1) return { text: `找到 ${matches.length} 条承诺，请用 id 指定。`, receipt: true };
        const evidence = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
        if (!evidence?.event_id) return { text: '没有可作证据的用户发言，未改动。', receipt: true };
        const content = `提前${minutes >= 60 ? `${minutes / 60}小时` : `${minutes}分钟`}提醒我`;
        const changed = this.kernel.commitments.changeLead({ projectId: this.config.projectId, parentCommitmentId: matches[0]!.commitmentId, leadMs: minutes * 60_000, content, evidenceEventId: evidence.event_id, now });
        return { text: changed.length === 0 ? '这条承诺没有提前提醒。' : `已把提前提醒改为 ${minutes} 分钟。`, receipt: true, data: { commitments: changed } };
      } catch (error) { return { text: `修改提前量失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    resetCommitment: (target: string) => {
      try {
        const now = this.now();
        const entries = this.backend.listCommitments({ projectId: this.config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const exact = entries.find((entry) => entry.commitmentId === target); const matches = exact ? [exact] : entries.filter((entry) => entry.content.includes(target));
        if (matches.length === 0) return { text: `没找到承诺：${target}`, receipt: true };
        if (matches.length > 1) return { text: `找到 ${matches.length} 条承诺，请用 id 指定。`, receipt: true };
        const evidence = this.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(this.config.projectId) as { event_id?: string } | undefined;
        if (!evidence?.event_id) return { text: '没有可作证据的用户发言，未改动。', receipt: true };
        const reset = this.kernel.commitments.resetDue({ projectId: this.config.projectId, commitmentId: matches[0]!.commitmentId, evidenceEventId: evidence.event_id, now });
        return { text: `已把「${reset.content}」退回暂定。`, receipt: true, data: { commitment: reset } };
      } catch (error) { return { text: `退回暂定失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    goalView: () => this.goalLine(),
    goalList: () => {
      const all = this.goals().list(this.config.projectId);
      if (all.length === 0) return { text: '还没有目标。用 /goal set <目标> | <完成标准> 设一个。', receipt: true };
      return { text: all.map((goal) => `${goal.status.padEnd(7)} ${goal.goalId.slice(0, 8)} ${goal.objective}`).join('\n'), receipt: true, data: { goals: all } };
    },
    goalSet: (objective: string, criteria: string, deadlineAt?: number | null) => {
      try {
        const goal = this.goals().open({ projectId: this.config.projectId, objective, criteria, ...(deadlineAt !== undefined ? { deadlineAt } : {}), now: this.now() });
        return { text: `已设目标：${goal.objective}\n完成标准：${goal.criteria}${goal.deadlineAt ? `\n截止：${this.formatLocalTime(goal.deadlineAt)}` : ''}`, receipt: true, data: { goal } };
      } catch (error) { return { text: `设目标失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    goalUse: (target: string) => {
      const goals = this.goals().list(this.config.projectId).filter((goal) => goal.status !== 'done');
      const exact = goals.find((goal) => goal.goalId === target);
      const prefixed = target.length >= 4 ? goals.filter((goal) => goal.goalId.startsWith(target)) : [];
      const matches = exact ? [exact] : prefixed.length > 0 ? prefixed : goals.filter((goal) => goal.objective.includes(target));
      if (matches.length === 0) return { text: `没找到目标：${target}`, receipt: true };
      if (matches.length > 1) return { text: `匹配到 ${matches.length} 个目标，请用 id 指定。`, receipt: true, data: { goals: matches } };
      this.goalSelectedId = matches[0]!.goalId;
      return { text: `已选中目标：${matches[0]!.objective}`, receipt: true, data: { goal: matches[0] } };
    },
    goalProgress: (note: string) => {
      try {
        const active = this.selectedGoal();
        if (!active) return { text: '没有进行中的目标。', receipt: true };
        const goal = this.goals().progress({ projectId: this.config.projectId, goalId: active.goalId, note, now: this.now() });
        return { text: `已记进展：${note}`, receipt: true, data: { goal } };
      } catch (error) { return { text: `记进展失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    goalStatus: (status: 'active' | 'paused') => {
      try {
        const active = this.selectedGoal();
        if (!active) return { text: '没有进行中的目标。', receipt: true };
        const goal = this.goals().setStatus({ projectId: this.config.projectId, goalId: active.goalId, status, now: this.now() });
        return { text: status === 'paused' ? '目标已暂停。' : '目标已继续。', receipt: true, data: { goal } };
      } catch (error) { return { text: `目标状态失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    browserBackend: () => ({ backend: readBrowserConfig(this.config.dataDir).backend, available: [...BROWSER_BACKENDS] }),
    setBrowserBackend: (backend: string) => {
      if (!BROWSER_BACKENDS.includes(backend as never)) return { text: `不支持的浏览器后端：${backend}（可选 ${BROWSER_BACKENDS.join('|')}）`, receipt: true };
      try {
        const config = writeBrowserConfig(this.config.dataDir, backend as never);
        return { text: `浏览器后端已设为 ${config.backend}（stealth 关）。重启同伴后生效。`, receipt: true };
      } catch (error) { return { text: `保存浏览器配置失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    goalDone: () => {
      try {
        const active = this.selectedGoal();
        if (!active) return { text: '没有进行中的目标。', receipt: true };
        const goal = this.goals().confirmDone({ projectId: this.config.projectId, goalId: active.goalId, now: this.now() });
        return { text: `目标已完成（主人确认）：${goal.objective}`, receipt: true, data: { goal } };
      } catch (error) { return { text: `完成目标失败：${error instanceof Error ? error.message : String(error)}`, receipt: true }; }
    },
    wake: (minutes: number, reason: string) => this.wake(minutes, reason),
    quietWindow: () => (this.config.quiet ? { ...this.config.quiet, active: this.clock!.quietWindowOpen() } : undefined),
    runBudgetEnabled: () => this.config.runBudgetEnabled,
    setRunBudgetEnabled: (enabled: boolean) => this.setRunBudgetEnabled(enabled),
    settingsView: () => this.settingsView(),
    proactivityLevel: () => this.config.proactivityLevel,
    setProactivityLevel: (level: number) => this.setProactivityLevel(level),
    petStatus: () => this.pet.status(this.now()),
    setPetMode: (enabled: boolean) => this.setPetMode(enabled),
    petEvent: (kind: PetEventKind) => this.petEvent(kind),
    refreshModelCapability: () => this.ensureModelCapability(),
    contextStatus: () => this.contextLanes.contextStatus(),
    approvalMode: () => this.approvalMode(),
    setApprovalMode: (mode: ApprovalMode) => this.setApprovalMode(mode),
    acpApprovalCommand: (action, id) => this.acpApprovalCommand(action, id),
    whyReport: () => this.whyReport(),
    capturePaused: () => this.capturePaused,
    setCapturePaused: (paused: boolean) => {
      this.machine.updateRuntime({ capturePaused: paused });
      this.trace.append(paused ? 'capture_paused_command' : 'capture_resumed_command', { at: this.now() });
      this.statusFace.emitStatus();
    },
    continueSuspended: (args) => this.proposalsHandlers.continueSuspended(args),
    forgetPreview: (start: number, end: number) => this.sovereignty.forgetPreview(start, end),
    forgetConfirm: () => this.sovereignty.forgetConfirm(),
    exportMemory: (path: string | undefined) => this.sovereignty.exportMemory(path),
    correctProfile: (key: string, value: string) => this.sovereignty.correctProfile(key, value),
    confirmProcedureCorrection: () => this.sovereignty.confirmProcedureCorrection(),
    sessionModel: () => this.modelLabel,
    modelRoutes: () => this.modelRoutes(),
    modelRouter: () =>
      this.modelRouter
        ? {
            active: this.modelRouter.active,
            lines: this.modelRouter.routes().map((route) => routeLine(
              route,
              route.name === this.modelRouter!.active,
              route.name === BUILTIN_ROUTE_NAME && this.modelRouter!.builtinUnavailable,
            )),
            storeError: this.modelRouter.storeError,
          }
        : undefined,
    switchRoute: (name: string) => this.switchModelRoute(name),
    sleep: () => this.sleep(),
    upgrade: (source: string) => this.upgrade(source),
    pluginReport: () => this.pluginsAdmin.pluginReport(),
    installPlugin: (spec: string) => this.installPlugin(spec),
    removePlugin: (spec: string) => this.pluginsAdmin.removePlugin(spec),
  };
  approvalMode(): ApprovalMode {
    return this.config.approvalMode;
  }
  private acpApprovalCommand(action: 'list' | 'approve' | 'deny' | 'tasks' | 'reviewed', id?: string): CommandReply {
    if (action === 'tasks') {
      this.acpTasks.reconcile();
      const { tasks } = this.acpTasks.list();
      const lines = ['ACP 委托任务账本：'];
      if (tasks.length === 0) lines.push('没有任务记录。');
      for (const task of tasks.slice(-10)) lines.push(formatAcpTaskRecord(task));
      return { text: lines.join('\n'), receipt: true, data: { tasks } };
    }
    if (action === 'reviewed') {
      const result = this.acpTasks.reviewed(id ?? '', 'owner');
      if (!result.ok) return { text: `未标记核对 ${id ?? ''}：${result.reason}`, receipt: true };
      return { text: `已标记人工核对 ACP 委托任务 ${result.task.id}；状态 ${result.task.status}。不会自动重放，需用新幂等 key 重新提交。`, receipt: true, data: { task: result.task } };
    }
    if (action === 'list') {
      this.acpTasks.reconcile();
      const { approvals, decisions } = this.acpApprovals.list();
      const { tasks } = this.acpTasks.list();
      const lines = ['ACP 委托审批账本：'];
      if (approvals.length === 0) lines.push('没有审批记录。');
      for (const entry of approvals.slice(-10)) lines.push(`${entry.id} · ${entry.status} · ${entry.scope ? formatAcpExecutionScope(entry.scope) : `动作 ${entry.actions.join(',')} · 工作区 ${entry.workspace} · 任务 ${entry.taskPreview}`} · 到期 ${new Date(entry.expiresAt).toISOString()}${entry.approvedBy ? ` · 批准人 ${entry.approvedBy}` : ''}${entry.deniedBy ? ` · 拒绝人 ${entry.deniedBy}` : ''}`);
      for (const entry of decisions.slice(-10)) lines.push(`决定 ${entry.decision} · ${entry.who} · ${new Date(entry.at).toISOString()} · ${entry.scope ? formatAcpExecutionScope(entry.scope) : `${entry.workspace} · 动作 ${entry.actions.join(',') || '无'} · 任务 ${entry.taskPreview}`}${entry.reason ? ` · ${entry.reason}` : ''}`);
      lines.push('ACP 委托任务：');
      if (tasks.length === 0) lines.push('没有任务记录。');
      for (const task of tasks.slice(-10)) lines.push(formatAcpTaskRecord(task));
      return { text: lines.join('\n'), receipt: true, data: { approvals, decisions, tasks } };
    }
    const guard = (entry: AcpApprovalRecord): boolean | string => isAcpMemoryInjectionMode(entry.scope?.memoryInjection) ? true : 'approval_memory_injection_missing';
    const result = action === 'approve' ? this.acpApprovals.approve(id ?? '', 'owner', guard) : this.acpApprovals.deny(id ?? '', 'owner', guard);
    if (!result.ok) return { text: `未${action === 'approve' ? '批准' : '拒绝'} ${id ?? ''}：${result.reason}`, receipt: true };
    return {
      text: action === 'approve'
        ? `已批准 ACP 委托 ${result.approval.id}：${result.approval.scope ? formatAcpExecutionScope(result.approval.scope) : `动作 ${result.approval.actions.join(',')} · 工作区 ${result.approval.workspace} · 任务 ${result.approval.taskPreview}`}。让模型带 approvalId 并按原参数重试；任何参数变化需重新审批；一次性，过期或使用后失效。`
        : `已拒绝 ACP 委托 ${result.approval.id}。`,
      receipt: true,
      data: { approval: result.approval },
    };
  }
  setApprovalMode(mode: ApprovalMode): CommandReply {
    this.config.approvalMode = mode;
    persistApprovalMode(this.config.dataDir, mode);
    this.trace.append('approval_mode_switch', { mode });
    return {
      text: mode === 'free'
        ? '好，之后直接做，不再弹批准（凭据、soul、插件等红线操作仍会确认）。'
        : '好，之后非只读操作会先递给你确认，只读查询照常直接执行。',
      receipt: true,
    };
  }
  settingsView(): SettingEntry[] {
    return settingsView({
      approvalMode: this.config.approvalMode,
      petMode: this.config.petMode,
      proactivityLevel: this.config.proactivityLevel,
      runBudgetEnabled: this.config.runBudgetEnabled,
      ...(this.config.quiet ? { quiet: this.config.quiet } : {}),
      dream: this.config.dream,
      model: this.config.model.model,
      embeddingModel: this.config.embedding.model,
    });
  }
  setProactivityLevel(level: number): CommandReply {
    try {
      persistProactivityLevel(this.config.dataDir, level);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.trace.append('proactivity_level_persist_failed', { level, message });
      return { text: `没改成：budgets.json 写失败（${message}）。${this.proactivity.line()}`, receipt: true };
    }
    this.config.proactivityLevel = level;
    this.proactivity.level = level;
    this.trace.append('proactivity_level_switch', { level });
    this.statusFace.emitStatus();
    return { text: this.proactivity.line(), receipt: true };
  }
  setPetMode(enabled: boolean): CommandReply {
    this.config.petMode = enabled;
    const saved = this.pet.setEnabled(enabled, this.now());
    this.trace.append('pet_mode_switch', { enabled, saved });
    return {
      text: `${enabled
        ? '宠物模式已开：精力、饱食、亲近会随时间和互动变化；喂食/送礼可用 /pet feed 或 /pet gift 记下日期。'
        : '机器人模式：精力拉满，没有饥饿、疲劳和作息限制；宠物状态冻结保留，重新开启后从原值继续（关闭期间不计时间）。'}${saved ? '' : '\n注意：pet.json 没写成功，这次切换重启后不会保留。'}`,
      receipt: true,
      data: { pet: this.pet.status(this.now()), persisted: saved },
    };
  }
  petEvent(kind: PetEventKind): CommandReply {
    const at = this.now();
    if (!this.config.petMode) return { text: '现在是机器人模式，不吃也不收礼；用 /pet on 开启宠物模式。', receipt: true };
    const status = this.pet.record(kind, at);
    if (!status) return { text: '宠物状态没有记上；用 /pet on 先开启宠物模式。', receipt: true };
    const label = kind === 'feed' ? '喂食' : '送礼';
    this.backend.recordRuntimeText({ projectId: this.config.projectId, kind: kind === 'feed' ? 'pet.feed' : 'pet.gift', text: `主人${label}（${this.formatLocalTime(at)}）` });
    this.trace.append('pet_event', { kind, at });
    const recent = kind === 'feed' ? `最近喂食：${this.formatLocalTime(status.lastFedAt ?? at).slice(0, 10)}` : `最近送礼：${this.formatLocalTime(status.lastGiftAt ?? at).slice(0, 10)}`;
    return { text: `已记下${label}（${this.formatLocalTime(at).slice(0, 10)}）。精力 ${status.energy}/100 · 饱食 ${status.satiety}/100 · 亲近 ${status.closeness}/100；${recent}。`, receipt: true, data: { pet: status } };
  }
  setRunBudgetEnabled(enabled: boolean): CommandReply {
    persistRunBudgetEnabled(this.config.dataDir, enabled);
    this.config.runBudgetEnabled = enabled;
    this.cage?.setWorkBudgetEnabled(enabled);
    this.trace.append('run_budget_switch', { enabled });
    this.statusFace.emitStatus();
    return {
      text: enabled
        ? '运行预算笼已开：用户任务到达回合/token 上限会挂起，等待你批准更多预算。'
        : '运行预算笼已关：用户任务不再因回合/token 上限挂起；自主、每日、夜间预算和工具白名单照旧。',
      receipt: true,
    };
  }
  pluginCommands(): Array<{ name: string; description?: string; argumentHint?: string }> {
    return this.host.commands.list().map(({ name, description, argumentHint }) => ({ name, description, argumentHint }));
  }
  installPlugin(spec: string): Promise<CommandReply> {
    return this.pluginsAdmin.installPlugin(spec);
  }
  whyReport(): string {
    return this.pluginsAdmin.whyReport();
  }
  upgrade(source: string): Promise<CommandReply> {
    return this.upgradeAdmin.upgrade(source);
  }
  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    this.progressWatchdog.stop();
    if (this.tickTimer) clearInterval(this.tickTimer);
    await this.attach?.stop();
    this.attach = undefined;
    this.terminal?.stop();
    if (this.machine.state === 'RUNNING') this.runtime?.abort('shutdown');
    const [runSettled, tickSettled] = await Promise.all([
      this.runLoop.settleInFlight(SHUTDOWN_RUN_TIMEOUT_MS),
      this.residentTick.settle(SHUTDOWN_RUN_TIMEOUT_MS),
    ]);
    const settled = runSettled && tickSettled;
    if (!settled) this.trace.append('run_settle_timeout', { state: this.machine.state });
    try {
      if (this.machine.state === 'RUNNING') await this.runLoop.settleInterruptedRun(undefined, this.machine.activeRunId, 'run_aborted', 'shutdown_settle_timeout');
      if (this.machine.state === 'DREAMING') await this.machine.dispatch('run_error', { reason: 'shutdown' });
      if (this.machine.state !== 'DORMANT' && this.machine.state !== 'SUSPENDED') {
        await this.machine.dispatch('shutdown', { reason: 'process_stop' });
      }
    } finally {
      if (!settled) this.checkpoint.refuseWrites();
      this.http?.stop();
      await this.host.stop();
      this.kernel.close();
      this.lock.release(process.pid);
      this.trace.append('shell_stopped', { state: this.machine.state });
    }
  }
}
