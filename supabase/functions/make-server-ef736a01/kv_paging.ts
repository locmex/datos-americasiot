// PostgREST caps every select at `max_rows` (1000 by default on Supabase) and
// returns the truncated result without an error. Any read that must see the
// whole table has to page through it explicitly.
export const KV_PAGE_SIZE = 1000;

/**
 * Reads all rows by requesting inclusive ranges [from, to] until a page comes
 * back empty. Advancing by the rows actually received (not by pageSize) keeps
 * this correct even if the server caps pages below the requested size.
 * `fetchPage` must use a stable ORDER BY so pages do not overlap or skip rows.
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<T[]>,
  pageSize: number = KV_PAGE_SIZE,
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  for (;;) {
    const page = await fetchPage(from, from + pageSize - 1);
    if (page.length === 0) return all;
    all.push(...page);
    from += page.length;
  }
}
