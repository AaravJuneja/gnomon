import { parseArgs } from "node:util";
import { env } from "node:process";
import { durableRelays } from "../src/config";
import { saveDailyDurableUsage } from "../src/durable-history";

const { values } = parseArgs({ options: { all: { type: "boolean" }, help: { type: "boolean", short: "h" } } });

if (values.help) {
  console.log("Usage: bun run history:backfill [--all]\nWithout --all, records the last seven complete UTC days.");
} else {
  const rows = await saveDailyDurableUsage({ ...env, DURABLE_RELAYS: durableRelays }, new Date(), { all: values.all });
  console.log(`Saved ${rows} daily Durable Object records to Turso.`);
}
