import type { Row } from "./cloudflare";
import { type Snapshot, utcWindow } from "./usage";

export function demoSnapshot(now: Date): Snapshot {
  const { dates } = utcWindow(now);
  const samples = [
    { name: "image-relay", requests: [25590, 36240, 51820, 40910, 54610, 71120, 48702], errors: 12 },
    { name: "image-resize-jobs", requests: [2240, 2150, 2450, 3910, 4600, 3610, 3128], errors: 2 },
    { name: "status-page", requests: [7120, 6840, 5780, 8400, 8950, 7360, 6820], errors: 0 },
    { name: "mail-hooks", requests: [823, 962, 1121, 1052, 1254, 1290, 913], errors: 1 },
    { name: "edge-redirect", requests: [328, 302, 310, 243, 302, 351, 287], errors: 0 },
  ];
  const workers = samples.map(value => ({
    dimensions: { scriptName: value.name }, sum: { requests: value.requests.at(-1)!, errors: value.errors },
  }));
  const history = dates.flatMap((date, index) => samples.map(value => ({
    dimensions: { date, scriptName: value.name }, sum: { requests: value.requests[index] },
  })));
  const kv: Row[] = [
    ["images", "read", 31622], ["images", "write", 781], ["images", "delete", 18], ["images", "list", 5],
    ["status", "read", 6300], ["status", "write", 19], ["status", "delete", 2],
  ].map(([namespaceId, actionType, requests]) => ({
    dimensions: { namespaceId: String(namespaceId), actionType: String(actionType) }, sum: { requests: Number(requests) },
  }));
  const relay = { worker: "image-resize-jobs", className: "ResizeRelay", upstream: "Image origin" };
  const days = dates.slice(0, -1).map((day, index) => {
    const requests = samples[1].requests[index];
    const activeSeconds = requests / 2;
    return { day, requests, activeSeconds, duration: activeSeconds * 0.128, outbound: Math.round(requests / 7) };
  }).reverse();

  return {
    mode: "demo", accountName: "Sample account", now,
    projects: [
      { id: "image-relay", name: "Image relay", workers: ["image-relay", "image-resize-jobs"], workflows: ["resize"], d1: ["images"], kv: ["images"], queues: ["images"] },
      { id: "status-page", name: "Status page", workers: ["status-page"], workflows: [], d1: ["status"], kv: ["status"], queues: [] },
      { id: "mail-hooks", name: "Mail hooks", workers: ["mail-hooks"], workflows: ["deliver"], d1: [], kv: [], queues: ["mail"] },
    ],
    durableNamespaces: [{ id: "resize-relay", worker: "image-resize-jobs", className: "ResizeRelay" }],
    durableRelays: [relay],
    durableHistory: { account: days, relays: [{ ...relay, days }] },
    analytics: {
      workers, history, kv,
      today: [{ sum: { requests: workers.reduce((total, row) => total + row.sum.requests, 0) } }],
      workflowStarts: [{ dimensions: { workflowName: "resize" }, count: 318 }, { dimensions: { workflowName: "deliver" }, count: 237 }],
      workflowSteps: [{ dimensions: { workflowName: "resize" }, count: 1481 }, { dimensions: { workflowName: "deliver" }, count: 977 }],
      d1: [
        { dimensions: { databaseId: "images" }, sum: { rowsRead: 1_435_203, rowsWritten: 8673 } },
        { dimensions: { databaseId: "status" }, sum: { rowsRead: 73_369, rowsWritten: 621 } },
      ],
      queues: [
        { dimensions: { queueId: "images" }, sum: { billableOperations: 3801 } },
        { dimensions: { queueId: "mail" }, sum: { billableOperations: 921 } },
      ],
      ai: [{ sum: { totalNeurons: 632 } }],
      durableInvocations: [{ dimensions: { namespaceId: "resize-relay" }, sum: { requests: 1934 } }],
      durablePeriodic: [{ dimensions: { namespaceId: "resize-relay" }, sum: {
        activeTime: 1_259_000_000, duration: 161.152, inboundWebsocketMsgCount: 0, subrequests: 268,
      } }],
    },
  };
}
