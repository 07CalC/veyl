import { assertProjectScope, requireSession } from "../auth.ts";
import { HttpError, json, readJson, slugify } from "../http.ts";
import type { Router } from "../router.ts";
import type { Environment, Member, Project } from "../types.ts";
import { parseEmail, parseProjectDescription, parseProjectName } from "../validation.ts";

interface ProjectRow {
	id: string;
	name: string;
	slug: string;
	description: string;
	created_by: string | null;
	created_at: number;
	updated_at: number;
	member_count: number;
	environment_count: number;
	is_member: number;
}

interface EnvironmentRow {
	id: string;
	project_id: string;
	name: string;
	slug: string;
	position: number;
	created_at: number;
}

interface MemberRow {
	id: string;
	email: string;
	name: string;
	added_at: number;
}

export function mapEnvironment(row: EnvironmentRow): Environment {
	return {
		id: row.id,
		projectId: row.project_id,
		name: row.name,
		slug: row.slug,
		position: row.position,
		createdAt: row.created_at,
	};
}

function mapProject(row: ProjectRow): Project {
	return {
		id: row.id,
		name: row.name,
		slug: row.slug,
		description: row.description,
		createdBy: row.created_by,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		memberCount: row.member_count,
		environmentCount: row.environment_count,
		isMember: Boolean(row.is_member),
	};
}

const PROJECT_SELECT = `SELECT p.id, p.name, p.slug, p.description, p.created_by, p.created_at, p.updated_at,
	(SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
	(SELECT COUNT(*) FROM environments e WHERE e.project_id = p.id) AS environment_count,
	EXISTS(SELECT 1 FROM project_members pm2 WHERE pm2.project_id = p.id AND pm2.user_id = ?2) AS is_member
	FROM projects p`;

export async function loadProject(env: Env, projectId: string, userId: string): Promise<Project> {
	const row = await env.DB.prepare(`${PROJECT_SELECT} WHERE p.id = ?1`)
		.bind(projectId, userId)
		.first<ProjectRow>();
	if (!row) {
		throw new HttpError(404, "Project not found");
	}
	return mapProject(row);
}

async function findProjectRow(
	env: Env,
	projectId: string,
	userId: string,
): Promise<ProjectRow | null> {
	return env.DB.prepare(`${PROJECT_SELECT} WHERE p.id = ?1`)
		.bind(projectId, userId)
		.first<ProjectRow>();
}

export async function requireProjectExists(env: Env, projectId: string): Promise<void> {
	const row = await env.DB.prepare("SELECT 1 AS found FROM projects WHERE id = ?1")
		.bind(projectId)
		.first();
	if (!row) {
		throw new HttpError(404, "Project not found");
	}
}

