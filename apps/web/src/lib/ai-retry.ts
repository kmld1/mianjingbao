interface RetryOptions {
  maxRetries?: number;
  baseDelay?: number;
  retryableErrors?: string[];
}

const DEFAULT_OPTIONS: RetryOptions = {
  maxRetries: 2,
  baseDelay: 1000,
  retryableErrors: ["rate_limited", "network_error", "timeout"],
};

export async function withRetry<T>(
  fn: () => Promise<T>,
  options?: RetryOptions
): Promise<T> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  let lastError: unknown;

  for (let attempt = 0; attempt <= (opts.maxRetries || 0); attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const errorMsg = err instanceof Error ? err.message : String(err);
      const isRetryable = (opts.retryableErrors || []).some(e => errorMsg.includes(e));

      if (!isRetryable || attempt === opts.maxRetries) {
        throw err;
      }

      const delay = (opts.baseDelay || 1000) * Math.pow(2, attempt);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}
