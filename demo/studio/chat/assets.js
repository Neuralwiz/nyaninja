import { safeHttpUrl } from "./safe-html.js";

export function attachAssetCard(item, asset) {
  if (!item || !asset) return;
  let group = item.querySelector(".asset-cards");
  if (!group) {
    group = document.createElement("div");
    group.className = "asset-cards";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const key = String(asset.id || asset.sha || asset.name || "");
  if (key && [...group.children].some(node => node.dataset.assetKey === key)) return;
  const card = document.createElement("article");
  card.className = "asset-card";
  card.dataset.status = String(asset.status || "ready");
  if (key) card.dataset.assetKey = key;
  const previewUrl = safeHttpUrl(asset.preview || asset.url || asset.thumbnail, { allowRelative: true });
  const preview = document.createElement("div");
  preview.className = "asset-preview";
  if (previewUrl) {
    const image = document.createElement("img");
    image.src = previewUrl;
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    preview.append(image);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "asset-placeholder";
    placeholder.textContent = String(asset.kind || "asset");
    preview.append(placeholder);
  }
  const meta = document.createElement("div");
  meta.className = "asset-meta";
  const name = document.createElement("div");
  name.className = "asset-name";
  name.textContent = String(asset.name || asset.id || "Asset");
  const kind = document.createElement("div");
  kind.className = "asset-kind";
  kind.textContent = String(asset.kind || asset.type || "");
  meta.append(name, kind);
  if (asset.sha) {
    const hash = document.createElement("div");
    hash.className = "asset-sha";
    hash.textContent = String(asset.sha).slice(0, 12);
    meta.append(hash);
  }
  card.append(preview, meta);
  if (previewUrl) {
    card.tabIndex = 0;
    card.setAttribute("role", "link");
    card.addEventListener("click", () => window.open(previewUrl, "_blank", "noopener,noreferrer"));
    card.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        window.open(previewUrl, "_blank", "noopener,noreferrer");
      }
    });
  }
  group.append(card);
}
