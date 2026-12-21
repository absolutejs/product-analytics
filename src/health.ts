/**
 * `@absolutejs/product-analytics/health` — a check, for `@absolutejs/health`,
 * that product tracking is still arriving. The browser client is best effort
 * and reports nothing when it fails, so the only server-side sign that
 * tracking broke (a blocked endpoint, a failing collector, a client that
 * stopped loading) is that data stops arriving.
 *
 *   const checker = createHealthChecker({
 *     checks: createProductAnalyticsHealthChecks({
 *       lastReceivedAt: () => readNewestSnapshotTime(), // from your store
 *       staleAfterMs: 6 * 60 * 60_000,
 *     }),
 *   });
 *
 * With `signals`, it also runs `trackingSignals` (consenting sign-ins with
 * no activity, the clients' own delivery failure counts, expected events
 * gone missing).
 *
 * It judges with `trackingCoverage`, so quiet hours don't fail: set
 * `staleAfterMs` past your longest normal gap, or pass `expected` to say when
 * data should be arriving.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
} from "@absolutejs/health";
import { trackingCoverage } from "./catalog";
import { trackingSignals, type TrackingSignalInput } from "./reporting";

export type ProductAnalyticsHealthOptions = {
  /** When the newest tracking observation was received, or null for none.
   *  Gives the `product_analytics_tracking` check. */
  lastReceivedAt?: () => number | null | Promise<number | null>;
  /** The evidence for `trackingSignals` (consenting sign-ins, last activity,
   *  the clients' cumulative delivery attempts and failures, and expected
   *  events). Gives the `product_analytics_signals` check: stale collection
   *  and client delivery failures fail, a missing expected event warns. */
  signals?: () => TrackingSignalInput | Promise<TrackingSignalInput>;
  /** When collection started. Default: when the checks are created. */
  startedAt?: number;
  /** How long without data before tracking counts as stopped. Default 24 h. */
  staleAfterMs?: number;
  /** Whether data should be arriving now (for example, not on a weekend for
   *  a business tool). Default: always. */
  expected?: () => boolean | Promise<boolean>;
  /** Suggested status page heading, for a check you make public. */
  group?: string;
  /** Change the check's title, impact, audience, group or summary. */
  describe?: Partial<HealthDescription>;
  /** Clock, for tests. */
  now?: () => number;
};

const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60_000;

const duration = (ms: number) =>
  ms >= 60 * 60_000
    ? `${Math.round(ms / (60 * 60_000))} h`
    : `${Math.max(1, Math.round(ms / 60_000))} min`;

export const createProductAnalyticsHealthChecks = (
  options: ProductAnalyticsHealthOptions,
): HealthCheckDefinition[] => {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const audience = options.describe?.audience ?? "team";
  const verdict = (
    status: CheckResult["status"],
    message: string,
    observed?: Record<string, unknown>,
  ): CheckResult => ({ message, status, ...(observed && { observed }) });
  const describe = (
    defaults: Partial<HealthDescription> & { summary: string; title: string },
  ): HealthDescription => ({
    impact: "degraded",
    ...defaults,
    ...(options.group && audience === "public" && { group: options.group }),
    ...options.describe,
    audience,
    source: "@absolutejs/product-analytics",
  });
  const checks: HealthCheckDefinition[] = [];
  const readLast = options.lastReceivedAt;
  if (readLast)
    checks.push({
      check: async () => {
        let lastReceivedAt: number | null;
        let expected: boolean;
        try {
          [lastReceivedAt, expected] = await Promise.all([
            readLast(),
            options.expected?.() ?? true,
          ]);
        } catch {
          return verdict("warn", "When tracking last arrived couldn't be read");
        }
        const asOf = now();
        const observed = { lastReceivedAt, staleAfterMs };
        const coverage = trackingCoverage({
          asOf,
          expected,
          lastReceivedAt,
          staleAfterMs,
          startedAt,
        });
        if (coverage === "missing")
          return verdict(
            "fail",
            `No tracking data has arrived in the ${duration(asOf - startedAt)} since collection started`,
            observed,
          );
        if (coverage === "stale" && lastReceivedAt !== null)
          return verdict(
            "fail",
            `Tracking data stopped arriving ${duration(asOf - lastReceivedAt)} ago`,
            observed,
          );
        if (coverage === "invalid-clock")
          return verdict(
            "warn",
            "The newest tracking data is dated in the future",
            observed,
          );
        if (coverage === "awaiting-data")
          return verdict(
            "pass",
            "Waiting for the first tracking data",
            observed,
          );
        return verdict("pass", "Tracking data is arriving", observed);
      },
      describe: describe({
        summary: `No product tracking has arrived for ${duration(staleAfterMs)}: the collector endpoint fails or is blocked, or the client stopped loading. Reports and account health go blind.`,
        title: "Product analytics tracking",
      }),
      kind: "readiness",
      name: "product_analytics_tracking",
    });
  const readSignals = options.signals;
  if (readSignals)
    checks.push({
      check: async () => {
        let signals: ReturnType<typeof trackingSignals>;
        try {
          signals = trackingSignals(await readSignals());
        } catch {
          return verdict("warn", "The tracking evidence couldn't be read");
        }
        const observed = { signals: signals.map((signal) => signal.key) };
        const failing = signals.filter(
          (signal) => !signal.key.startsWith("missing:"),
        );
        if (failing.length > 0)
          return verdict(
            "fail",
            failing.map((signal) => signal.message).join(" "),
            observed,
          );
        if (signals.length > 0)
          return verdict(
            "warn",
            signals.map((signal) => signal.message).join(" "),
            observed,
          );
        return verdict("pass", "Tracking is collected and delivered", observed);
      },
      describe: describe({
        summary:
          "Consenting users sign in but no browser activity arrives, clients report failing deliveries, or an expected event stopped arriving.",
        title: "Product analytics collection",
      }),
      kind: "readiness",
      name: "product_analytics_signals",
    });
  return checks;
};
