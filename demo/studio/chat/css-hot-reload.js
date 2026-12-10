// CSS hot-reload client for NyaNinja workspace previews.
// Listens for { type: "nyaninja:css-hot-reload" } and refreshes stylesheets
// without a full page reload. Auto-injected by preview-frame.html when possible.

(function () {
  if (typeof window === "undefined") return;

  function bust(url) {
    try {
      const u = new URL(url, location.href);
      u.searchParams.set("_css", String(Date.now()));
      return u.toString();
    } catch {
      return url + (url.includes("?") ? "&" : "?") + "_css=" + Date.now();
    }
  }

  function hotReloadStylesheets() {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
    let replaced = 0;
    for (const link of links) {
      const href = link.getAttribute("href");
      if (!href || href.startsWith("data:")) continue;
      const next = document.createElement("link");
      next.rel = "stylesheet";
      next.href = bust(href);
      if (link.media) next.media = link.media;
      next.onload = () => { link.remove(); replaced++; };
      next.onerror = () => next.remove();
      link.parentNode.insertBefore(next, link.nextSibling);
    }
    document.dispatchEvent(new CustomEvent("nyaninja:css-hot-reloaded", { detail: { replaced } }));
  }

  window.addEventListener("message", (event) => {
    if (event.data?.type !== "nyaninja:css-hot-reload") return;
    hotReloadStylesheets();
  });

  window.NyaNinjaCssHotReload = hotReloadStylesheets;
})();
