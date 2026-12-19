export const resourceKinds = ["workers", "workflows", "d1", "kv", "queues"] as const;
type ResourceKind = (typeof resourceKinds)[number];

export type Project = { id: string; name: string } & Partial<Record<ResourceKind, string[]>>;
export type DurableRelay = { worker: string; className: string; upstream: string };

export const durableRelays = [
  { worker: "flagfall", className: "SesseLive", upstream: "Sesse" },
] satisfies DurableRelay[];

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  DASHBOARD_PASSWORD?: string;
  DASHBOARD_SESSION_KEY?: string;
  LOGIN_ATTEMPTS: { limit(options: { key: string }): Promise<{ success: boolean }> };
  DEMO_MODE?: string;
  ACCOUNT_NAME?: string;
  PROJECTS?: unknown;
  DURABLE_RELAYS?: unknown;
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
}

export function readDurableRelays(value: unknown): DurableRelay[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("DURABLE_RELAYS must be an array.");

  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") throw new Error("Invalid relay in DURABLE_RELAYS.");
    const { worker, className, upstream } = entry as Record<string, unknown>;
    if (typeof worker !== "string" || typeof className !== "string" || typeof upstream !== "string" ||
        !worker.trim() || !className.trim() || !upstream.trim()) {
      throw new Error("Each durable relay needs a Worker, class name, and upstream label.");
    }
    return { worker: worker.trim(), className: className.trim(), upstream: upstream.trim() };
  });
}

export function readProjects(value: unknown): Project[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("PROJECTS must be an array.");
  const seenIds = new Set<string>();
  const owners = new Set<string>();

  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") throw new Error("Invalid project in PROJECTS.");
    const { id, name, ...resources } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || seenIds.has(id)) {
      throw new Error("Project IDs must be unique lowercase slugs.");
    }
    if (typeof name !== "string" || !name.trim()) throw new Error(`Project ${id} needs a name.`);
    seenIds.add(id);
    const project: Project = { id, name: name.trim() };

    for (const kind of resourceKinds) {
      const names = resources[kind];
      if (names === undefined) continue;
      if (!Array.isArray(names)) throw new Error(`${id}.${kind} must be an array.`);
      project[kind] = names.map((resource: unknown) => {
        if (typeof resource !== "string" || !resource.trim() || resource.trim() !== resource) {
          throw new Error(`${id}.${kind} contains an invalid resource ID or name.`);
        }
        const key = `${kind}:${resource}`;
        if (owners.has(key)) throw new Error(`${kind} resource ${resource} is assigned more than once.`);
        owners.add(key);
        return resource;
      });
    }
    return project;
  });
}
