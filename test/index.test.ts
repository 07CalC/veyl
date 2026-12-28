import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import worker from "../src/index.ts";
import { ensureSchema } from "../src/schema.ts";

interface User {
	id: string;
	email: string;
	name: string;
	createdAt: number;
}

interface Project {
	id: string;
	name: string;
	slug: string;
	description: string;
	createdBy: string | null;
	createdAt: number;
	updatedAt: number;
	memberCount: number;
	environmentCount: number;
	isMember: boolean;
}

interface Environment {
	id: string;
	projectId: string;
	name: string;
	slug: string;
	position: number;
	createdAt: number;
}

interface SecretMeta {
	id: string;
	key: string;
	createdAt: number;
	updatedAt: number;
}

interface Member {
	id: string;
	email: string;
	name: string;
	addedAt: number;
}

interface ApiKey {
	id: string;
	projectId: string;
	name: string;
	prefix: string;
	createdBy: string | null;
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number | null;
}

interface ApiResult<T> {
	status: number;
	data: T;
	headers: Headers;
}

async function api<T = unknown>(
	path: string,
	options: { method?: string; token?: string; body?: unknown; env?: Env } = {},
): Promise<ApiResult<T>> {
	const headers = new Headers();
	if (options.token) {
		headers.set("authorization", `Bearer ${options.token}`);
	}
	if (options.body !== undefined) {
		headers.set("content-type", "application/json");
	}
	const request = new Request<unknown, IncomingRequestCfProperties<unknown>>(
		`https://example.com${path}`,
		{
			method: options.method ?? "GET",
			headers,
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
		},
	);
	const response = options.env
		? await worker.fetch(request, options.env)
		: await exports.default.fetch(request);
	const text = await response.text();
	let data: unknown = text;
	try {
		data = JSON.parse(text);
	} catch {
		// Non-JSON responses (such as dotenv exports) are returned as text.
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test JSON boundary
	return { status: response.status, data: data as T, headers: response.headers };
}

async function resetDatabase(): Promise<void> {
	await ensureSchema(env.DB);
	await env.DB.batch([env.DB.prepare("DELETE FROM projects"), env.DB.prepare("DELETE FROM users")]);
}

async function setupFirstUser(): Promise<{ token: string; user: User }> {
	const result = await api<{ token: string; user: User }>("/api/setup", {
		method: "POST",
		body: { email: "admin@example.com", name: "Admin", password: "password123" },
	});
	expect(result.status).toBe(201);
	return result.data;
}

async function createProject(token: string, name = "Acme API"): Promise<Project> {
	const result = await api<{ project: Project }>("/api/projects", {
		method: "POST",
		token,
		body: { name, description: "Example project" },
	});
	expect(result.status).toBe(201);
	return result.data.project;
}

async function createEnvironment(token: string, projectId: string, name = "Production") {
	const result = await api<{ environment: Environment }>(
		`/api/projects/${projectId}/environments`,
		{ method: "POST", token, body: { name } },
	);
	expect(result.status).toBe(201);
	return result.data.environment;
}

beforeEach(async () => {
	await resetDatabase();
});

describe("service basics", () => {
	it("responds to health checks", async () => {
		const result = await api<{ ok: boolean }>("/api/health");
		expect(result.status).toBe(200);
		expect(result.data.ok).toBe(true);
	});

	it("returns JSON 404 for unknown routes", async () => {
		const result = await api<{ error: string }>("/api/nope");
		expect(result.status).toBe(404);
		expect(result.data.error).toBe("Not found");
	});
});

describe("bootstrap and auth", () => {
	it("reports when setup is needed", async () => {
		const before = await api<{ needsSetup: boolean }>("/api/setup");
		expect(before.data.needsSetup).toBe(true);
		await setupFirstUser();
		const after = await api<{ needsSetup: boolean }>("/api/setup");
		expect(after.data.needsSetup).toBe(false);
	});

	it("only allows the first user to be created through setup", async () => {
		const first = await setupFirstUser();
		expect(first.user.email).toBe("admin@example.com");

		const second = await api<{ error: string }>("/api/setup", {
			method: "POST",
			body: { email: "other@example.com", name: "Other", password: "password123" },
		});
		expect(second.status).toBe(409);
		expect(second.data.error).toContain("already been completed");
	});

	it("allows an authenticated user to create additional users", async () => {
		const { token } = await setupFirstUser();
		expect((await api("/api/users", { method: "POST", body: {} })).status).toBe(401);

		const created = await api<{ user: User }>("/api/users", {
			method: "POST",
			token,
			body: { email: "dev@example.com", name: "Dev", password: "password456" },
		});
		expect(created.status).toBe(201);
		expect(created.data.user.email).toBe("dev@example.com");

		const duplicate = await api<{ error: string }>("/api/users", {
			method: "POST",
			token,
			body: { email: "dev@example.com", name: "Dev", password: "password456" },
		});
		expect(duplicate.status).toBe(409);

		const list = await api<{ users: Array<User> }>("/api/users", { token });
		expect(list.data.users.map((user) => user.email)).toEqual([
			"admin@example.com",
			"dev@example.com",
		]);

		const loggedIn = await api<{ token: string; user: User }>("/api/auth/login", {
			method: "POST",
			body: { email: "dev@example.com", password: "password456" },
		});
		expect(loggedIn.status).toBe(200);
		expect(loggedIn.data.user.name).toBe("Dev");

		const me = await api<{ user: User }>("/api/auth/me", { token: loggedIn.data.token });
		expect(me.status).toBe(200);
		expect(me.data.user.email).toBe("dev@example.com");
	});

	it("rejects bad credentials and revokes sessions on logout", async () => {
		const { token } = await setupFirstUser();
		const badLogin = await api<{ error: string }>("/api/auth/login", {
			method: "POST",
			body: { email: "admin@example.com", password: "wrong-password" },
		});
		expect(badLogin.status).toBe(401);

		const unknownEmail = await api<{ error: string }>("/api/auth/login", {
			method: "POST",
			body: { email: "nobody@example.com", password: "password123" },
		});
		expect(unknownEmail.status).toBe(401);

		expect((await api("/api/auth/logout", { method: "POST", token })).status).toBe(200);
		expect((await api("/api/auth/me", { token })).status).toBe(401);
		expect((await api("/api/projects")).status).toBe(401);
	});
});

describe("projects and members", () => {
	it("supports project CRUD with unique slugs", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		expect(project.slug).toBe("acme-api");
		expect(project.memberCount).toBe(1);
		expect(project.environmentCount).toBe(0);
		expect(project.isMember).toBe(true);

		const second = await createProject(token);
		expect(second.slug).toBe("acme-api-2");

		const list = await api<{ projects: Array<Project> }>("/api/projects", { token });
		expect(list.data.projects).toHaveLength(2);

		const patched = await api<{ project: Project }>(`/api/projects/${project.id}`, {
			method: "PATCH",
			token,
			body: { name: "Acme API v2", description: "Updated" },
		});
		expect(patched.status).toBe(200);
		expect(patched.data.project.name).toBe("Acme API v2");
		expect(patched.data.project.description).toBe("Updated");

		const detail = await api<{
			project: Project;
			environments: Array<Environment>;
			members: Array<Member>;
		}>(`/api/projects/${project.id}`, { token });
		expect(detail.status).toBe(200);
		expect(detail.data.environments).toEqual([]);
		expect(detail.data.members[0].email).toBe("admin@example.com");

		const removed = await api<{ ok: boolean }>(`/api/projects/${project.id}`, {
			method: "DELETE",
			token,
		});
		expect(removed.status).toBe(200);
		expect((await api(`/api/projects/${project.id}`, { token })).status).toBe(404);
	});

	it("cascades deletes from projects to members, environments, secrets, and API keys", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		const environment = await createEnvironment(token, project.id);
		await api(`/api/environments/${environment.id}/secrets/CASCADE_KEY`, {
			method: "PUT",
			token,
			body: { value: "value" },
		});
		const key = await api<{ apiKey: ApiKey; token: string }>(
			`/api/projects/${project.id}/api-keys`,
			{ method: "POST", token, body: { name: "CI" } },
		);
		expect(key.status).toBe(201);

		const removed = await api<{ ok: boolean }>(`/api/projects/${project.id}`, {
			method: "DELETE",
			token,
		});
		expect(removed.status).toBe(200);

		const counts = await env.DB.prepare(
			`SELECT
				(SELECT COUNT(*) FROM environments WHERE project_id = ?1) AS environments,
				(SELECT COUNT(*) FROM secrets WHERE environment_id = ?2) AS secrets,
				(SELECT COUNT(*) FROM project_members WHERE project_id = ?1) AS members,
				(SELECT COUNT(*) FROM api_keys WHERE project_id = ?1) AS api_keys`,
		)
			.bind(project.id, environment.id)
			.first<{ environments: number; secrets: number; members: number; api_keys: number }>();
		expect(counts).toEqual({ environments: 0, secrets: 0, members: 0, api_keys: 0 });
		expect((await api(`/api/environments/${environment.id}`, { token })).status).toBe(404);
		expect((await api("/api/auth/me", { token: key.data.token })).status).toBe(401);
	});

	it("adds and removes project members", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		await api("/api/users", {
			method: "POST",
			token,
			body: { email: "dev@example.com", name: "Dev", password: "password456" },
		});

		const added = await api<{ member: Member }>(`/api/projects/${project.id}/members`, {
			method: "POST",
			token,
			body: { email: "dev@example.com" },
		});
		expect(added.status).toBe(201);
		expect(added.data.member.email).toBe("dev@example.com");

		const duplicate = await api<{ error: string }>(`/api/projects/${project.id}/members`, {
			method: "POST",
			token,
			body: { email: "dev@example.com" },
		});
		expect(duplicate.status).toBe(409);

		const missing = await api<{ error: string }>(`/api/projects/${project.id}/members`, {
			method: "POST",
			token,
			body: { email: "missing@example.com" },
		});
		expect(missing.status).toBe(404);

		const detail = await api<{ members: Array<Member> }>(`/api/projects/${project.id}`, { token });
		expect(detail.data.members).toHaveLength(2);

		const removed = await api<{ ok: boolean }>(
			`/api/projects/${project.id}/members/${added.data.member.id}`,
			{ method: "DELETE", token },
		);
		expect(removed.status).toBe(200);
		expect(
			(await api<{ members: Array<Member> }>(`/api/projects/${project.id}`, { token })).data
				.members,
		).toHaveLength(1);
	});
});

