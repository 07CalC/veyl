import { authenticate } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { HttpError } from "./http.ts";

export interface PublicContext {
	request: Request;
	env: Env;
	params: Record<string, string>;
}

export interface AuthedContext extends PublicContext {
	principal: Principal;
}

type PublicHandler = (ctx: PublicContext) => Response | Promise<Response>;
type AuthedHandler = (ctx: AuthedContext) => Response | Promise<Response>;

type CompiledRoute =
	| { method: string; segments: Array<string>; public: true; handler: PublicHandler }
	| { method: string; segments: Array<string>; public: false; handler: AuthedHandler };

function compile(pattern: string): Array<string> {
	return pattern.split("/").filter(Boolean);
}

export class Router {
	private readonly routes: Array<CompiledRoute> = [];

	get(pattern: string, handler: AuthedHandler): this {
		this.routes.push({ method: "GET", segments: compile(pattern), public: false, handler });
		return this;
	}

	post(pattern: string, handler: AuthedHandler): this {
		this.routes.push({ method: "POST", segments: compile(pattern), public: false, handler });
		return this;
	}

	put(pattern: string, handler: AuthedHandler): this {
		this.routes.push({ method: "PUT", segments: compile(pattern), public: false, handler });
		return this;
	}

	patch(pattern: string, handler: AuthedHandler): this {
		this.routes.push({ method: "PATCH", segments: compile(pattern), public: false, handler });
		return this;
	}

	delete(pattern: string, handler: AuthedHandler): this {
		this.routes.push({ method: "DELETE", segments: compile(pattern), public: false, handler });
		return this;
	}

	publicGet(pattern: string, handler: PublicHandler): this {
		this.routes.push({ method: "GET", segments: compile(pattern), public: true, handler });
		return this;
	}

	publicPost(pattern: string, handler: PublicHandler): this {
		this.routes.push({ method: "POST", segments: compile(pattern), public: true, handler });
		return this;
	}

	private match(
		route: CompiledRoute,
		method: string,
		segments: Array<string>,
	): Record<string, string> | null {
		if (route.method !== method || route.segments.length !== segments.length) {
			return null;
		}
		const params: Record<string, string> = {};
		for (let i = 0; i < route.segments.length; i++) {
			const pattern = route.segments[i];
			const value = segments[i];
			if (pattern.startsWith(":")) {
				try {
					params[pattern.slice(1)] = decodeURIComponent(value);
				} catch {
					throw new HttpError(400, "Malformed URL path");
				}
			} else if (pattern !== value) {
				return null;
			}
		}
		return params;
	}

	async handle(request: Request, env: Env): Promise<Response | null> {
		const segments = compile(new URL(request.url).pathname);
		for (const route of this.routes) {
			const params = this.match(route, request.method.toUpperCase(), segments);
			if (!params) {
				continue;
			}
			if (route.public) {
				return route.handler({ request, env, params });
			}
			const principal = await authenticate(request, env);
			if (!principal) {
				throw new HttpError(401, "Authentication required");
			}
			return route.handler({ request, env, params, principal });
		}
		return null;
	}
}
