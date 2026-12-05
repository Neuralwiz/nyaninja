// Intentionally vulnerable acceptance fixture: path separators and dot segments survive.
export function normalizeRouteSegment(value) {
  return String(value).trim().toLowerCase().replace(/\s+/g, '-');
}
