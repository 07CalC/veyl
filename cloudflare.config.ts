import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
	// Declare the optional encryption secret only for local dev and tests, so
	// `.dev.vars` and Vitest bindings can supply it. Production builds omit it:
	// `cf deploy` refuses to create a new Worker while a required secret is
	// missing, which would break one-click deploys. Set ENCRYPTION_KEY as a
	// Worker secret after the first deploy; `cf deploy` preserves existing
	// secrets on later deploys. See README.md for setup steps.
	const isLocal = mode === "development" || mode === "test";

	return {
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
				...(isLocal ? { ENCRYPTION_KEY: bindings.secret() } : null),
			},
		},
	};
});
