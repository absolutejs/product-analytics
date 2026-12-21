import { describe, expect, test } from "bun:test";
import { createProductAnalyticsHealthChecks } from "../src/health";

const HOUR = 60 * 60_000;

const check = (
  lastReceivedAt: number | null,
  options: { expected?: boolean; now?: number; startedAt?: number } = {},
) => {
  const [definition] = createProductAnalyticsHealthChecks({
    ...(options.expected === undefined
      ? {}
      : { expected: () => options.expected === true }),
    lastReceivedAt: async () => lastReceivedAt,
    now: () => options.now ?? 100 * HOUR,
    staleAfterMs: 6 * HOUR,
    startedAt: options.startedAt ?? 0,
  });
  if (!definition) throw new Error("no check");
  return definition.check();
};

describe("product analytics health", () => {
  test("is one team check", () => {
    const [definition] = createProductAnalyticsHealthChecks({
      lastReceivedAt: () => null,
    });
    expect(definition?.name).toBe("product_analytics_tracking");
    expect(definition?.describe?.audience).toBe("team");
  });

  test("passes while data arrives and fails once it stops", async () => {
    expect(await check(99 * HOUR)).toMatchObject({ status: "pass" });
    expect(await check(90 * HOUR)).toMatchObject({
      message: "Tracking data stopped arriving 10 h ago",
      status: "fail",
    });
  });

  test("a quiet period that isn't expected doesn't fail", async () => {
    expect(await check(90 * HOUR, { expected: false })).toMatchObject({
      status: "pass",
    });
  });

  test("no data at all fails once collection has run past the limit", async () => {
    expect(await check(null, { now: 2 * HOUR, startedAt: 0 })).toMatchObject({
      status: "pass",
    });
    expect(await check(null)).toMatchObject({
      message:
        "No tracking data has arrived in the 100 h since collection started",
      status: "fail",
    });
  });

  test("signals: delivery failures fail, a missing expected event warns", async () => {
    const evidence = {
      asOf: 100 * HOUR,
      attempts: 100,
      covered: true,
      expected: [] as { current: number; event: string; previous: number }[],
      failurePercent: 20,
      failures: 2,
      lastActivity: new Date(99 * HOUR).toISOString(),
      minimumAttempts: 20,
      recentConsentedLogins: 3,
      staleHours: 6,
    };
    const run = async (overrides: Partial<typeof evidence>) => {
      const checks = createProductAnalyticsHealthChecks({
        signals: () => ({ ...evidence, ...overrides }),
      });
      expect(checks.map((entry) => entry.name)).toEqual([
        "product_analytics_signals",
      ]);
      return checks[0]?.check();
    };
    expect(await run({})).toMatchObject({ status: "pass" });
    expect(await run({ failures: 40 })).toMatchObject({
      observed: { signals: ["delivery-failures"] },
      status: "fail",
    });
    expect(
      await run({
        expected: [{ current: 0, event: "deal.created", previous: 9 }],
      }),
    ).toMatchObject({
      observed: { signals: ["missing:deal.created"] },
      status: "warn",
    });
  });

  test("a reader that throws warns", async () => {
    const [definition] = createProductAnalyticsHealthChecks({
      lastReceivedAt: () => {
        throw new Error("db down");
      },
    });
    expect(await definition?.check()).toMatchObject({ status: "warn" });
  });
});
