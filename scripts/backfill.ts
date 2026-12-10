import { saveDailyDurableUsage } from "../src/durable-history";

const { vars } = Bun.JSONC.parse(await Bun.file(new URL("../wrangler.jsonc", import.meta.url)).text()) as { vars?: { DURABLE_RELAYS?: unknown } };
const rows = await saveDailyDurableUsage({ ...Bun.env, DURABLE_RELAYS: vars?.DURABLE_RELAYS }, new Date());
console.log(`Saved ${rows} daily Durable Object records to Turso.`);
