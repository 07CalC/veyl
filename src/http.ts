export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "HttpError";
	}
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

export function json(data: unknown, init: ResponseInit = {}): Response {
	const headers = new Headers(init.headers);
	headers.set("content-type", JSON_HEADERS["content-type"]);
	return new Response(JSON.stringify(data), { ...init, headers });
}

export interface JsonBody {
	email?: unknown;
	name?: unknown;
	password?: unknown;
	description?: unknown;
	value?: unknown;
	userId?: unknown;
	expiresAt?: unknown;
}

function isJsonBody(value: unknown): value is JsonBody {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readJson(request: Request): Promise<JsonBody> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw new HttpError(400, "Request body must be valid JSON");
	}
	if (!isJsonBody(body)) {
		throw new HttpError(400, "Request body must be a JSON object");
	}
	return body;
}

interface StringOptions {
	min?: number;
	max?: number;
}

export function requireString(value: unknown, field: string, options: StringOptions = {}): string {
	const { min = 1, max = 200 } = options;
	if (typeof value !== "string") {
		throw new HttpError(400, `${field} must be a string`);
	}
	if (value.length < min || value.length > max) {
		throw new HttpError(400, `${field} must be between ${min} and ${max} characters`);
	}
	return value;
}

export function optionalString(
	value: unknown,
	field: string,
	options: StringOptions = {},
): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	return requireString(value, field, options);
}

export function slugify(input: string): string {
	const slug = input
		.toLowerCase()
		.normalize("NFKD")
		.replaceAll(/[\u0300-\u036f]/g, "")
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replaceAll(/^-+|-+$/g, "")
		.slice(0, 48);
	return slug || "item";
}

export function isUniqueConstraintError(error: unknown): boolean {
	return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
