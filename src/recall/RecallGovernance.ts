export type RecallGovernanceSuppressionReason =
  | 'archived'
  | 'operational_noise'
  | 'imported_summary_support'
  | 'suspect_llm_inference'
  | 'suspect_external_tool_observation'
  | 'suspect_unverified_claim'
  | 'non_recallable_status';

export function isOperationalNoiseText(text: string | null | undefined): boolean {
  const normalized = String(text || '').trim().toLowerCase();
  if (!normalized) return false;
  return [
    /\[openclaw heartbeat poll\]/i,
    /^heartbeat_ok$/i,
    /\bheartbeat_ok\b/i,
    /\bheartbeat poll\b/i,
    /please complete your identity setup/i,
    /test your telegram bot by searching for it/i,
    /\broutine system ping\b/i,
  ].some((pattern) => pattern.test(normalized));
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlAsciiWordBoundary(expression: string, value: string): string {
  const escaped = value.replaceAll('[', '[[]').replaceAll('*', '[*]').replaceAll('?', '[?]');
  return `(${expression}=${sqlString(value)}
    OR ${expression} GLOB ${sqlString(`${escaped}[^a-z0-9_]*`)}
    OR ${expression} GLOB ${sqlString(`*[^a-z0-9_]${escaped}`)}
    OR ${expression} GLOB ${sqlString(`*[^a-z0-9_]${escaped}[^a-z0-9_]*`)})`;
}