describe("environments and secrets", () => {
	it("manages environments", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		const production = await createEnvironment(token, project.id, "Production");
		expect(production.slug).toBe("production");
		expect(production.position).toBe(0);

		const staging = await createEnvironment(token, project.id, "Staging");
		expect(staging.position).toBe(1);

		const duplicate = await api<{ error: string }>(`/api/projects/${project.id}/environments`, {
			method: "POST",
			token,
			body: { name: "production" },
		});
		expect(duplicate.status).toBe(409);

		const patched = await api<{ environment: Environment }>(`/api/environments/${staging.id}`, {
			method: "PATCH",
			token,
			body: { name: "Staging EU" },
		});
		expect(patched.data.environment.name).toBe("Staging EU");

		const detail = await api<{ project: Project; environments: Array<Environment> }>(
			`/api/projects/${project.id}`,
			{ token },
		);
		expect(detail.data.project.environmentCount).toBe(2);
		expect(detail.data.environments.map((environment) => environment.name)).toEqual([
			"Production",
			"Staging EU",
		]);

		expect((await api(`/api/environments/${staging.id}`, { method: "DELETE", token })).status).toBe(
			200,
		);
		expect((await api(`/api/environments/${staging.id}`, { token })).status).toBe(404);
	});

	it("stores secrets encrypted and supports reveal, list, export, and delete", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		const environment = await createEnvironment(token, project.id);
		const otherEnvironment = await createEnvironment(token, project.id, "Staging");

		const created = await api<{ secret: SecretMeta }>(
			`/api/environments/${environment.id}/secrets/DATABASE_URL`,
			{ method: "PUT", token, body: { value: "postgres://user:pass@example.com/db" } },
		);
		expect(created.status).toBe(201);
		expect(created.data.secret.key).toBe("DATABASE_URL");

		const updated = await api<{ secret: SecretMeta }>(
			`/api/environments/${environment.id}/secrets/DATABASE_URL`,
			{ method: "PUT", token, body: { value: "postgres://user:newpass@example.com/db" } },
		);
		expect(updated.status).toBe(200);
		expect(updated.data.secret.id).toBe(created.data.secret.id);
		expect(updated.data.secret.createdAt).toBe(created.data.secret.createdAt);

		await api(`/api/environments/${environment.id}/secrets/STRIPE_KEY`, {
			method: "PUT",
			token,
			body: { value: 'sk_"quoted"\nline' },
		});

		// Ciphertext at rest must not contain the plaintext.
		const stored = await env.DB.prepare(
			"SELECT value_ciphertext FROM secrets WHERE key = 'DATABASE_URL'",
		).first<{ value_ciphertext: string }>();
		expect(stored?.value_ciphertext).toMatch(/^v1\./);
		expect(stored?.value_ciphertext).not.toContain("newpass");

		const list = await api<{ secrets: Array<SecretMeta> }>(
			`/api/environments/${environment.id}/secrets`,
			{ token },
		);
		expect(list.status).toBe(200);
		expect(list.data.secrets.map((secret) => secret.key)).toEqual(["DATABASE_URL", "STRIPE_KEY"]);
		expect(JSON.stringify(list.data)).not.toContain("newpass");

		const revealed = await api<{ key: string; value: string }>(
			`/api/environments/${environment.id}/secrets/DATABASE_URL`,
			{ token },
		);
		expect(revealed.status).toBe(200);
		expect(revealed.data.value).toBe("postgres://user:newpass@example.com/db");
		expect(revealed.headers.get("cache-control")).toBe("no-store");

		const exportedJson = await api<Record<string, string>>(
			`/api/environments/${environment.id}/export?format=json`,
			{ token },
		);
		expect(exportedJson.data).toEqual({
			DATABASE_URL: "postgres://user:newpass@example.com/db",
			STRIPE_KEY: 'sk_"quoted"\nline',
		});

		const exportedEnv = await api<string>(
			`/api/environments/${environment.id}/export?format=dotenv`,
			{ token },
		);
		expect(exportedEnv.status).toBe(200);
		expect(exportedEnv.data).toBe(
			'DATABASE_URL="postgres://user:newpass@example.com/db"\nSTRIPE_KEY="sk_\\"quoted\\"\\nline"\n',
		);

		expect(
			(
				await api(`/api/environments/${environment.id}/export?format=yaml`, {
					token,
				})
			).status,
		).toBe(400);

		// Ciphertext is bound to the environment and key name.
		await env.DB.prepare(
			"INSERT INTO secrets (id, environment_id, key, value_ciphertext, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
		)
			.bind("moved", otherEnvironment.id, "DATABASE_URL", stored?.value_ciphertext, Date.now())
			.run();
		const decryptFailure = await api<{ error: string }>(
			`/api/environments/${otherEnvironment.id}/secrets/DATABASE_URL`,
			{ token },
		);
		expect(decryptFailure.status).toBe(500);

		expect(
			(
				await api(`/api/environments/${environment.id}/secrets/DATABASE_URL`, {
					method: "DELETE",
					token,
				})
			).status,
		).toBe(200);
		expect(
			(
				await api(`/api/environments/${environment.id}/secrets/DATABASE_URL`, {
					token,
				})
			).status,
		).toBe(404);
	});

	it("validates secret keys and values", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		const environment = await createEnvironment(token, project.id);

		expect(
			(
				await api(`/api/environments/${environment.id}/secrets/1BAD`, {
					method: "PUT",
					token,
					body: { value: "x" },
				})
			).status,
		).toBe(400);
		expect(
			(
				await api(`/api/environments/${environment.id}/secrets/GOOD_KEY`, {
					method: "PUT",
					token,
					body: { value: 123 },
				})
			).status,
		).toBe(400);
		expect((await api(`/api/environments/${environment.id}/secrets`, { token })).status).toBe(200);
		expect((await api(`/api/environments/missing/secrets`, { token })).status).toBe(404);
	});

	it("returns 503 with a clear message when ENCRYPTION_KEY is missing", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);
		const environment = await createEnvironment(token, project.id);

		const noKeyEnv: Env = { DB: env.DB };
		const write = await api<{ error: string }>(
			`/api/environments/${environment.id}/secrets/API_KEY`,
			{ method: "PUT", token, body: { value: "secret" }, env: noKeyEnv },
		);
		const exportEnv = await api<{ error: string }>(
			`/api/environments/${environment.id}/export?format=dotenv`,
			{ token, env: noKeyEnv },
		);
		// Listing metadata does not need the encryption key.
		const list = await api<{ secrets: Array<SecretMeta> }>(
			`/api/environments/${environment.id}/secrets`,
			{ token, env: noKeyEnv },
		);
		expect(write.status).toBe(503);
		expect(write.data.error).toContain("ENCRYPTION_KEY is not configured");
		expect(exportEnv.status).toBe(503);
		expect(exportEnv.data.error).toContain("ENCRYPTION_KEY is not configured");
		expect(list.status).toBe(200);
		expect(list.data.secrets).toEqual([]);

		const shortKey = await api<{ error: string }>(
			`/api/environments/${environment.id}/secrets/API_KEY`,
			{
				method: "PUT",
				token,
				body: { value: "secret" },
				env: { DB: env.DB, ENCRYPTION_KEY: "too-short" },
			},
		);
		expect(shortKey.status).toBe(503);
		expect(shortKey.data.error).toContain("at least 16 characters");
	});
});

