import { assertProjectScope } from "../auth.ts";
import { decryptSecret, encryptSecret, requireEncryptionKey } from "../crypto.ts";
import { HttpError, json, readJson } from "../http.ts";
import type { Router } from "../router.ts";
import type { SecretMeta } from "../types.ts";
import { parseSecretKey } from "../validation.ts";
import { loadEnvironment } from "./environments.ts";

interface SecretRow {
	id: string;
	key: string;
	value_ciphertext: string;
	created_at: number;
	updated_at: number;
}

const NO_STORE = { "cache-control": "no-store" };

function mapSecretMeta(row: {
	id: string;
	key: string;
	created_at: number;
	updated_at: number;
}): SecretMeta {
	return { id: row.id, key: row.key, createdAt: row.created_at, updatedAt: row.updated_at };
}

async function decryptRow(
	masterSecret: string,
	environmentId: string,
	row: Pick<SecretRow, "key" | "value_ciphertext">,
): Promise<string> {
	try {
		return await decryptSecret(masterSecret, environmentId, row.key, row.value_ciphertext);
	} catch (error) {
		console.error("Failed to decrypt secret", error);
		throw new HttpError(500, "Unable to decrypt secret. The ENCRYPTION_KEY may have changed.");
	}
}

function formatDotenvValue(value: string): string {
	return `"${value
		.replaceAll("\\", String.raw`\\`)
		.replaceAll('"', String.raw`\"`)
		.replaceAll("\n", String.raw`\n`)
		.replaceAll("\r", String.raw`\r`)}"`;
}

export function registerSecretRoutes(router: Router): void {
	router.get("/api/environments/:environmentId/secrets", async ({ env, params, principal }) => {
		const environment = await loadEnvironment(env, params.environmentId);
		assertProjectScope(principal, environment.projectId);
		const result = await env.DB.prepare(
			`SELECT id, key, created_at, updated_at FROM secrets
			WHERE environment_id = ?1 ORDER BY key ASC`,
		)
			.bind(environment.id)
			.all<Pick<SecretRow, "id" | "key" | "created_at" | "updated_at">>();
		return json({ secrets: result.results.map(mapSecretMeta) }, { headers: NO_STORE });
	});

	router.put(
		"/api/environments/:environmentId/secrets/:key",
		async ({ request, env, params, principal }) => {
			const environment = await loadEnvironment(env, params.environmentId);
			assertProjectScope(principal, environment.projectId);
			const key = parseSecretKey(params.key);
			const body = await readJson(request);
			if (typeof body.value !== "string") {
				throw new HttpError(400, "value must be a string");
			}
			if (body.value.length > 65_536) {
				throw new HttpError(400, "value must be at most 65536 characters");
			}
			const masterSecret = requireEncryptionKey(env.ENCRYPTION_KEY);

			const existing = await env.DB.prepare(
				"SELECT id, created_at FROM secrets WHERE environment_id = ?1 AND key = ?2",
			)
				.bind(environment.id, key)
				.first<{ id: string; created_at: number }>();
			const now = Date.now();
			const ciphertext = await encryptSecret(masterSecret, environment.id, key, body.value);

			if (existing) {
				await env.DB.prepare(
					"UPDATE secrets SET value_ciphertext = ?1, updated_at = ?2 WHERE id = ?3",
				)
					.bind(ciphertext, now, existing.id)
					.run();
				const secret: SecretMeta = {
					id: existing.id,
					key,
					createdAt: existing.created_at,
					updatedAt: now,
				};
				return json({ secret }, { headers: NO_STORE });
			}

			const id = crypto.randomUUID();
			await env.DB.prepare(
				`INSERT INTO secrets (id, environment_id, key, value_ciphertext, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
			)
				.bind(id, environment.id, key, ciphertext, now)
				.run();
			const secret: SecretMeta = { id, key, createdAt: now, updatedAt: now };
			return json({ secret }, { status: 201, headers: NO_STORE });
		},
	);

	router.get(
		"/api/environments/:environmentId/secrets/:key",
		async ({ env, params, principal }) => {
			const environment = await loadEnvironment(env, params.environmentId);
			assertProjectScope(principal, environment.projectId);
			const key = parseSecretKey(params.key);
			const masterSecret = requireEncryptionKey(env.ENCRYPTION_KEY);
			const row = await env.DB.prepare(
				`SELECT id, key, value_ciphertext, created_at, updated_at FROM secrets
				WHERE environment_id = ?1 AND key = ?2`,
			)
				.bind(environment.id, key)
				.first<SecretRow>();
			if (!row) {
				throw new HttpError(404, "Secret not found");
			}
			const value = await decryptRow(masterSecret, environment.id, row);
			return json({ key: row.key, value }, { headers: NO_STORE });
		},
	);

	router.delete(
		"/api/environments/:environmentId/secrets/:key",
		async ({ env, params, principal }) => {
			const environment = await loadEnvironment(env, params.environmentId);
			assertProjectScope(principal, environment.projectId);
			const key = parseSecretKey(params.key);
			const result = await env.DB.prepare(
				"DELETE FROM secrets WHERE environment_id = ?1 AND key = ?2",
			)
				.bind(environment.id, key)
				.run();
			if (result.meta.changes === 0) {
				throw new HttpError(404, "Secret not found");
			}
			return json({ ok: true });
		},
	);

	router.get(
		"/api/environments/:environmentId/export",
		async ({ request, env, params, principal }) => {
			const environment = await loadEnvironment(env, params.environmentId);
			assertProjectScope(principal, environment.projectId);
			const format = new URL(request.url).searchParams.get("format") ?? "json";
			if (format !== "json" && format !== "dotenv") {
				throw new HttpError(400, "format must be json or dotenv");
			}
			const masterSecret = requireEncryptionKey(env.ENCRYPTION_KEY);
			const result = await env.DB.prepare(
				`SELECT id, key, value_ciphertext, created_at, updated_at FROM secrets
			WHERE environment_id = ?1 ORDER BY key ASC`,
			)
				.bind(environment.id)
				.all<SecretRow>();

			const entries = await Promise.all(
				result.results.map(async (row) => {
					const value = await decryptRow(masterSecret, environment.id, row);
					return [row.key, value] as const;
				}),
			);

			if (format === "dotenv") {
				const lines = entries.map(([key, value]) => `${key}=${formatDotenvValue(value)}`);
				const body = lines.length > 0 ? `${lines.join("\n")}\n` : "";
				return new Response(body, {
					headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE },
				});
			}

			return json(Object.fromEntries(entries), { headers: NO_STORE });
		},
	);
}
