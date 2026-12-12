export interface RetryPolicy {
  enabled: boolean;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}
export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  enabled: true,
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
};
export type FailureKind = 'overflow' | 'timeout' | 'retryable' | 'fatal';
export type EndpointFailureKind = 'timeout' | 'unreachable' | 'auth' | 'model_not_found' | 'rate_limit' | 'http' | 'unknown';
export function classifyEndpointFailure(message: string): EndpointFailureKind {
  if (/abort|timeout|timed? ?out/i.test(message)) return 'timeout';
  if (/fetch failed|unable to connect|connection (refused|reset|closed)|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)) return 'unreachable';
  const status = /(?<![a-z0-9])(\d{3})(?![a-z0-9])/i.exec(message)?.[1];
  switch (status) {
    case '401':
    case '403':
      return 'auth';
    case '404':
      return 'model_not_found';
    case '429':
      return 'rate_limit';
    case undefined:
      return 'unknown';
    default:
      return 'http';
  }
}
export function isRetryableRunError(message: string): boolean {
  const kind = classifyEndpointFailure(message);
  if (kind === 'rate_limit' || kind === 'timeout') return true;
  return kind === 'http' && /(?<![a-z0-9])5\d\d(?![a-z0-9])/iu.test(message);
}
export type FailurePlan =
  | { action: 'retry'; attempt: number; delayMs: number; kind: 'retryable' }
  | { action: 'recover_overflow'; attempt: number; delayMs: number; kind: 'overflow' }
  | { action: 'fail'; kind: FailureKind; reason: string };
const OVERFLOW_PATTERNS = [
  /prompt (?:is )?too long/i,
  /request_too_large/i,
  /exceeds the context window/i,
  /exceeds (?:the )?(?:model'?s )?maximum context length/i,
  /context window exceeded/i,
  /context[_ ]length[_ ]exceeded/i,
  /maximum context length is \d+ tokens/i,
  /too many tokens/i,
  /token limit exceeded/i,
  /reduce the length of the messages/i,
  /^(?:[\w -]+ API error \(413\):|413(?:\s|:|$))/i,
];
const NON_OVERFLOW_PATTERNS = [/rate limit/i, /too many requests/i, /^(Throttling error|Service unavailable):/i];
const NON_RETRYABLE_LIMIT_PATTERNS = [
  /GoUsageLimitError/i,
  /FreeUsageLimitError/i,
  /Monthly usage limit reached/i,
  /available balance/i,
  /insufficient_quota/i,
  /out of budget/i,
  /quota exceeded/i,
  /billing/i,
  /subscription_sharing_usage_limit_exceeded/i,
  /subscription_sharing_workplace_individual_usage_limit_exceeded/i,
  /"code"\s*:\s*"?1308(?![0-9])/i,
];
const TIMEOUT_PATTERNS = [/\bTimeoutError\b/i, /timed? ?out/i, /\btimeout\b/i];
const CONNECTION_FAILURE_PATTERNS = [
  /unable to forward upstream/i,
  /upstream.?request.?failed/i,
  /upstream_stream_read_error/i,
  /stream was interrupted/i,
  /http\/?2 stream failed/i,
  /network.?error/i,
  /connection.?error/i,
  /connection.?refused/i,
  /connection.?lost/i,
  /unable to connect/i,
  /other side closed/i,
  /fetch failed/i,
  /request to \S+ failed, reason:/i,
  /getaddrinfo/i,
  /ENOTFOUND/i,
  /EAI_AGAIN/i,
  /ECONNREFUSED|ECONNRESET|EPIPE|EHOSTUNREACH|ENETUNREACH/i,
  /upstream.?connect/i,
  /reset before headers/i,
  /socket hang up/i,
  /socket connection was closed/i,
  /terminated/i,
  /websocket.?closed/i,
  /websocket.?error/i,
  /ended without/i,
  /stream ended before message_stop/i,
  /http2 request did not get a response/i,
  /stream disconnected before completion/i,
  /pending stream has been canceled/i,
];
export function classifyProviderError(message: string): FailureKind {
  if (!message) return 'fatal';
  if (!NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message)) && OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'overflow';
  }
  if (NON_RETRYABLE_LIMIT_PATTERNS.some((pattern) => pattern.test(message))) return 'fatal';
  if (TIMEOUT_PATTERNS.some((pattern) => pattern.test(message))) return 'timeout';
  if (CONNECTION_FAILURE_PATTERNS.some((pattern) => pattern.test(message))) return 'retryable';
  return 'fatal';
}
export function planFailure(input: { message: string; attempt: number; policy: RetryPolicy; overflowRecoveryUsed: boolean }): FailurePlan {
  const kind = classifyProviderError(input.message);
  if (kind === 'overflow') {
    if (input.overflowRecoveryUsed) return { action: 'fail', kind: 'overflow', reason: `overflow_recovery_exhausted: ${input.message}` };
    return { action: 'recover_overflow', attempt: input.attempt, delayMs: 0, kind: 'overflow' };
  }
  if (kind === 'timeout') return { action: 'fail', kind: 'timeout', reason: `model_timeout: ${input.message}` };
  if (kind === 'retryable' && input.policy.enabled && input.attempt < input.policy.maxRetries) {
    const attempt = input.attempt + 1;
    return { action: 'retry', attempt, delayMs: retryDelayMs(input.policy, attempt), kind: 'retryable' };
  }
  return { action: 'fail', kind, reason: input.message };
}
export function retryDelayMs(policy: RetryPolicy, attempt: number): number {
  const delay = policy.baseDelayMs * 2 ** Math.max(0, attempt - 1);
  const safe = Number.isSafeInteger(delay) ? delay : Number.MAX_SAFE_INTEGER;
  return Math.min(safe, policy.maxDelayMs);
}
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}
