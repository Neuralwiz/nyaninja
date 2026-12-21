/**
 * Exact surgical matches must be unique, including overlapping occurrences.
 * Searching again from first + find.length misses a second match that starts
 * inside the first one, so "aa" in "aaa" would look unique and patch the wrong span.
 */
export function locateUniqueExactMatch(source, find) {
  if (typeof source !== 'string' || typeof find !== 'string' || find.length < 1) {
    return { status: 'missing', index: -1 };
  }
  const first = source.indexOf(find);
  if (first < 0) return { status: 'missing', index: -1 };
  if (source.indexOf(find, first + 1) !== -1) return { status: 'ambiguous', index: first };
  return { status: 'unique', index: first };
}

export function countExactMatches(source, find) {
  if (typeof source !== 'string' || typeof find !== 'string' || find.length < 1) return 0;
  let count = 0;
  let offset = 0;
  while ((offset = source.indexOf(find, offset)) !== -1) {
    count += 1;
    offset += 1;
  }
  return count;
}
