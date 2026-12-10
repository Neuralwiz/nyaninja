// Real SSE stream client for /api/chat
export async function streamChat({ message, onDelta, onDone, onError, signal }) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ message }),
    signal
  });
  if (!res.ok || !res.body) {
    onError?.(new Error(`HTTP ${res.status}`));
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let sources = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        try {
          const evt = JSON.parse(data);
          if (evt.delta || evt.text) {
            full += evt.delta || evt.text || "";
            onDelta?.(full);
          }
          if (evt.sourcesRead) sources = evt.sourcesRead;
          if (evt.done || evt.type === "done") {
            onDone?.(full, sources);
            return;
          }
        } catch {}
      }
    }
    onDone?.(full, sources);
  } catch (err) {
    if (err.name !== "AbortError") onError?.(err);
  }
}