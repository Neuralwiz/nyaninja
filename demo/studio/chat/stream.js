// State-of-the-art SSE client for NyaNinja /api/chat
export async function streamChat({ message, onDelta, onActivity, onDone, onError, signal }) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "Cache-Control": "no-cache"
    },
    body: JSON.stringify({ message, stream: true }),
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
  let lastSeq = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        const lines = part.split("\n");
        let event = "message";
        let data = "";
        for (const line of lines) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data || data === "[DONE]") continue;
        try {
          const evt = JSON.parse(data);
          if (evt.seq && evt.seq <= lastSeq) continue;
          if (evt.seq) lastSeq = evt.seq;
          if (evt.delta || evt.text) {
            full += evt.delta || evt.text || "";
            onDelta?.(full, evt);
          }
          // Forward structured activity, including anything that may carry a playable URL
          if (evt.activity || evt.tool || evt.plan || evt.reasoning ||
              evt.asset || evt.file || evt.diff ||
              evt.artifact || evt.artifactUrl || evt.artifactDigest ||
              evt.previewUrl || evt.signedUrl || evt.capabilityUrl ||
              evt.verification || evt.type?.includes("build") ||
              evt.type?.includes("probe") || evt.type?.includes("requirement") ||
              evt.type?.includes("artifact") || evt.type?.includes("preview")) {
            onActivity?.(evt);
          }
          if (evt.sourcesRead) sources = evt.sourcesRead;
          if (evt.done || event === "done" || evt.type === "done") {
            onDone?.(full, sources, evt);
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
