function fuzzyMatch(haystack: string, needle: string): boolean {
  let i = 0;
  let j = 0;
  while (i < haystack.length && j < needle.length) {
    if (haystack[i] === needle[j]) j++;
    i++;
  }
  return j === needle.length;
}

function compileSearchRegex(rawQuery: string, forceRegex = false): RegExp | null {
  const q = rawQuery.trim();
  if (!q) return null;
  // Support explicit /pattern/flags syntax
  if (q.length >= 2 && q.startsWith('/')) {
    const lastSlash = q.lastIndexOf('/');
    if (lastSlash > 0) {
      const pattern = q.slice(1, lastSlash);
      // g/y make RegExp.test() stateful (lastIndex), which would skip matches
      // across rooms/messages; search always tests the whole string.
      const flags = (q.slice(lastSlash + 1) || 'i').replace(/[gy]/g, '');
      try {
        return new RegExp(pattern, flags);
      } catch {
        return null;
      }
    }
  }
  if (forceRegex) {
    try {
      return new RegExp(q, 'i');
    } catch {
      return null;
    }
  }
  return null;
}

export function matchesQuery(haystack: string, rawQuery: string, useRegex = false): boolean {
  const q = rawQuery.trim();
  if (!q) return true;
  const rx = compileSearchRegex(q, useRegex);
  if (rx) {
    return rx.test(haystack);
  }
  if (useRegex) {
    // Invalid regex when regex mode is explicitly enabled: don't match everything or fake-match
    return false;
  }
  const lowerHay = haystack.toLowerCase();
  const lowerQ = q.toLowerCase();
  if (lowerHay.includes(lowerQ)) return true;
  return fuzzyMatch(lowerHay, lowerQ);
}
