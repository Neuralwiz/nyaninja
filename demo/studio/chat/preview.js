import { highlightCode } from "./highlight.js";

export function attachFilePreview(item, file) {
  if (!item || !file) return;
  let group = item.querySelector(".file-previews");
  if (!group) {
    group = document.createElement("div");
    group.className = "file-previews";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const card = document.createElement("section");
  card.className = "file-preview";
  const head = document.createElement("div");
  head.className = "file-head";
  const name = document.createElement("span");
  name.className = "file-name";
  name.textContent = String(file.path || file.name || "fil");
  const language = document.createElement("span");
  language.className = "file-lang";
  language.textContent = String(file.language || file.lang || "");
  head.append(name, language);
  const pre = document.createElement("pre");
  pre.className = "file-body";
  const code = document.createElement("code");
  const diff = file.diff || (file.type === "diff" ? file.content : null);
  if (diff) {
    for (const line of String(diff).split("\n")) {
      const span = document.createElement("span");
      span.className = line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-del" : "";
      span.textContent = line + "\n";
      code.append(span);
    }
  } else {
    code.innerHTML = highlightCode(file.content || "", file.language || file.lang || "");
  }
  pre.append(code);
  card.append(head, pre);
  group.append(card);
}

export function attachProjectPreview(item, {
  projectId, revision, artifactUrl = null
} = {}) {
  if (!item || !/^[a-f0-9]{32}$/.test(projectId || "") ||
      !Number.isSafeInteger(revision) || revision < 1) return null;
  let target = null;
  if (typeof artifactUrl === "string" && artifactUrl.length <= 2048) {
    try {
      const url = new URL(artifactUrl, location.origin);
      const prefix = "/v1/projects/" + encodeURIComponent(projectId) + "/artifacts/";
      if (url.origin === location.origin && url.pathname.startsWith(prefix) &&
          !url.username && !url.password) target = url.href;
    } catch {}
  }
  if (!target) {
    target = new URL("/v1/projects/" + encodeURIComponent(projectId) +
      "/preview?revision=" + revision, location.origin).href;
  }

  let card = item.querySelector(".inline-project-preview");
  if (card && card.dataset.revision === String(revision) && card.dataset.url === target) return card;
  if (!card) {
    card = document.createElement("section");
    card.className = "inline-project-preview";
    card.setAttribute("aria-label", "Spel- och projektförhandsvisning");
    const header = document.createElement("div");
    header.className = "inline-preview-header";
    const title = document.createElement("strong");
    title.textContent = "Förhandsvisning";
    const status = document.createElement("span");
    status.className = "inline-preview-status";
    status.textContent = "Öppnar byggresultatet…";
    header.append(title, status);
    const frame = document.createElement("iframe");
    frame.className = "inline-preview-frame";
    frame.title = "Interaktiv förhandsvisning av projektet";
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups allow-downloads");
    frame.setAttribute("allow", "autoplay; fullscreen; gamepad; clipboard-read; clipboard-write");
    frame.setAttribute("allowfullscreen", "");
    frame.referrerPolicy = "no-referrer";
    frame.loading = "lazy";
    frame.addEventListener("load", () => {
      status.textContent = "Förhandsvisningen är laddad";
      card.dataset.state = "ready";
    });
    const actions = document.createElement("div");
    actions.className = "inline-preview-actions";
    const expand = document.createElement("button");
    expand.type = "button";
    expand.className = "button-secondary";
    expand.textContent = "Utöka";
    expand.setAttribute("aria-expanded", "false");
    expand.addEventListener("click", () => {
      const expanded = card.classList.toggle("is-expanded");
      expand.setAttribute("aria-expanded", String(expanded));
      expand.textContent = expanded ? "Återställ" : "Utöka";
    });
    const open = document.createElement("a");
    open.className = "button-secondary";
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Öppna separat";
    actions.append(expand, open);
    card.append(header, frame, actions);
    item.append(card);
    card._frame = frame;
    card._status = status;
    card._open = open;
  }
  card.dataset.revision = String(revision);
  card.dataset.url = target;
  card.dataset.state = "loading";
  card._status.textContent = target.includes("/artifacts/")
    ? "Öppnar det signerade byggresultatet…"
    : "Öppnar projektets förhandsvisning…";
  card._open.href = target;
  if (card._frame.src !== target) card._frame.src = target;
  return card;
}