describe("project-scoped API keys", () => {
	it("creates, lists, authenticates, scopes, and revokes API keys", async () => {
		const { token, user } = await setupFirstUser();
		const project = await createProject(token);
		const otherProject = await createProject(token, "Other Project");
		const environment = await createEnvironment(token, project.id);
		const otherEnvironment = await createEnvironment(token, otherProject.id);

		const created = await api<{ apiKey: ApiKey; token: string }>(
			`/api/projects/${project.id}/api-keys`,
			{ method: "POST", token, body: { name: "CI" } },
		);
		expect(created.status).toBe(201);
		const apiKeyToken = created.data.token;
		expect(apiKeyToken.startsWith("vsk_")).toBe(true);
		expect(created.data.apiKey.prefix).toBe(apiKeyToken.slice(0, 12));
		expect(created.data.apiKey.projectId).toBe(project.id);
		expect(created.data.apiKey.createdBy).toBe(user.id);
		expect(created.data.apiKey.lastUsedAt).toBeNull();

		const listed = await api<{ apiKeys: Array<ApiKey> }>(`/api/projects/${project.id}/api-keys`, {
			token,
		});
		expect(listed.status).toBe(200);
		expect(listed.data.apiKeys).toHaveLength(1);
		expect(listed.data.apiKeys[0].id).toBe(created.data.apiKey.id);
		expect(JSON.stringify(listed.data)).not.toContain(apiKeyToken);

		// Scoped project listing.
		const projects = await api<{ projects: Array<Project> }>("/api/projects", {
			token: apiKeyToken,
		});
		expect(projects.status).toBe(200);
		expect(projects.data.projects.map((project) => project.id)).toEqual([project.id]);

		// Scoped key can read/write secrets and environments in its project.
		const envs = await api<{ environment: Environment }>(`/api/environments/${environment.id}`, {
			token: apiKeyToken,
		});
		expect(envs.status).toBe(200);
		const put = await api(`/api/environments/${environment.id}/secrets/API_TOKEN`, {
			method: "PUT",
			token: apiKeyToken,
			body: { value: "secret-value" },
		});
		expect(put.status).toBe(201);
		const reveal = await api<{ value: string }>(
			`/api/environments/${environment.id}/secrets/API_TOKEN`,
			{ token: apiKeyToken },
		);
		expect(reveal.data.value).toBe("secret-value");

		// Other projects are blocked.
		expect((await api(`/api/projects/${otherProject.id}`, { token: apiKeyToken })).status).toBe(
			403,
		);
		expect(
			(await api(`/api/environments/${otherEnvironment.id}`, { token: apiKeyToken })).status,
		).toBe(403);
		expect(
			(
				await api(`/api/environments/${otherEnvironment.id}/secrets`, {
					token: apiKeyToken,
				})
			).status,
		).toBe(403);

		// Session-only endpoints reject API keys.
		expect((await api("/api/users", { token: apiKeyToken })).status).toBe(403);
		expect(
			(
				await api("/api/projects", {
					method: "POST",
					token: apiKeyToken,
					body: { name: "Nope" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await api(`/api/projects/${project.id}/members`, {
					method: "POST",
					token: apiKeyToken,
					body: { email: "admin@example.com" },
				})
			).status,
		).toBe(403);
		expect((await api(`/api/projects/${project.id}/api-keys`, { token: apiKeyToken })).status).toBe(
			403,
		);

		// lastUsedAt is recorded on use.
		const afterUse = await api<{ apiKeys: Array<ApiKey> }>(`/api/projects/${project.id}/api-keys`, {
			token,
		});
		expect(afterUse.data.apiKeys[0].lastUsedAt).not.toBeNull();

		// Revoked keys stop working.
		const removed = await api<{ ok: boolean }>(
			`/api/projects/${project.id}/api-keys/${created.data.apiKey.id}`,
			{ method: "DELETE", token },
		);
		expect(removed.status).toBe(200);
		expect((await api("/api/auth/me", { token: apiKeyToken })).status).toBe(401);
	});

	it("rejects expired API keys and validates expiry input", async () => {
		const { token } = await setupFirstUser();
		const project = await createProject(token);

		const past = await api<{ error: string }>(`/api/projects/${project.id}/api-keys`, {
			method: "POST",
			token,
			body: { name: "Expired", expiresAt: "2000-01-01T00:00:00.000Z" },
		});
		expect(past.status).toBe(400);

		const created = await api<{ apiKey: ApiKey; token: string }>(
			`/api/projects/${project.id}/api-keys`,
			{
				method: "POST",
				token,
				body: { name: "Short lived", expiresAt: new Date(Date.now() + 60_000).toISOString() },
			},
		);
		expect(created.status).toBe(201);
		expect(created.data.apiKey.expiresAt).toBeGreaterThan(Date.now());

		await env.DB.prepare("UPDATE api_keys SET expires_at = ?1 WHERE id = ?2")
			.bind(Date.now() - 1, created.data.apiKey.id)
			.run();
		expect((await api("/api/auth/me", { token: created.data.token })).status).toBe(401);
	});
});
