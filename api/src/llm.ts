import { z } from 'zod';
import { config } from './config.ts';
import { AppError } from './errors.ts';

export const llmReady = () => Boolean(config.llm.apiKey);

const MAX_WAIT_MS = 35_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const unavailable = () =>
  new AppError(502, 'model_unavailable', 'The AI service did not respond properly, so there is no answer to show. Please try again.');

type Request<T> = {
  model: string;
  system: string;
  /** Sent as JSON, so document text cannot break out of its field. */
  input: unknown;
  name: string;
  schema: z.ZodType<T>;
  effort: 'low' | 'medium';
  maxTokens: number;
  onWait?: (seconds: number) => void;
};

/** One request to an OpenAI-compatible endpoint, returning output that matches the schema or throwing. */
export async function complete<T>(request: Request<T>): Promise<T> {
  if (!llmReady()) {
    throw new AppError(503, 'no_api_key', 'No AI key is configured. Add LLM_API_KEY to the .env file and restart the app.');
  }
  const { $schema: _, ...schema } = z.toJSONSchema(request.schema);
  const body = JSON.stringify({
    model: request.model,
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: JSON.stringify(request.input) },
    ],
    temperature: 0,
    reasoning_effort: request.effort,
    max_completion_tokens: request.maxTokens,
    response_format: { type: 'json_schema', json_schema: { name: request.name, strict: true, schema } },
  });

  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${config.llm.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.llm.apiKey}`, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      console.error('model request failed:', (err as Error).name);
      if (attempt < 2) continue;
      throw unavailable();
    }

    if (response.ok) {
      const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      try {
        return request.schema.parse(JSON.parse(data.choices?.[0]?.message?.content ?? ''));
      } catch {
        console.error(`model ${request.model} returned output that does not match the schema`);
        if (attempt < 2) continue;
        throw unavailable();
      }
    }

    if (response.status === 429) {
      // Free plans allow few tokens per minute. A short wait usually clears it;
      // a long one means the daily allowance is gone.
      const seconds = Number(response.headers.get('retry-after') ?? 5) + 1;
      if (waited + seconds * 1000 > MAX_WAIT_MS) {
        throw new AppError(429, 'model_busy', `The AI service's usage limit is reached. Try again in ${seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.ceil(seconds)} seconds`}.`);
      }
      request.onWait?.(Math.ceil(seconds));
      await sleep(seconds * 1000);
      waited += seconds * 1000;
      continue;
    }

    // Only the provider's error code is logged: its message can echo document text.
    const problem = (await response.json().catch(() => null)) as { error?: { code?: string; type?: string } } | null;
    console.error(`model request rejected: ${response.status} ${problem?.error?.code ?? problem?.error?.type ?? ''}`);
    if (response.status === 401 || response.status === 403) {
      throw new AppError(503, 'bad_api_key', 'The AI service rejected the API key. Check LLM_API_KEY in the .env file.');
    }
    // Groq reports constrained output that failed to validate as a 400.
    const retryable = response.status >= 500 || problem?.error?.code === 'json_validate_failed';
    if (!retryable || attempt >= 2) throw unavailable();
  }
}
