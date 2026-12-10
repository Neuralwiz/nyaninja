// Optional CSS hot-reload client for NyaNinja workspace previews.
// Include this script in a game/preview HTML so styles update without full reload
// when the Studio sends { type: "nyaninja:css-hot-reload" }.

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
    for (const link of links) {
      const href = link.getAttribute("href");
      if (!href) continue;
      const next = document.createElement("link");
      next.rel = "stylesheet";
      next.href = bust(href);
      next.onload = () => link.remove();
      next.onerror = () => next.remove();
      link.parentNode.insertBefore(next, link.nextSibling);
    }
    // Also re-apply any <style> tags that were injected dynamically if needed
    document.dispatchEvent(new CustomEvent("nyaninja:css-hot-reloaded"));
  }

  window.addEventListener("message", (event) => {
    if (event.data?.type !== "nyaninja:css-hot-reload") return;
    hotReloadStylesheets();
  });

  // Expose for manual use / tests
  window.NyaNinjaCssHotReload = hotReloadStylesheets;
})();
