/** Yields the JSON payload of each `data:` line of a server-sent-event stream. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = parseLine(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event !== undefined) yield event;
      }
      if (done) break;
    }
    const last = parseLine(buffer);
    if (last !== undefined) yield last;
  } finally {
    reader.releaseLock();
  }
}

export function parseLine(line: string): unknown {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line;
  if (!text.startsWith('data:')) return undefined;
  const data = text.slice(5).trim();
  if (!data || data === '[DONE]') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}
