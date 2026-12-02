import { describe, expect, it } from "vitest";
import { fetchAllPages } from "./kv_paging.ts";

// Simulates PostgREST: inclusive range, silently capped at `maxRows` per request.
const source = (total: number, maxRows = 1000) => {
  const rows = Array.from({ length: total }, (_, i) => i);
  const calls: Array<[number, number]> = [];
  const fetchPage = async (from: number, to: number) => {
    calls.push([from, to]);
    return rows.slice(from, Math.min(to + 1, from + maxRows));
  };
  return { rows, calls, fetchPage };
};

describe("fetchAllPages", () => {
  it("returns every row when the table holds more than one page (1149 chips)", async () => {
    const s = source(1149);
    const out = await fetchAllPages(s.fetchPage);
    expect(out).toEqual(s.rows);
  });

  it("does not stop early when the server caps pages below the requested size", async () => {
    const s = source(1149, 500);
    const out = await fetchAllPages(s.fetchPage, 1000);
    expect(out).toEqual(s.rows);
  });

  it("returns an empty list for an empty table", async () => {
    const s = source(0);
    expect(await fetchAllPages(s.fetchPage)).toEqual([]);
  });

  it("returns exactly one page's rows when the total is an exact multiple of the page size", async () => {
    const s = source(1000);
    const out = await fetchAllPages(s.fetchPage);
    expect(out).toHaveLength(1000);
    expect(s.calls).toEqual([[0, 999], [1000, 1999]]);
  });

  it("propagates fetch errors", async () => {
    await expect(fetchAllPages(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  });
});
