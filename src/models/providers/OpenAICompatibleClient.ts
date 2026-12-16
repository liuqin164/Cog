interface OpenAICompatibleClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

interface OpenAIChatCompleteParams {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  jsonMode?: boolean;
}

interface ChatUsage {
  inputTokens?: number;
  outputTokens?: number;
  estimated?: boolean;
}

interface OpenAIEmbedParams {
  model: string;
  input: string;
  inputType?: string;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

export class OpenAICompatibleClient {
  constructor(private options: OpenAICompatibleClientOptions) {}

  async chatComplete(params: OpenAIChatCompleteParams, onUsage?: (usage: ChatUsage) => void): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30000);

    try {
      const response = await globalThis.fetch(`${normalizeBaseUrl(this.options.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          model: params.model,
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt }
          ],
          temperature: 0,
          max_tokens: params.maxTokens ?? 512,
          ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {})
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        console.warn(`[cogmem] openai_compatible chat failed with HTTP ${response.status}`);
        return '';
      }

      const payload = await response.json() as {
        choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
      };
      const message = payload.choices?.[0]?.message;
      const text = message?.content?.trim() ? message.content : (message?.reasoning_content ?? '');
      const inputTokens = numberOrUndefined(payload.usage?.prompt_tokens);
      const outputTokens = numberOrUndefined(payload.usage?.completion_tokens);
      if (inputTokens !== undefined || outputTokens !== undefined) {
        onUsage?.({ inputTokens, outputTokens });
      } else {
        onUsage?.({
          inputTokens: Math.ceil((params.systemPrompt.length + params.userPrompt.length) / 4),
          outputTokens: Math.ceil(text.length / 4),
          estimated: true
        });
      }
      return text;
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      console.warn(timedOut
        ? `[cogmem] openai_compatible chat timed out after ${this.options.timeoutMs ?? 30000}ms (model ${params.model})`
        : `[cogmem] openai_compatible chat failed (model ${params.model}): ${error instanceof Error ? error.message : String(error)}`);
      return '';
    } finally {
      clearTimeout(timeout);
    }
  }

  async embed(params: OpenAIEmbedParams): Promise<number[]> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30000);

    try {
      const response = await globalThis.fetch(`${normalizeBaseUrl(this.options.baseUrl)}/embeddings`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          model: params.model,
          input: params.input,
          ...(params.inputType ? { input_type: params.inputType } : {})
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`Embedding HTTP ${response.status}`);
      }

      const payload = await response.json() as {
        data?: Array<{ embedding?: number[] }>;
      };
      return payload.data?.[0]?.embedding ?? [];
    } finally {
      clearTimeout(timeout);
    }
  }

  private buildHeaders(): Record<string, string> {
    return this.options.apiKey && this.options.apiKey.trim()
      ? {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`
        }
      : {
          'Content-Type': 'application/json'
        };
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
