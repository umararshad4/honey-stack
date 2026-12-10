// For small client-side collections. Remote lists should apply this contract in the API.
export function queryPage(rows, { matches = () => true, compare, page = 1, size = 12 } = {}) {
  const filtered = rows.filter(matches);
  if (compare) filtered.sort(compare);
  const pageSize = Math.max(1, Math.trunc(size) || 1);
  const count = filtered.length;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const current = Math.max(1, Math.min(pages, Math.trunc(page) || 1));
  const offset = (current - 1) * pageSize;
  return { items: filtered.slice(offset, offset + pageSize), count, pages, current,
    first: count ? offset + 1 : 0, last: Math.min(offset + pageSize, count) };
}

// null is a non-interactive gap. Always keep both endpoints.
export function pageLinks(current, pages) {
  const result = [];
  for (const n of [...new Set([1, current - 1, current, current + 1, pages])].filter(n => n >= 1 && n <= pages).sort((a,b) => a-b)) {
    const previous = result.at(-1);
    if (previous && n === previous + 2) result.push(n - 1);
    else if (previous && n > previous + 2) result.push(null);
    result.push(n);
  }
  return result;
}
