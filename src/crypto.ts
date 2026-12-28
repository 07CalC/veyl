import { HttpError } from "./http.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PBKDF2_ITERATIONS = 100_000;
const MIN_KEY_LENGTH = 16;

const derivedKeys = new Map<string, Promise<CryptoKey>>();

export function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
	const padded =
		value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function randomToken(byteLength = 32): string {
	const bytes = new Uint8Array(byteLength);
	crypto.getRandomValues(bytes);
	return toBase64Url(bytes);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a[i] ^ b[i];
	}
	return diff === 0;
}

export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string): Promise<string> {
	const salt = new Uint8Array(16);
	crypto.getRandomValues(salt);
	const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
		"deriveBits",
	]);
	const bits = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt,
			iterations: PBKDF2_ITERATIONS,
		},
		material,
		256,
	);
	return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const parts = stored.split("$");
	if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
		return false;
	}
	const iterations = Number(parts[1]);
	if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) {
		return false;
	}
	let salt: Uint8Array;
	let expected: Uint8Array;
	try {
		salt = fromBase64(parts[2]);
		expected = fromBase64(parts[3]);
	} catch {
		return false;
	}
	const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
		"deriveBits",
	]);
	const bits = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt,
			iterations,
		},
		material,
		expected.length * 8,
	);
	return constantTimeEqual(new Uint8Array(bits), expected);
}

export function requireEncryptionKey(secret: string | undefined): string {
	if (!secret || secret.length < MIN_KEY_LENGTH) {
		throw new HttpError(
			503,
			`ENCRYPTION_KEY is not configured. Set it as a Worker secret with at least ${MIN_KEY_LENGTH} characters, for example: openssl rand -base64 32`,
		);
	}
	return secret;
}

function deriveKey(masterSecret: string): Promise<CryptoKey> {
	let pending = derivedKeys.get(masterSecret);
	if (!pending) {
		pending = (async () => {
			const material = await crypto.subtle.importKey(
				"raw",
				encoder.encode(masterSecret),
				"HKDF",
				false,
				["deriveKey"],
			);
			return crypto.subtle.deriveKey(
				{
					name: "HKDF",
					hash: "SHA-256",
					salt: encoder.encode("veyl/v1"),
					info: encoder.encode("secret-encryption"),
				},
				material,
				{ name: "AES-GCM", length: 256 },
				false,
				["encrypt", "decrypt"],
			);
		})();
		derivedKeys.set(masterSecret, pending);
	}
	return pending;
}

function additionalData(environmentId: string, key: string): Uint8Array {
	return encoder.encode(`veyl/v1/${environmentId}/${key}`);
}

/**
 * Encrypts a secret with AES-256-GCM. The ciphertext is bound to the
 * environment and key name through additional authenticated data, so a row
 * copied to another environment or key name will not decrypt.
 */
export async function encryptSecret(
	masterSecret: string,
	environmentId: string,
	key: string,
	value: string,
): Promise<string> {
	const cryptoKey = await deriveKey(masterSecret);
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: additionalData(environmentId, key) },
		cryptoKey,
		encoder.encode(value),
	);
	return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(
	masterSecret: string,
	environmentId: string,
	key: string,
	payload: string,
): Promise<string> {
	const [version, ivPart, ciphertextPart] = payload.split(".");
	if (version !== "v1" || !ivPart || !ciphertextPart) {
		throw new Error("Unsupported ciphertext format");
	}
	const iv = fromBase64Url(ivPart);
	const ciphertext = fromBase64Url(ciphertextPart);
	const cryptoKey = await deriveKey(masterSecret);
	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv, additionalData: additionalData(environmentId, key) },
		cryptoKey,
		ciphertext,
	);
	return decoder.decode(plaintext);
}
