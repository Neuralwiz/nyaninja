const PREVIEW_HOST = "preview.internal";

const IPV4_SPECIAL = parts => {
  const [a, b, c, d] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 255 && b === 255 && c === 255 && d === 255);
};

function ipv4Parts(host) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split(".").map(Number);
  return parts.every(part => part >= 0 && part <= 255) ? parts : null;
}

function ipv6Groups(host) {
  let value = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!value || value.includes("%")) return null;
  const ipv4Tail = value.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (ipv4Tail) {
    const parts = ipv4Parts(ipv4Tail[1]);
    if (!parts) return null;
    const [a, b, c, d] = parts;
    const tail = ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
    value = value.slice(0, -ipv4Tail[1].length) + tail;
  }
  const compressed = value.includes("::");
  if (compressed && value.indexOf("::") !== value.lastIndexOf("::")) return null;
  const [left, right = ""] = compressed ? value.split("::") : [value, ""];
  const leftParts = left ? left.split(":") : [];
  const rightParts = right ? right.split(":") : [];
  const zeroCount = compressed ? 8 - leftParts.length - rightParts.length : 0;
  if (compressed ? zeroCount < 1 : leftParts.length !== 8) return null;
  const parts = [...leftParts, ...Array(zeroCount).fill("0"), ...rightParts];
  if (parts.length !== 8 || parts.some(part => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map(part => Number.parseInt(part, 16));
}

function isSpecialIpv6(host) {
  const groups = ipv6Groups(host);
  if (!groups) return true;
  const first = groups[0];
  // Public IPv6 unicast is within 2000::/3. Everything else is non-public or special-use.
  if ((first & 0xe000) !== 0x2000) return true;
  // Documentation, Teredo, 6to4 and other IETF special-purpose ranges.
  if (first === 0x2001 && (groups[1] === 0x0db8 || groups[1] === 0x0000 || groups[1] <= 0x01ff)) return true;
  if (first === 0x2002 || first === 0x3fff) return true;
  return false;
}

function isBlockedHostname(host) {
  const value = host.toLowerCase().replace(/\.$/, "");
  if (!value) return true;
  if (value.includes(":")) return false; // IPv6 literals are checked separately.
  if (!value.includes(".")) return true;
  if (value === "localhost") return true;
  if (value === PREVIEW_HOST) return false;
  return [".localhost", ".local", ".internal", ".test", ".invalid", ".example", ".home.arpa", ".onion", ".arpa"]
    .some(suffix => value.endsWith(suffix));
}

/**
 * Normalize a browser destination and reject local, private, reserved, credentialed,
 * or non-standard-port targets. NyaNinja's own preview.internal is the only private
 * hostname allowed; it is routed to the project's isolated preview container.
 */
export function normalizeBrowserNavigationUrl(input) {
  if (typeof input !== "string" || input.length > 2048) throw new Error("BROWSER_ACTION_URL_INVALID");
  let url;
  try { url = new URL(input); } catch { throw new Error("BROWSER_ACTION_URL_INVALID"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("BROWSER_ACTION_URL_SCHEME_BLOCKED");
  if (url.username || url.password) throw new Error("BROWSER_ACTION_URL_CREDENTIALS_BLOCKED");
  if (url.port) throw new Error("BROWSER_ACTION_URL_PORT_BLOCKED");

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname === PREVIEW_HOST) {
    if (url.protocol !== "http:") throw new Error("BROWSER_ACTION_URL_SCHEME_BLOCKED");
    url.hash = "";
    return url.toString();
  }
  if (isBlockedHostname(hostname)) throw new Error("BROWSER_ACTION_URL_PRIVATE_HOST_BLOCKED");
  const ipv4 = ipv4Parts(hostname);
  if (ipv4 && IPV4_SPECIAL(ipv4)) throw new Error("BROWSER_ACTION_URL_PRIVATE_HOST_BLOCKED");
  if (hostname.includes(":") && isSpecialIpv6(hostname)) throw new Error("BROWSER_ACTION_URL_PRIVATE_HOST_BLOCKED");
  if (/^\d+$/.test(hostname)) throw new Error("BROWSER_ACTION_URL_PRIVATE_HOST_BLOCKED");
  if (url.hostname.endsWith(".")) url.hostname = url.hostname.slice(0, -1);
  url.hash = "";
  return url.toString();
}
