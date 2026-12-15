import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "gnomon",
		workersDev: false,
		previewUrls: false,
		observability: { enabled: false },
		domains: ["gnomon.squeakyfiddlepro.me"],
		compatibilityDate: "2026-12-10",
		entrypoint: "src/index.ts",
		assets: {
			runWorkerFirst: true,
		},
		triggers: [
			triggers.scheduled({
				schedule: "15 2 * * *",
			}),
		],
		env: {
			CF_ACCOUNT_ID: bindings.secret(),
			CF_API_TOKEN: bindings.secret(),
			DASHBOARD_PASSWORD: bindings.secret(),
			DASHBOARD_SESSION_KEY: bindings.secret(),
			TURSO_AUTH_TOKEN: bindings.secret(),
			TURSO_DATABASE_URL: bindings.secret(),
			DEMO_MODE: mode === "demo" ? bindings.text("true") : undefined,
			ACCOUNT_NAME: bindings.text("Cloudflare"),
			PROJECTS: bindings.json([]),
			DURABLE_RELAYS: bindings.json([
				{
					worker: "flagfall",
					className: "SesseLive",
					upstream: "Sesse",
				},
			]),
			LOGIN_ATTEMPTS: bindings.rateLimit({
				namespace: "160925318",
				simple: {
					limit: 5,
					period: 60,
				},
			}),
			ASSETS: bindings.assets(),
		},
	},
}));
