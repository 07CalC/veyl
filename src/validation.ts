import { HttpError, requireString } from "./http.ts";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const SECRET_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseEmail(value: unknown): string {
	const email = requireString(value, "email", { max: 254 }).trim().toLowerCase();
	if (!EMAIL_PATTERN.test(email)) {
		throw new HttpError(400, "email must be a valid email address");
	}
	return email;
}

export function parsePassword(value: unknown): string {
	return requireString(value, "password", { min: 8, max: 200 });
}

export function parsePersonName(value: unknown): string {
	const name = requireString(value, "name", { max: 80 }).trim();
	if (!name) {
		throw new HttpError(400, "name is required");
	}
	return name;
}

export function parseProjectName(value: unknown): string {
	const name = requireString(value, "name", { max: 80 }).trim();
	if (!name) {
		throw new HttpError(400, "name is required");
	}
	return name;
}

export function parseProjectDescription(value: unknown): string {
	return requireString(value, "description", { min: 0, max: 500 }).trim();
}

export function parseEnvironmentName(value: unknown): string {
	const name = requireString(value, "name", { max: 40 }).trim();
	if (!name) {
		throw new HttpError(400, "name is required");
	}
	return name;
}

export function parseSecretKey(value: string): string {
	if (value.length > 128 || !SECRET_KEY_PATTERN.test(value)) {
		throw new HttpError(
			400,
			"key must start with a letter or underscore and contain only letters, digits, and underscores",
		);
	}
	return value;
}
