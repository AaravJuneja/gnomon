import { expect, test } from "bun:test";
import { readProjects } from "../src/config";
import { demoSnapshot } from "../src/demo";
import { durableDailyRows } from "../src/durable-history";
import { dayMs, usage } from "../src/usage";

function sample() {
  return demoSnapshot(new Date("2026-12-31T23:59:29Z"));
}

test("the project uses shares of the same account limits without adding Workflows to Worker history", () => {
  const snapshot = sample();
  const account = usage(snapshot, null)!;
  const selected = usage(snapshot, "image-relay")!;

  expect(account.projects.reduce((total, project) => total + project.requests!, 0)).toBe(account.accountRequests!);
  expect(account.metrics[0].used).toBe(account.accountRequests! + 318 + 237);
  expect(selected.metrics[0]).toMatchObject({ scope: "project", used: 48_702 + 3128 + 318, accountUsed: account.metrics[0].used, limit: 100_000 });
  expect(selected.history?.at(-1)).toEqual({ date: "2026-12-31", requests: 48_702 + 3128 });
  expect(selected.resetAt).toBe("2027-01-01T00:00:00.000Z");
  expect(selected.metrics.find(metric => metric.id === "d1-reads")).toMatchObject({ scope: "project", used: 1_435_203 });
  expect(selected.metrics.find(metric => metric.id === "ai")).toMatchObject({ scope: "account", used: 632 });
});

test("idle inventory and unavailable analytics are represented separately", () => {
  const snapshot = sample();
  snapshot.workerNames = ["idle-worker"];
  const idle = usage(snapshot, "worker:idle-worker")!;
  expect(idle.projects.find(project => project.id === idle.project)?.requests).toBe(0);
  expect(idle.metrics[0].scope).toBe("account");
  expect(idle.history?.every(day => day.requests === 0)).toBe(true);

  snapshot.analytics.workflowStarts = null;
  snapshot.analytics.workers = null;
  snapshot.analytics.d1 = null;
  const partial = usage(snapshot, "image-relay")!;
  expect(partial.metrics[0]).toMatchObject({ label: "Worker requests", scope: "unavailable", used: null, accountUsed: partial.accountRequests });
  expect(partial.metrics.find(metric => metric.id === "d1-reads")).toMatchObject({ scope: "unavailable", used: null });
  expect(partial.workers).toBeNull();
  expect(partial.warnings).toContain("Workflow starts are unavailable. The request gauge only reflects Workers.");
});

test("a resource cannot be counted in two projects", () => {
  expect(() => readProjects([
    { id: "one", name: "One", kv: ["shared"] },
    { id: "two", name: "Two", kv: ["shared"] },
  ])).toThrow("assigned more than once");
});

test("Durable Object allowances include all namespaces while relay counts follow the Worker and class", () => {
  const snapshot = sample();
  snapshot.workerNames = ["game-broadcast"];
  snapshot.durableRelays.push({ worker: "game-broadcast", className: "LiveRelay", upstream: "Live origin" });
  const pending = usage(snapshot, "worker:game-broadcast")!;
  expect(pending.durableRelays).toEqual([{
    worker: "game-broadcast", className: "LiveRelay", upstream: "Live origin", state: "not-deployed",
    requests: null, duration: null, activeSeconds: null, outbound: null,
  }]);

  snapshot.durableNamespaces!.push(
    { id: "live-relay", worker: "game-broadcast", className: "LiveRelay" },
    { id: "other-relay", worker: "other-worker", className: "LiveRelay" },
  );
  snapshot.analytics.durableInvocations!.push(
    { dimensions: { namespaceId: "live-relay" }, sum: { requests: 42 } },
    { dimensions: { namespaceId: "other-relay" }, sum: { requests: 7 } },
  );
  snapshot.analytics.durablePeriodic!.push(
    { dimensions: { namespaceId: "live-relay" }, sum: { activeTime: 2_500_000, duration: 0.32, inboundWebsocketMsgCount: 0, subrequests: 6 } },
    { dimensions: { namespaceId: "other-relay" }, sum: { activeTime: 5_000, duration: 0.00064, inboundWebsocketMsgCount: 20, subrequests: 80 } },
  );

  const all = usage(snapshot, null)!;
  expect(all.metrics.find(metric => metric.id === "do-requests")).toMatchObject({ used: 2003, limit: 100_000 });
  expect(all.metrics.find(metric => metric.id === "do-duration")?.used).toBeCloseTo(161.47264, 7);

  const selected = usage(snapshot, "worker:game-broadcast")!;
  expect(selected.metrics.find(metric => metric.id === "do-duration")).toMatchObject({ scope: "project", used: 0.32, limit: 13_000 });
  expect(selected.durableRelays).toEqual([{
    worker: "game-broadcast", className: "LiveRelay", upstream: "Live origin", state: "deployed",
    requests: 42, activeSeconds: 2.5, duration: 0.32, outbound: 6,
  }]);

  snapshot.durableNamespaces = null;
  const unlisted = usage(snapshot, "worker:game-broadcast")!;
  expect(unlisted.metrics.find(metric => metric.id === "do-requests")).toMatchObject({ scope: "account", used: 2003 });
  expect(unlisted.durableRelays[0]).toMatchObject({ state: "unknown", requests: null });
});

test("daily Durable Object records exclude the current UTC day and preserve unavailable metrics", () => {
  const { durableNamespaces, durableRelays } = sample();
  const dimensions = { namespaceId: "resize-relay", date: "2026-12-30" };
  const analytics = {
    durableInvocations: null,
    durablePeriodic: [
      { dimensions, sum: { activeTime: 3_500_000, duration: 0.448, inboundWebsocketMsgCount: 9, subrequests: 4 } },
      { dimensions: { ...dimensions, date: "2026-12-31" }, sum: { subrequests: 99 } },
    ],
  };
  const start = Date.parse("2026-12-24T00:00:00Z");
  const end = Date.parse("2026-12-31T00:00:00Z");
  const rows = durableDailyRows(analytics, durableNamespaces, durableRelays, start, end);
  expect(rows).toHaveLength(14);
  expect(rows[0]).toMatchObject({ day: "2026-12-24", requests: null, duration: 0, outbound: 0 });
  expect(rows.at(-1)).toEqual({
    day: "2026-12-30", scope: '["image-resize-jobs","ResizeRelay"]', requests: null, duration: 0.448, activeSeconds: 3.5, outbound: 4,
  });
  const tail = durableDailyRows(analytics, null, durableRelays, end - 2 * dayMs, end);
  expect(tail.map(row => [row.scope, row.day])).toEqual([["account", "2026-12-29"], ["account", "2026-12-30"]]);
});

test("Durable Object history keeps account totals and filters relay histories by project", () => {
  const snapshot = sample();
  const account = usage(snapshot, null)!.durableHistory!;
  expect(account.account[0].day).toBe("2026-12-30");
  expect(usage(snapshot, "image-relay")!.durableHistory).toEqual(account);
  expect(usage(snapshot, "status-page")!.durableHistory).toEqual({ account: account.account, relays: [] });
});
