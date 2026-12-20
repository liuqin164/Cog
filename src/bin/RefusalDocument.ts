import { printCliJson } from './CliJson.js';

export interface RefusalNextStep {
  id: string;
  action: string;
  command?: string;
  safeForAutomation: boolean;
}

export type RefusalReason = 'unsupported_database_identity' | 'no_upgrade_path';

const REFUSAL_NEXT_STEPS: Record<RefusalReason, RefusalNextStep[]> = {
  unsupported_database_identity: [
    {
      id: 'use_new_database',
      action: 'point cogmem at a new database path and set it up there, leaving this file untouched',
      command: 'cogmem install --data <new-data-dir>',
      safeForAutomation: false,
    },
    {
      id: 'verify_database_path',
      action: 'check that the configured database path is the file you meant to open',
      safeForAutomation: false,
    },
  ],
  no_upgrade_path: [
    {
      id: 'keep_with_source_release',
      action: 'keep this database for the install that created it, which is what still reads it',
      safeForAutomation: false,
    },
    {
      id: 'use_new_database',
      action: 'point cogmem at a new database path and import history exported from the old install',
      command: 'cogmem install --data <new-data-dir>',
      safeForAutomation: false,
    },
  ],
};

function refusalReasonOf(error: unknown): RefusalReason | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('unsupported_database_identity')) return 'unsupported_database_identity';
  if (message.startsWith('no_upgrade_path')) return 'no_upgrade_path';
  return undefined;
}

function refusalDocumentFor(error: unknown, command: string): Record<string, unknown> | undefined {
  const reason = refusalReasonOf(error);
  if (!reason) return undefined;
  const message = error instanceof Error ? error.message : String(error);
  return {
    schemaVersion: 'cogmem.cli.v1',
    command,
    status: 'refused',
    reason,
    message,
    nextSteps: REFUSAL_NEXT_STEPS[reason],
  };
}

export function emitRefusalDocument(error: unknown, command: string, json = process.argv.includes('--json')): boolean {
  const document = json ? refusalDocumentFor(error, command) : undefined;
  if (!document) return false;
  printCliJson(command, document);
  process.exit(1);
}
