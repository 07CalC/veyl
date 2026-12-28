import { HttpError, json } from "./http.ts";
import { Router } from "./router.ts";
import { registerApiKeyRoutes } from "./routes/apiKeys.ts";
import { registerAuthRoutes, registerUserRoutes } from "./routes/auth.ts";
import { registerEnvironmentRoutes } from "./routes/environments.ts";
import { registerProjectRoutes } from "./routes/projects.ts";
import { registerSecretRoutes } from "./routes/secrets.ts";
import { ensureSchema } from "./schema.ts";

const router = new Router();

router.publicGet("/", () =>
	json({
		name: "veyl",
		description: "Self-hosted secrets manager API on Cloudflare Workers",
		health: "/api/health",
	}),
);
router.publicGet("/api/health", () => json({ ok: true, service: "veyl" }));

registerAuthRoutes(router);
registerUserRoutes(router);
registerProjectRoutes(router);
registerEnvironmentRoutes(router);
registerSecretRoutes(router);
registerApiKeyRoutes(router);

export default {
	async fetch(request, env): Promise<Response> {
		try {
			await ensureSchema(env.DB);
			const response = await router.handle(request, env);
			if (response) {
				return response;
			}
			return json({ error: "Not found" }, { status: 404 });
		} catch (error) {
			if (error instanceof HttpError) {
				return json({ error: error.message }, { status: error.status });
			}
			console.error("Unhandled request error", error);
			return json({ error: "Internal server error" }, { status: 500 });
		}
	},
} satisfies ExportedHandler<Env>;
