import { expect, test } from "bun:test";
import { readProjects } from "../src/config";
import { demoSnapshot } from "../src/demo";
import { usage } from "../src/usage";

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
