import { randomToken, sha256Hex } from "./crypto.ts";
import { HttpError } from "./http.ts";
import type { User } from "./types.ts";

export const SESSION_PREFIX = "vss_";
export const API_KEY_PREFIX = "vsk_";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const API_KEY_DISPLAY_PREFIX_LENGTH = 12;

export interface Principal {
	user: User;
	source: "session" | "api_key";
	/** Set when the principal is a project-scoped API key. */
	apiKeyProjectId: string | null;
}

export interface UserRow {
	id: string;
	email: string;
	name: string;
	created_at: number;
}

export function mapUser(row: UserRow): User {
	return { id: row.id, email: row.email, name: row.name, createdAt: row.created_at };
}

export function getBearerToken(request: Request): string | null {
	const header = request.headers.get("authorization");
	if (!header) {
		return null;
	}
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	const token = match?.[1]?.trim();
	return token ? token : null;
}

export async function createSession(
	env: Env,
	userId: string,
): Promise<{ token: string; expiresAt: number }> {
	const token = `${SESSION_PREFIX}${randomToken(32)}`;
	const tokenHash = await sha256Hex(token);
	const now = Date.now();
	const expiresAt = now + SESSION_TTL_MS;
	await env.DB.prepare(
		"INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)",
	)
		.bind(tokenHash, userId, expiresAt, now)
		.run();
	return { token, expiresAt };
}

export async function destroySession(env: Env, token: string): Promise<void> {
	const tokenHash = await sha256Hex(token);
	await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(tokenHash).run();
}

export function hashApiKey(token: string): Promise<string> {
	return sha256Hex(token);
}

export function generateApiKeyToken(): { token: string; prefix: string } {
	const token = `${API_KEY_PREFIX}${randomToken(32)}`;
	return { token, prefix: token.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH) };
}

export async function authenticate(request: Request, env: Env): Promise<Principal | null> {
	const token = getBearerToken(request);
	if (!token) {
		return null;
	}
	const tokenHash = await sha256Hex(token);
	const now = Date.now();

	if (token.startsWith(API_KEY_PREFIX)) {
		const row = await env.DB.prepare(
			`SELECT k.id AS key_id, k.project_id AS key_project_id,
				u.id, u.email, u.name, u.created_at
			FROM api_keys k
			JOIN users u ON u.id = k.created_by
			WHERE k.key_hash = ?1 AND (k.expires_at IS NULL OR k.expires_at > ?2)`,
		)
			.bind(tokenHash, now)
			.first<UserRow & { key_id: string; key_project_id: string }>();
		if (!row) {
			return null;
		}
		await env.DB.prepare("UPDATE api_keys SET last_used_at = ?1 WHERE id = ?2")
			.bind(now, row.key_id)
			.run();
		return { user: mapUser(row), source: "api_key", apiKeyProjectId: row.key_project_id };
	}

	const row = await env.DB.prepare(
		`SELECT u.id, u.email, u.name, u.created_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
	)
		.bind(tokenHash, now)
		.first<UserRow>();
	if (!row) {
		return null;
	}
	return { user: mapUser(row), source: "session", apiKeyProjectId: null };
}

export function requireSession(principal: Principal): void {
	if (principal.source !== "session") {
		throw new HttpError(403, "This endpoint requires a user session, not a project API key");
	}
}

export function assertProjectScope(principal: Principal, projectId: string): void {
	if (principal.apiKeyProjectId && principal.apiKeyProjectId !== projectId) {
		throw new HttpError(403, "This API key is scoped to a different project");
	}
}
