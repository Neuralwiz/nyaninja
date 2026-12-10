export function parseSseFrame(frame) {
  let event = "message";
  let data = [];
  let id = null;
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value || "message";
    else if (field === "data") data.push(value);
    else if (field === "id" && !value.includes("\0")) id = value;
  }
  if (!data.length) return null;
  return { event, data: data.join("\n"), id };
}

export async function streamChat({ message, onDelta, onActivity, onDone, onError, signal }) {
  let response;
  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "Cache-Control": "no-cache"
      },
      body: JSON.stringify({ message, stream: true }),
      signal
    });
  } catch (error) {
    if (error?.name !== "AbortError") onError?.(error);
    return { status: signal?.aborted ? "aborted" : "error" };
  }

  if (!response.ok || !response.body) {
    const error = new Error(`Chatten svarade med HTTP ${response.status}`);
    onError?.(error);
    return { status: "error", statusCode: response.status };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let sources = null;
  let lastSeq = 0;
  let completed = false;
  let lastEventId = null;

  const dispatch = frame => {
    const parsed = parseSseFrame(frame);
    if (!parsed || parsed.data === "[DONE]") {
      if (parsed?.data === "[DONE]") {
        completed = true;
        onDone?.(full, sources, { type: "done", id: parsed.id });
      }
      return;
    }
    let evt;
    try {
      evt = JSON.parse(parsed.data);
    } catch {
      throw new Error("Chatten skickade ett ogiltigt strömevent.");
    }
    if (!evt || typeof evt !== "object" || Array.isArray(evt)) return;
    if (parsed.id !== null) lastEventId = parsed.id;

    const seq = Number(evt.seq);
    if (Number.isSafeInteger(seq) && seq > 0) {
      if (seq <= lastSeq) return;
      lastSeq = seq;
    }

    const delta = typeof evt.delta === "string" ? evt.delta
      : typeof evt.text === "string" && !evt.done ? evt.text : null;
    if (delta !== null) {
      full += delta;
      onDelta?.(full, evt);
    }

    if (evt.sourcesRead || evt.sources) {
      const incoming = evt.sourcesRead || evt.sources;
      if (Array.isArray(incoming)) sources = incoming;
    }

    if (evt.activity || evt.tool || evt.plan || evt.asset || evt.file || evt.diff || evt.reasoning || evt.type ||
        /^(activity|tool|plan|asset|file|diff|reasoning|step)$/.test(parsed.event)) {
      onActivity?.({ ...evt, event: evt.event || parsed.event });
    }

    if (evt.type === "error" || parsed.event === "error") {
      throw new Error(String(evt.message || evt.error || "Agentkörningen rapporterade ett fel."));
    }

    if (evt.done === true || evt.completed === true || evt.type === "done" ||
        parsed.event === "done" || parsed.data === "[DONE]") {
      completed = true;
      onDone?.(full, sources, evt);
    }
  };

  try {
    while (!completed) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        dispatch(frame);
        if (completed) break;
      }
    }
    if (!completed) {
      buffer += decoder.decode();
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (buffer.trim()) dispatch(buffer);
    }
    if (!completed && !signal?.aborted) {
      throw new Error("Anslutningen stängdes innan agenten skickade ett färdigt svar. Försök fortsätta från samma chatt.");
    }
    return { status: completed ? "completed" : "aborted", full, lastSeq, lastEventId };
  } catch (error) {
    if (error?.name !== "AbortError" && !signal?.aborted) onError?.(error);
    return { status: signal?.aborted ? "aborted" : "error", full, lastSeq, lastEventId };
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}
