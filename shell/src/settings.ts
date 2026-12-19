import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROACTIVITY_LEVEL, PROACTIVITY_LEVELS } from './proactivity.ts';

export interface SettingsSnapshot {
  approvalMode: string;
  petMode: boolean;
  proactivityLevel: number;
  runBudgetEnabled: boolean;
  quiet?: { startHour: number; endHour: number };
  dream: { windowStartHour: number; windowEndHour: number };
  model: string;
  embeddingModel: string;
}

export interface SettingEntry {
  key: string;
  label: string;
  value: string;
  defaultValue: string;
  command?: string;
  doc: string;
}

const DOC_PATH = fileURLToPath(new URL('../../README.md', import.meta.url));
function manualLine(token: string): string {
  if (!existsSync(DOC_PATH)) return '';
  const line = readFileSync(DOC_PATH, 'utf8').split('\n').find((row) => row.includes(token));
  return line ? line.trim().slice(0, 220) : '';
}

export function settingsView(snapshot: SettingsSnapshot): SettingEntry[] {
  const level = PROACTIVITY_LEVELS[snapshot.proactivityLevel] ?? PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!;
  const hour = (value: number): string => `${String(value).padStart(2, '0')}:00`;
  return [
    {
      key: 'proactivityLevel',
      label: '主动性档位',
      value: `${level.name}（${snapshot.proactivityLevel}）`,
      defaultValue: `${PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!.name}（${DEFAULT_PROACTIVITY_LEVEL}）`,
      command: `/proactivity <0-${PROACTIVITY_LEVELS.length - 1}>`,
      doc: manualLine('proactivityLevel'),
    },
    {
      key: 'approvalMode',
      label: '批准策略',
      value: snapshot.approvalMode === 'ask' ? '非只读先询问' : '自由执行',
      defaultValue: '自由执行',
      doc: manualLine('/approvals'),
    },
    {
      key: 'petMode',
      label: '宠物模式',
      value: snapshot.petMode ? '宠物' : '机器人',
      defaultValue: '机器人',
      doc: manualLine('/pet on|off'),
    },
    {
      key: 'runBudgetEnabled',
      label: '运行预算笼',
      value: snapshot.runBudgetEnabled ? '开' : '关',
      defaultValue: '开',
      command: '/status budget on|off',
      doc: manualLine('runBudgetEnabled'),
    },
    {
      key: 'quietWindow',
      label: '勿扰窗',
      value: snapshot.quiet ? `${hour(snapshot.quiet.startHour)}-${hour(snapshot.quiet.endHour)}` : '关',
      defaultValue: '关（可选）',
      doc: manualLine('COG_QUIET_START'),
    },
    {
      key: 'dreamWindow',
      label: 'Dream 窗口',
      value: `${hour(snapshot.dream.windowStartHour)}-${hour(snapshot.dream.windowEndHour)}`,
      defaultValue: '02:00-05:00',
      doc: manualLine('COG_DREAM_START'),
    },
    {
      key: 'model',
      label: '模型',
      value: snapshot.model,
      defaultValue: 'auto/deepseek-v4.1-flash（mg 网关）',
      command: '/model <名称>',
      doc: manualLine('/model'),
    },
    {
      key: 'embedding',
      label: '向量模型',
      value: snapshot.embeddingModel,
      defaultValue: '本地 bge-base-zh-v1.5（768 维）',
      doc: manualLine('COGMEM_EMBEDDING_PROVIDER'),
    },
  ];
}
