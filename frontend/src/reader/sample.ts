/** Short built-in technical text for «Попробовать на примере». */
export const SAMPLE_TEXT = `Retry failed requests

If a request fails, the client waits before it tries again. By default it retries up to three times.

Call \`client.retry()\` to change this behavior:

\`\`\`
client.retry(max_attempts=5, backoff=2.0)
\`\`\`

Repeated requests may cause duplicate operations, so enable retries only when the server can safely handle them. If you omit the optional timeout parameter, the client waits until the connection closes.`;
