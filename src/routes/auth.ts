import { API_KEY_PREFIX, createSession, destroySession, getBearerToken, mapUser } from "../auth.ts";
import type { UserRow } from "../auth.ts";
import { hashPassword, verifyPassword } from "../crypto.ts";
import { HttpError, isUniqueConstraintError, json, readJson } from "../http.ts";
import type { Router } from "../router.ts";
import { parseEmail, parsePassword, parsePersonName } from "../validation.ts";

interface UserWithPasswordRow extends UserRow {
	password_hash: string;
}

export function registerAuthRoutes(router: Router): void {
	router.publicGet("/api/setup", async ({ env }) => {
		const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM users").first<{
			count: number;
		}>();
		return json({ needsSetup: (row?.count ?? 0) === 0 });
	});

	// First-run bootstrap: succeeds only while there are no users. The
	// conditional INSERT makes concurrent first requests race safely.
	router.publicPost("/api/setup", async ({ request, env }) => {
		const body = await readJson(request);
		const email = parseEmail(body.email);
		const name = parsePersonName(body.name);
		const password = parsePassword(body.password);
		const passwordHash = await hashPassword(password);
		const id = crypto.randomUUID();
		const now = Date.now();

		const result = await env.DB.prepare(
			`INSERT INTO users (id, email, name, password_hash, created_at)
			SELECT ?1, ?2, ?3, ?4, ?5
			WHERE NOT EXISTS (SELECT 1 FROM users)`,
		)
			.bind(id, email, name, passwordHash, now)
			.run();
		if (result.meta.changes === 0) {
			throw new HttpError(
				409,
				"Setup has already been completed. Sign in or ask an existing user to create your account.",
			);
		}

		const session = await createSession(env, id);
		return json(
			{
				user: { id, email, name, createdAt: now },
				token: session.token,
				expiresAt: session.expiresAt,
			},
			{ status: 201 },
		);
	});

	router.publicPost("/api/auth/login", async ({ request, env }) => {
		const body = await readJson(request);
		const email = parseEmail(body.email);
		const password = parsePassword(body.password);
		const row = await env.DB.prepare(
			"SELECT id, email, name, created_at, password_hash FROM users WHERE email = ?1",
		)
			.bind(email)
			.first<UserWithPasswordRow>();
		if (!row) {
			// Keep timing similar for unknown emails.
			await hashPassword(password);
			throw new HttpError(401, "Invalid email or password");
		}
		const valid = await verifyPassword(password, row.password_hash);
		if (!valid) {
			throw new HttpError(401, "Invalid email or password");
		}
		const session = await createSession(env, row.id);
		return json({
			user: mapUser(row),
			token: session.token,
			expiresAt: session.expiresAt,
		});
	});

	router.post("/api/auth/logout", async ({ request, env }) => {
		const token = getBearerToken(request);
		if (token && !token.startsWith(API_KEY_PREFIX)) {
			await destroySession(env, token);
		}
		return json({ ok: true });
	});

	router.get("/api/auth/me", ({ principal }) => json({ user: principal.user }));
}

export function registerUserRoutes(router: Router): void {
	router.get("/api/users", async ({ env, principal }) => {
		if (principal.source !== "session") {
			throw new HttpError(403, "This endpoint requires a user session, not a project API key");
		}
		const result = await env.DB.prepare(
			"SELECT id, email, name, created_at FROM users ORDER BY created_at ASC",
		).all<UserRow>();
		return json({ users: result.results.map(mapUser) });
	});

	// Additional users can only be created by an already authenticated user.
	router.post("/api/users", async ({ request, env, principal }) => {
		if (principal.source !== "session") {
			throw new HttpError(403, "This endpoint requires a user session, not a project API key");
		}
		const body = await readJson(request);
		const email = parseEmail(body.email);
		const name = parsePersonName(body.name);
		const password = parsePassword(body.password);
		const passwordHash = await hashPassword(password);
		const id = crypto.randomUUID();
		const now = Date.now();
		try {
			await env.DB.prepare(
				"INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
			)
				.bind(id, email, name, passwordHash, now)
				.run();
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new HttpError(409, "A user with this email already exists");
			}
			throw error;
		}
		return json({ user: { id, email, name, createdAt: now } }, { status: 201 });
	});
}