async function uniqueProjectSlug(env: Env, name: string): Promise<string> {
	const base = slugify(name);
	for (let i = 0; i < 100; i++) {
		const candidate = i === 0 ? base : `${base}-${i + 1}`;
		const existing = await env.DB.prepare("SELECT 1 AS found FROM projects WHERE slug = ?1")
			.bind(candidate)
			.first();
		if (!existing) {
			return candidate;
		}
	}
	return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

export function registerProjectRoutes(router: Router): void {
	router.get("/api/projects", async ({ env, principal }) => {
		const result = await env.DB.prepare(
			`${PROJECT_SELECT}
			WHERE (?3 IS NULL OR p.id = ?3)
			ORDER BY p.created_at DESC`,
		)
			.bind(null, principal.user.id, principal.apiKeyProjectId)
			.all<ProjectRow>();
		return json({ projects: result.results.map(mapProject) });
	});

	router.post("/api/projects", async ({ request, env, principal }) => {
		requireSession(principal);
		const body = await readJson(request);
		const name = parseProjectName(body.name);
		const description =
			body.description === undefined ? "" : parseProjectDescription(body.description);
		const id = crypto.randomUUID();
		const slug = await uniqueProjectSlug(env, name);
		const now = Date.now();
		await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO projects (id, name, slug, description, created_by, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
			).bind(id, name, slug, description, principal.user.id, now),
			env.DB.prepare(
				"INSERT INTO project_members (project_id, user_id, created_at) VALUES (?1, ?2, ?3)",
			).bind(id, principal.user.id, now),
		]);
		const project = await loadProject(env, id, principal.user.id);
		return json({ project }, { status: 201 });
	});

	router.get("/api/projects/:projectId", async ({ env, params, principal }) => {
		const { projectId } = params;
		assertProjectScope(principal, projectId);
		const row = await findProjectRow(env, projectId, principal.user.id);
		if (!row) {
			throw new HttpError(404, "Project not found");
		}

		const [environments, members] = await Promise.all([
			env.DB.prepare(
				`SELECT id, project_id, name, slug, position, created_at
				FROM environments WHERE project_id = ?1 ORDER BY position ASC, created_at ASC`,
			)
				.bind(projectId)
				.all<EnvironmentRow>(),
			env.DB.prepare(
				`SELECT u.id, u.email, u.name, pm.created_at AS added_at
				FROM project_members pm
				JOIN users u ON u.id = pm.user_id
				WHERE pm.project_id = ?1
				ORDER BY pm.created_at ASC`,
			)
				.bind(projectId)
				.all<MemberRow>(),
		]);

		return json({
			project: mapProject(row),
			environments: environments.results.map(mapEnvironment),
			members: members.results.map((member): Member => ({
				id: member.id,
				email: member.email,
				name: member.name,
				addedAt: member.added_at,
			})),
		});
	});

	router.patch("/api/projects/:projectId", async ({ request, env, params, principal }) => {
		requireSession(principal);
		const { projectId } = params;
		const existing = await findProjectRow(env, projectId, principal.user.id);
		if (!existing) {
			throw new HttpError(404, "Project not found");
		}

		const body = await readJson(request);
		const name = body.name === undefined ? existing.name : parseProjectName(body.name);
		const description =
			body.description === undefined
				? existing.description
				: parseProjectDescription(body.description);
		const now = Date.now();
		await env.DB.prepare(
			"UPDATE projects SET name = ?1, description = ?2, updated_at = ?3 WHERE id = ?4",
		)
			.bind(name, description, now, projectId)
			.run();
		return json({ project: await loadProject(env, projectId, principal.user.id) });
	});

	router.delete("/api/projects/:projectId", async ({ env, params, principal }) => {
		requireSession(principal);
		const result = await env.DB.prepare("DELETE FROM projects WHERE id = ?1")
			.bind(params.projectId)
			.run();
		if (result.meta.changes === 0) {
			throw new HttpError(404, "Project not found");
		}
		return json({ ok: true });
	});

	router.post("/api/projects/:projectId/members", async ({ request, env, params, principal }) => {
		requireSession(principal);
		const { projectId } = params;
		await requireProjectExists(env, projectId);
		const body = await readJson(request);

		let user: { id: string; email: string; name: string } | null;
		if (body.userId !== undefined) {
			if (typeof body.userId !== "string" || !body.userId) {
				throw new HttpError(400, "userId must be a string");
			}
			user = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?1")
				.bind(body.userId)
				.first();
		} else if (body.email !== undefined) {
			const email = parseEmail(body.email);
			user = await env.DB.prepare("SELECT id, email, name FROM users WHERE email = ?1")
				.bind(email)
				.first();
		} else {
			throw new HttpError(400, "email or userId is required");
		}
		if (!user) {
			throw new HttpError(404, "User not found");
		}

		const now = Date.now();
		const result = await env.DB.prepare(
			"INSERT OR IGNORE INTO project_members (project_id, user_id, created_at) VALUES (?1, ?2, ?3)",
		)
			.bind(projectId, user.id, now)
			.run();
		if (result.meta.changes === 0) {
			throw new HttpError(409, "User is already a member of this project");
		}
		const member: Member = {
			id: user.id,
			email: user.email,
			name: user.name,
			addedAt: now,
		};
		return json({ member }, { status: 201 });
	});

	router.delete("/api/projects/:projectId/members/:userId", async ({ env, params, principal }) => {
		requireSession(principal);
		const { projectId, userId } = params;
		await requireProjectExists(env, projectId);
		const result = await env.DB.prepare(
			"DELETE FROM project_members WHERE project_id = ?1 AND user_id = ?2",
		)
			.bind(projectId, userId)
			.run();
		if (result.meta.changes === 0) {
			throw new HttpError(404, "Member not found");
		}
		return json({ ok: true });
	});
}
