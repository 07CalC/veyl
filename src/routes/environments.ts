import { assertProjectScope } from "../auth.ts";
import { HttpError, isUniqueConstraintError, json, readJson, slugify } from "../http.ts";
import type { Router } from "../router.ts";
import type { Environment } from "../types.ts";
import { parseEnvironmentName } from "../validation.ts";
import { mapEnvironment, requireProjectExists } from "./projects.ts";

interface EnvironmentRow {
	id: string;
	project_id: string;
	name: string;
	slug: string;
	position: number;
	created_at: number;
}

export async function loadEnvironment(env: Env, environmentId: string): Promise<Environment> {
	const row = await env.DB.prepare(
		"SELECT id, project_id, name, slug, position, created_at FROM environments WHERE id = ?1",
	)
		.bind(environmentId)
		.first<EnvironmentRow>();
	if (!row) {
		throw new HttpError(404, "Environment not found");
	}
	return mapEnvironment(row);
}

async function uniqueEnvironmentSlug(env: Env, projectId: string, name: string): Promise<string> {
	const base = slugify(name);
	for (let i = 0; i < 100; i++) {
		const candidate = i === 0 ? base : `${base}-${i + 1}`;
		const existing = await env.DB.prepare(
			"SELECT 1 AS found FROM environments WHERE project_id = ?1 AND slug = ?2",
		)
			.bind(projectId, candidate)
			.first();
		if (!existing) {
			return candidate;
		}
	}
	return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

async function assertEnvironmentNameAvailable(
	env: Env,
	projectId: string,
	name: string,
	excludeId?: string,
): Promise<void> {
	const row = await env.DB.prepare(
		`SELECT 1 AS found FROM environments
		WHERE project_id = ?1 AND lower(name) = lower(?2) AND (?3 IS NULL OR id != ?3)`,
	)
		.bind(projectId, name, excludeId ?? null)
		.first();
	if (row) {
		throw new HttpError(409, "An environment with this name already exists in this project");
	}
}

export function registerEnvironmentRoutes(router: Router): void {
	router.post(
		"/api/projects/:projectId/environments",
		async ({ request, env, params, principal }) => {
			const { projectId } = params;
			assertProjectScope(principal, projectId);
			await requireProjectExists(env, projectId);
			const body = await readJson(request);
			const name = parseEnvironmentName(body.name);
			await assertEnvironmentNameAvailable(env, projectId, name);

			const id = crypto.randomUUID();
			const slug = await uniqueEnvironmentSlug(env, projectId, name);
			const now = Date.now();
			const next = await env.DB.prepare(
				"SELECT COALESCE(MAX(position), -1) + 1 AS next FROM environments WHERE project_id = ?1",
			)
				.bind(projectId)
				.first<{ next: number }>();
			const position = next?.next ?? 0;
			try {
				await env.DB.prepare(
					`INSERT INTO environments (id, project_id, name, slug, position, created_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
				)
					.bind(id, projectId, name, slug, position, now)
					.run();
			} catch (error) {
				if (isUniqueConstraintError(error)) {
					throw new HttpError(409, "An environment with this name already exists in this project");
				}
				throw error;
			}
			const environment: Environment = { id, projectId, name, slug, position, createdAt: now };
			return json({ environment }, { status: 201 });
		},
	);

	router.get("/api/environments/:environmentId", async ({ env, params, principal }) => {
		const environment = await loadEnvironment(env, params.environmentId);
		assertProjectScope(principal, environment.projectId);
		return json({ environment });
	});

	router.patch("/api/environments/:environmentId", async ({ request, env, params, principal }) => {
		const environment = await loadEnvironment(env, params.environmentId);
		assertProjectScope(principal, environment.projectId);
		const body = await readJson(request);
		const name = body.name === undefined ? environment.name : parseEnvironmentName(body.name);
		if (name !== environment.name) {
			await assertEnvironmentNameAvailable(env, environment.projectId, name, environment.id);
		}
		try {
			await env.DB.prepare("UPDATE environments SET name = ?1 WHERE id = ?2")
				.bind(name, environment.id)
				.run();
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new HttpError(409, "An environment with this name already exists in this project");
			}
			throw error;
		}
		return json({ environment: { ...environment, name } });
	});

	router.delete("/api/environments/:environmentId", async ({ env, params, principal }) => {
		const environment = await loadEnvironment(env, params.environmentId);
		assertProjectScope(principal, environment.projectId);
		await env.DB.prepare("DELETE FROM environments WHERE id = ?1").bind(environment.id).run();
		return json({ ok: true });
	});
}
