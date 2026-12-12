export interface HttpRequestOptions {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
}

export interface HttpResponsePayload<T = unknown> {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly data: T;
}

export type HttpTransport = <T = unknown>(
  options: HttpRequestOptions,
) => Promise<HttpResponsePayload<T>>;

export class AzureHttpError extends Error {
  public readonly status: number;
  public readonly url: string;
  public readonly responseBody: unknown;

  constructor(message: string, status: number, url: string, responseBody: unknown) {
    super(message);
    this.name = 'AzureHttpError';
    this.status = status;
    this.url = url;
    this.responseBody = responseBody;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | undefined, attempt: number): number {
  if (headerValue) {
    const seconds = Number(headerValue);
    if (!Number.isNaN(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 30_000);
    }
    const parsedDate = Date.parse(headerValue);
    if (!Number.isNaN(parsedDate)) {
      return Math.min(Math.max(parsedDate - Date.now(), 250), 30_000);
    }
  }
  const base = 500 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 200);
  return Math.min(base + jitter, 15_000);
}

export const defaultFetchTransport: HttpTransport = async <T = unknown>(
  options: HttpRequestOptions,
): Promise<HttpResponsePayload<T>> => {
  const maxRetries = options.maxRetries ?? 3;
  const timeoutMs = options.timeoutMs ?? 30_000;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...(options.headers ?? {}),
      };

      let serializedBody: string | undefined;
      if (options.body !== undefined) {
        if (typeof options.body === 'string') {
          serializedBody = options.body;
        } else {
          serializedBody = JSON.stringify(options.body);
          if (!headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
          }
        }
      }

      const response = await fetch(options.url, {
        method: options.method,
        headers,
        body: serializedBody,
        signal: controller.signal,
      });

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });

      const rawText = await response.text();
      let parsedBody: unknown = rawText;
      if (rawText.length > 0) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      } else {
        parsedBody = {};
      }

      const retryableStatus =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;

      if (retryableStatus && attempt < maxRetries) {
        const waitMs = parseRetryAfterMs(responseHeaders['retry-after'], attempt);
        await sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        throw new AzureHttpError(
          `HTTP ${response.status} on ${options.method} ${options.url}`,
          response.status,
          options.url,
          parsedBody,
        );
      }

      return {
        status: response.status,
        headers: responseHeaders,
        data: parsedBody as T,
      };
    } catch (err) {
      if (err instanceof AzureHttpError) {
        throw err;
      }
      if (attempt < maxRetries) {
        await sleep(parseRetryAfterMs(undefined, attempt));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Exhausted retries for ${options.method} ${options.url}`);
};
