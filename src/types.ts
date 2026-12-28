export interface User {
	id: string;
	email: string;
	name: string;
	createdAt: number;
}

export interface Project {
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

export interface Environment {
	id: string;
	projectId: string;
	name: string;
	slug: string;
	position: number;
	createdAt: number;
}

export interface SecretMeta {
	id: string;
	key: string;
	createdAt: number;
	updatedAt: number;
}

export interface Member {
	id: string;
	email: string;
	name: string;
	addedAt: number;
}

export interface ApiKey {
	id: string;
	projectId: string;
	name: string;
	prefix: string;
	createdBy: string | null;
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number | null;
}
