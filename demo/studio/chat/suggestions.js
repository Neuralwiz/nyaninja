// Follow-up suggestions and code copy
export function attachSuggestions(item, suggestions) {
  if (!item || !suggestions?.length) return;
  if (item.querySelector(".suggestions")) return;
  const wrap = document.createElement("div");
  wrap.className = "suggestions";
  suggestions.forEach(text => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "suggestion";
    btn.textContent = text;
    btn.onclick = () => window.NyaNinjaChat?.sendMessage?.(text);
    wrap.appendChild(btn);
  });
  item.appendChild(wrap);
}

export function attachCodeCopy(container) {
  if (!container) return;
  container.querySelectorAll("pre").forEach(pre => {
    if (pre.querySelector(".copy-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "copy-btn";
    btn.textContent = "Kopiera";
    btn.onclick = async () => {
      const code = pre.querySelector("code")?.textContent || pre.textContent;
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = "Kopierad";
        setTimeout(() => btn.textContent = "Kopiera", 1400);
      } catch {
        btn.textContent = "Misslyckades";
      }
    };
    pre.style.position = "relative";
    pre.appendChild(btn);
  });
}

export function defaultSuggestions(lastText) {
  const base = ["Förklara mer", "Gör det kortare", "Visa exempel"];
  if (!lastText) return base;
  if (/spel|game/i.test(lastText)) return ["Lägg till poäng", "Gör det snabbare", "Förbättra grafiken", ...base];
  if (/kod|code|fix/i.test(lastText)) return ["Fixa felen", "Förklara koden", "Gör om", ...base];
  return base;
}