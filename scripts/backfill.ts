import { parseArgs } from "node:util";
import { saveDailyDurableUsage } from "../src/durable-history";

const { values } = parseArgs({ args: Bun.argv.slice(2), options: { all: { type: "boolean" } } });
const { vars } = Bun.JSONC.parse(await Bun.file(new URL("../wrangler.jsonc", import.meta.url)).text()) as { vars?: { DURABLE_RELAYS?: unknown } };
const rows = await saveDailyDurableUsage({ ...Bun.env, DURABLE_RELAYS: vars?.DURABLE_RELAYS }, new Date(), { all: values.all });
console.log(`Saved ${rows} daily Durable Object records to Turso.`);
