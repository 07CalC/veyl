import { generateApiKeyToken, hashApiKey, requireSession } from "../auth.ts";
import { HttpError, json, readJson, requireString } from "../http.ts";
import type { Router } from "../router.ts";
import type { ApiKey } from "../types.ts";
import { requireProjectExists } from "./projects.ts";

interface ApiKeyRow {
	id: string;
	project_id: string;
	name: string;
	key_prefix: string;
	created_by: string | null;
	created_at: number;
	last_used_at: number | null;
	expires_at: number | null;
}

function mapApiKey(row: ApiKeyRow): ApiKey {
	return {
		id: row.id,
		projectId: row.project_id,
		name: row.name,
		prefix: row.key_prefix,
		createdBy: row.created_by,
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at,
		expiresAt: row.expires_at,
	};
}

function parseExpiresAt(value: unknown, now: number): number | null {
	if (value === undefined || value === null) {
		return null;
	}
	let parsed: number;
	if (typeof value === "number") {
		parsed = value;
	} else if (typeof value === "string") {
		parsed = Date.parse(value);
	} else {
		throw new HttpError(
			400,
			"expiresAt must be an ISO 8601 date string or a Unix timestamp in milliseconds",
		);
	}
	if (!Number.isFinite(parsed)) {
		throw new HttpError(
			400,
			"expiresAt must be an ISO 8601 date string or a Unix timestamp in milliseconds",
		);
	}
	if (parsed <= now) {
		throw new HttpError(400, "expiresAt must be in the future");
	}
	return parsed;
}

const API_KEY_COLUMNS = `id, project_id, name, key_prefix, created_by, created_at, last_used_at, expires_at`;

export function registerApiKeyRoutes(router: Router): void {
	router.get("/api/projects/:projectId/api-keys", async ({ env, params, principal }) => {
		requireSession(principal);
		await requireProjectExists(env, params.projectId);
		const result = await env.DB.prepare(
			`SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE project_id = ?1 ORDER BY created_at DESC`,
		)
			.bind(params.projectId)
			.all<ApiKeyRow>();
		return json({ apiKeys: result.results.map(mapApiKey) });
	});

	router.post("/api/projects/:projectId/api-keys", async ({ request, env, params, principal }) => {
		requireSession(principal);
		await requireProjectExists(env, params.projectId);
		const body = await readJson(request);
		const name = requireString(body.name, "name", { max: 80 }).trim();
		if (!name) {
			throw new HttpError(400, "name is required");
		}
		const now = Date.now();
		const expiresAt = parseExpiresAt(body.expiresAt, now);

		const id = crypto.randomUUID();
		const { token, prefix } = generateApiKeyToken();
		const keyHash = await hashApiKey(token);
		await env.DB.prepare(
			`INSERT INTO api_keys (id, project_id, created_by, name, key_prefix, key_hash, created_at, expires_at)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
		)
			.bind(id, params.projectId, principal.user.id, name, prefix, keyHash, now, expiresAt)
			.run();
		const apiKey: ApiKey = {
			id,
			projectId: params.projectId,
			name,
			prefix,
			createdBy: principal.user.id,
			createdAt: now,
			lastUsedAt: null,
			expiresAt,
		};
		// The plaintext token is only ever returned here.
		return json({ apiKey, token }, { status: 201 });
	});

	router.delete("/api/projects/:projectId/api-keys/:keyId", async ({ env, params, principal }) => {
		requireSession(principal);
		await requireProjectExists(env, params.projectId);
		const result = await env.DB.prepare("DELETE FROM api_keys WHERE id = ?1 AND project_id = ?2")
			.bind(params.keyId, params.projectId)
			.run();
		if (result.meta.changes === 0) {
			throw new HttpError(404, "API key not found");
		}
		return json({ ok: true });
	});
}
