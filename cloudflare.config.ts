import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "veyl",
		compatibilityDate: "2026-12-17",
		entrypoint,
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			DB: bindings.d1(),
			// ENCRYPTION_KEY is intentionally not declared as a required secret
			// binding: `cf deploy` refuses to create a new Worker when a required
			// secret is missing, which would break one-click deploys. Set it as a
			// Worker secret after the first deploy; `cf deploy` preserves existing
			// secrets on later deploys. See README.md for setup steps.
		},
	},
});
