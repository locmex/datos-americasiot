import { describe, expect, it } from "vitest";
import {
  createEmnifyRateGate,
  isEmnifyRateLimitError,
  nextCooldownMs,
} from "./rate-limit.ts";

function setup() {
  let clock = 1_000_000;
  const stored: Record<string, any> = {};
  let reads = 0;
  const store = {
    get: async (k: string) => { reads++; return stored[k] ?? null; },
    set: async (k: string, v: any) => { stored[k] = v; },
  };
  const make = () => createEmnifyRateGate({ store, now: () => clock });
  return {
    make,
    stored,
    reads: () => reads,
    advance: (ms: number) => { clock += ms; },
  };
}

async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
}

describe("createEmnifyRateGate", () => {
  it("lets calls through when there was no 429", async () => {
    const t = setup();
    await expect(t.make().assertOpen()).resolves.toBeUndefined();
  });

  it("fails fast with a 429 error after a 429, until the cooldown ends", async () => {
    const t = setup();
    const gate = t.make();
    await gate.record429(null);
    const e: any = await rejection(gate.assertOpen());
    expect(isEmnifyRateLimitError(e)).toBe(true);
    expect(e.status).toBe(429);
    expect(e.message).toMatch(/^emnify 429: /);
    expect(e.message).toContain("10 s");
    t.advance(10_000);
    await expect(gate.assertOpen()).resolves.toBeUndefined();
  });

  it("honors Retry-After", async () => {
    const t = setup();
    const gate = t.make();
    await gate.record429("90");
    t.advance(60_000);
    await expect(gate.assertOpen()).rejects.toThrow("30 s");
    t.advance(30_000);
    await expect(gate.assertOpen()).resolves.toBeUndefined();
  });

  it("doubles the cooldown while 429s keep coming, up to 5 min", async () => {
    const t = setup();
    const gate = t.make();
    const seen: number[] = [];
    for (let i = 0; i < 7; i++) {
      await gate.record429(null);
      seen.push(t.stored["emnify:rate_cooldown"].ms);
      t.advance(t.stored["emnify:rate_cooldown"].ms + 1_000); // 429 again 1 s after it ends
    }
    expect(seen).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
  });

  it("starts again at 10 s when the next 429 comes long after the last cooldown", async () => {
    const t = setup();
    const gate = t.make();
    await gate.record429(null);
    t.advance(10_000);
    await gate.record429(null);
    expect(t.stored["emnify:rate_cooldown"].ms).toBe(20_000);
    t.advance(20_000 + 60_000);
    await gate.record429(null);
    expect(t.stored["emnify:rate_cooldown"].ms).toBe(10_000);
  });

  it("counts the 429s of one burst once", async () => {
    const t = setup();
    const gate = t.make();
    await Promise.all(Array.from({ length: 6 }, () => gate.record429(null)));
    await gate.record429(null);
    expect(t.stored["emnify:rate_cooldown"]).toEqual({ until: 1_000_000 + 10_000, ms: 10_000 });
  });

  it("shares the cooldown with another instance through the store", async () => {
    const t = setup();
    const other = t.make(); // a different isolate, created before the 429
    await t.make().record429("60");
    expect(t.stored["emnify:rate_cooldown"].until).toBe(1_000_000 + 60_000);
    await expect(other.assertOpen()).rejects.toSatisfy(isEmnifyRateLimitError);
  });

  it("escalates from a cooldown another instance recorded", async () => {
    const t = setup();
    await t.make().record429(null);
    const other = t.make();
    t.advance(10_000 + 1_000);
    await other.record429(null);
    expect(t.stored["emnify:rate_cooldown"].ms).toBe(20_000);
  });

  it("does not read the store on every call", async () => {
    const t = setup();
    const gate = t.make();
    await gate.assertOpen();
    await gate.assertOpen();
    await gate.assertOpen();
    expect(t.reads()).toBe(1);
    t.advance(5_000);
    await gate.assertOpen();
    expect(t.reads()).toBe(2);
  });

  it("keeps working when the store fails", async () => {
    const gate = createEmnifyRateGate({
      store: {
        get: async () => { throw new Error("kv down"); },
        set: async () => { throw new Error("kv down"); },
      },
      now: () => 1_000,
    });
    await gate.record429(null);
    await expect(gate.assertOpen()).rejects.toSatisfy(isEmnifyRateLimitError);
  });
});

describe("nextCooldownMs", () => {
  it("uses Retry-After when valid, capped at 5 min", () => {
    expect(nextCooldownMs("20", 0)).toBe(20_000);
    expect(nextCooldownMs("20", 80_000)).toBe(20_000);
    expect(nextCooldownMs("3600", 0)).toBe(300_000);
  });

  it("falls back to 10 s, or double the previous cooldown", () => {
    expect(nextCooldownMs(null, 0)).toBe(10_000);
    expect(nextCooldownMs("abc", 0)).toBe(10_000);
    expect(nextCooldownMs("0", 0)).toBe(10_000);
    expect(nextCooldownMs(null, 40_000)).toBe(80_000);
    expect(nextCooldownMs(null, 200_000)).toBe(300_000);
  });
});
