// Premium asset cards for chat
export function attachAssetCard(item, asset) {
  if (!item || !asset) return;
  let group = item.querySelector(".asset-cards");
  if (!group) {
    group = document.createElement("div");
    group.className = "asset-cards";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const card = document.createElement("div");
  card.className = "asset-card";
  card.dataset.status = asset.status || "ready";
  const preview = asset.preview || asset.url || asset.thumbnail;
  card.innerHTML = `
    <div class="asset-preview">${preview ? `<img src="${esc(preview)}" alt="" loading="lazy">` : `<div class="asset-placeholder">${esc(asset.kind || "asset")}</div>`}</div>
    <div class="asset-meta">
      <div class="asset-name">${esc(asset.name || asset.id || "Asset")}</div>
      <div class="asset-kind">${esc(asset.kind || asset.type || "")}</div>
      ${asset.sha ? `<div class="asset-sha">${esc(asset.sha.slice(0, 12))}</div>` : ""}
    </div>
  `;
  if (asset.url) {
    card.onclick = () => window.open(asset.url, "_blank");
    card.style.cursor = "pointer";
  }
  group.appendChild(card);
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}