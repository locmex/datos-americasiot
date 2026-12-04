// Shared back-off for emnify data calls that answer 429.
//
// emnify limits API calls per source IP (2,000 requests per 5 minutes) and
// every edge-function isolate calls it from Supabase's egress. Before this
// module a 429 on a data call was retried right away (three more calls per
// failure) and bulk scans kept going, so the limit never had time to clear and
// user actions such as sending an SMS failed too. This module:
//   - records a cooldown, shared through the store (KV), when emnify answers 429,
//   - doubles it while 429s keep coming soon after a cooldown ends, so a short
//     concurrency burst costs seconds and sustained throttling backs off fast,
//   - lets bulk/background calls fail fast while the cooldown lasts,
//   - leaves user-initiated calls (SMS, connectivity reset) free to try.

const COOLDOWN_KEY = "emnify:rate_cooldown";
const DEFAULT_COOLDOWN_MS = 10 * 1000;
const MAX_COOLDOWN_MS = 5 * 60 * 1000;
// A 429 this soon after the previous cooldown ended counts as the same episode.
const ESCALATION_WINDOW_MS = 60 * 1000;
const STORE_REFRESH_MS = 5 * 1000;

export interface EmnifyRateStore {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<void>;
}

export interface EmnifyRateGateOptions {
  store: EmnifyRateStore;
  now?: () => number;
}

export class EmnifyRateLimitError extends Error {
  readonly emnifyRateLimited = true;
  readonly status = 429;
  constructor(readonly retryInMs: number) {
    super(
      `emnify 429: emnify está limitando las consultas. Intenta de nuevo en ${Math.max(1, Math.ceil(retryInMs / 1000))} s.`,
    );
    this.name = "EmnifyRateLimitError";
  }
}

export function isEmnifyRateLimitError(e: unknown): e is EmnifyRateLimitError {
  return !!e && typeof e === "object" && (e as any).emnifyRateLimited === true;
}

/**
 * Cooldown for a new 429. Retry-After wins when emnify sends it. Otherwise the
 * first 429 waits 10 s and each 429 of the same episode doubles the previous
 * cooldown, up to 5 min.
 */
export function nextCooldownMs(retryAfter: string | null, previousMs: number): number {
  const seconds = Number(retryAfter);
  if (retryAfter && Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, MAX_COOLDOWN_MS);
  }
  if (previousMs > 0) return Math.min(previousMs * 2, MAX_COOLDOWN_MS);
  return DEFAULT_COOLDOWN_MS;
}

export function createEmnifyRateGate(opts: EmnifyRateGateOptions) {
  const now = opts.now ?? Date.now;
  let until = 0;
  let lastMs = 0;
  let lastStoreRead = -Infinity;

  const readStore = async () => {
    lastStoreRead = now();
    try {
      const shared = await opts.store.get(COOLDOWN_KEY);
      if (typeof shared?.until === "number" && shared.until > until) {
        until = shared.until;
        lastMs = typeof shared.ms === "number" ? shared.ms : lastMs;
      }
    } catch { /* the in-memory state still works */ }
  };

  /** Throws EmnifyRateLimitError while a 429 cooldown is active. */
  async function assertOpen(): Promise<void> {
    if (until <= now() && now() - lastStoreRead >= STORE_REFRESH_MS) await readStore();
    const left = until - now();
    if (left > 0) throw new EmnifyRateLimitError(left);
  }

  /** Records a 429 from emnify and shares the cooldown with other isolates. */
  async function record429(retryAfter: string | null): Promise<void> {
    // Concurrent calls of one burst all get 429: only the first one counts.
    if (until > now()) return;
    await readStore();
    if (until > now()) return;
    const sameEpisode = until > 0 && now() - until < ESCALATION_WINDOW_MS;
    const ms = nextCooldownMs(retryAfter, sameEpisode ? lastMs : 0);
    until = now() + ms;
    lastMs = ms;
    try {
      await opts.store.set(COOLDOWN_KEY, { until, ms });
    } catch { /* the in-memory state still works */ }
    console.log(`emnify: 429 en una consulta, en espera hasta ${new Date(until).toISOString()}`);
  }

  return { assertOpen, record429 };
}
