export function parseSseFrame(frame) {
  let event = "message";
  const data = [];
  let id = null;
  for (const line of String(frame).split(/\r\n|\r|\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value || "message";
    else if (field === "data") data.push(value);
    else if (field === "id" && !value.includes("\0")) id = value;
  }
  return data.length ? { event, data: data.join("\n"), id } : null;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

export function liveRunPath(projectId, missionId) {
  return "/v1/projects/" + encodeURIComponent(projectId) +
    "/missions/" + encodeURIComponent(missionId) + "/live";
}

export async function stopChatRun({ projectId, missionId, projectKey }) {
  if (!projectId || !missionId || !projectKey) return { status: "unavailable" };
  const response = await fetch(liveRunPath(projectId, missionId) + "/stop", {
    method: "POST",
    headers: { "x-nyaninja-project-key": projectKey },
    credentials: "same-origin",
    keepalive: true
  });
  if (!response.ok && response.status !== 404) throw new Error("Kunde inte stoppa agentkörningen.");
  return { status: response.ok ? "stopped" : "not-running" };
}

export async function streamChat({
  message, history = [], images = [], webSearch = true, projectId, missionId,
  clientMessageId, projectKey, onDelta, onActivity, onSession, onHeartbeat,
  onApprovalRequired, onReset, onDone, onReady, onError, signal
}) {
  if (!/^[a-f0-9]{32}$/.test(projectId || "") ||
      !/^[a-f0-9]{64}$/.test(projectKey || "") ||
      typeof missionId !== "string" || !missionId ||
      typeof clientMessageId !== "string" || !clientMessageId) {
    const error = new Error("Projektets säkra chattidentitet saknas. Ladda om sidan och försök igen.");
    onError?.(error);
    return { status: "error" };
  }

  let full = "";
  let sources = null;
  let lastSeq = 0;
  let epoch = null;
  let completed = false;
  let ended = null;
  let response = null;
  let reconnects = 0;
  const maxReconnects = 4;

  const dispatch = frame => {
    const parsed = parseSseFrame(frame);
    if (!parsed) return;
    if (parsed.event === "live_reset") {
      let reset = {};
      try { reset = JSON.parse(parsed.data); } catch {}
      lastSeq = 0;
      epoch = typeof reset.epoch === "string" ? reset.epoch : epoch;
      onReset?.(reset);
      return;
    }
    if (parsed.event === "live_end") {
      try { ended = JSON.parse(parsed.data).status || "ended"; } catch { ended = "ended"; }
      return;
    }

    let payload;
    try { payload = JSON.parse(parsed.data); }
    catch { throw new Error("Chatten skickade ett ogiltigt strömevent."); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;

    if (Number.isSafeInteger(payload.seq)) {
      if (payload.seq <= lastSeq) return;
      if (payload.seq !== lastSeq + 1) throw new Error("Strömmen tappade ett arbetssteg. Jag försöker återansluta utan att starta om arbetet.");
      lastSeq = payload.seq;
    }

    const event = parsed.event;
    if (event === "session") {
      if (typeof payload.missionId === "string") onSession?.(payload);
      return;
    }
    if (event === "heartbeat") {
      onHeartbeat?.(payload);
      return;
    }
    if (event === "delta") {
      const delta = typeof payload.text === "string" ? payload.text : typeof payload.delta === "string" ? payload.delta : "";
      if (delta) {
        full += delta;
        onDelta?.(full, payload);
      }
      return;
    }
    if (event === "status" || event === "activity") {
      onActivity?.({ ...payload, type: payload.type || event, event });
      return;
    }
    if (event === "plan") {
      onActivity?.({ ...payload, type: "plan", event });
      return;
    }
    if (event === "approval_required") {
      onApprovalRequired?.(payload);
      onActivity?.({ ...payload, type: "approval_required", event });
      return;
    }
    if (event === "reset") {
      onReset?.(payload);
      return;
    }
    if (event === "handoff" || event === "handoff_released" ||
        event === "screenshot" || event === "ledger" || event === "asset_pack" ||
        event === "terminal_output" || event === "tool" || event === "file" ||
        event === "diff" || event === "reasoning") {
      onActivity?.({ ...payload, type: payload.type || event, event });
      return;
    }
    if (event === "error") {
      const error = new Error(String(payload.message || payload.error || "Agentkörningen rapporterade ett fel."));
      error.code = String(payload.error || "AGENT_RUN_FAILED");
      error.diagnostic = payload.diagnostic || null;
      error.permanent = true;
      throw error;
    }
    if (event === "done") {
      if (Array.isArray(payload.sourcesRead)) sources = payload.sourcesRead;
      const answer = typeof payload.answer === "string" ? payload.answer : full;
      completed = true;
      onDone?.(answer, sources, payload);
      return;
    }
    if (payload.type && payload.type !== "heartbeat") onActivity?.(payload);
  };

  async function readWithTimeout(reader) {
    let timer;
    try {
      return await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Strömmen har varit tyst för länge. Återansluter till samma körning.")), 40_000);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function readResponse(currentResponse) {
    if (!currentResponse.ok || !currentResponse.body) {
      let detail = {};
      try { detail = await currentResponse.json(); } catch {}
      const error = new Error(detail.message || `Chatten svarade med HTTP ${currentResponse.status}.`);
      error.code = detail.error || "CHAT_REQUEST_FAILED";
      error.status = currentResponse.status;
      error.permanent = true;
      throw error;
    }
    const headerEpoch = currentResponse.headers.get("x-nyaninja-live-epoch");
    if (headerEpoch) epoch = headerEpoch;
    onReady?.({ missionId, epoch, reconnects });

    const reader = currentResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!completed) {
        const { done, value } = await readWithTimeout(reader);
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
    } catch (error) {
      try { await reader.cancel(); } catch {}
      throw error;
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
        "x-nyaninja-project-key": projectKey
      },
      credentials: "same-origin",
      body: JSON.stringify({
        message,
        history: Array.isArray(history) ? history.slice(-8) : [],
        images: Array.isArray(images) ? images : [],
        webSearch: webSearch !== false,
        stream: true,
        projectId,
        missionId,
        clientMessageId
      }),
      signal
    });

    while (!completed) {
      try {
        await readResponse(response);
      } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") return { status: "aborted", full, lastSeq, epoch };
        if (error?.permanent) throw error;
        if (!epoch) throw new Error("Anslutningen bröts innan en återanslutningsbar körning bekräftades. Slutstatusen är osäker.");
        response = null;
      }
      if (completed) break;
      if (signal?.aborted) return { status: "aborted", full, lastSeq, epoch };
      if (!epoch) throw new Error("Anslutningen bröts innan en återanslutningsbar körning bekräftades. Slutstatusen är osäker.");
      if (ended) throw new Error("Agentkörningen avslutades utan ett bekräftat slutresultat (" + ended + ").");
      if (reconnects >= maxReconnects) throw new Error("Anslutningen kunde inte återställas. Arbetet startades inte om och slutstatusen är osäker.");
      reconnects += 1;
      await wait(Math.min(250 * (2 ** (reconnects - 1)), 2000), signal);
      try {
        response = await fetch(liveRunPath(projectId, missionId) +
          "?after=" + lastSeq + "&epoch=" + encodeURIComponent(epoch), {
            headers: { Accept: "text/event-stream", "x-nyaninja-project-key": projectKey },
            credentials: "same-origin",
            cache: "no-store",
            signal
          });
      } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") return { status: "aborted", full, lastSeq, epoch };
        response = null;
      }
      if (!response) continue;
    }
    return { status: "completed", full, lastSeq, epoch, reconnects };
  } catch (error) {
    if (error?.name === "AbortError" || signal?.aborted) return { status: "aborted", full, lastSeq, epoch, reconnects };
    onError?.(error);
    return { status: "error", full, lastSeq, epoch, reconnects, error };
  }
}
