import { authenticate, type Principal } from "./auth.ts";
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

interface CompiledRoute {
	method: string;
	segments: string[];
	public: boolean;
	handler: PublicHandler | AuthedHandler;
}

function compile(pattern: string): string[] {
	return pattern.split("/").filter(Boolean);
}

export class Router {
	private readonly routes: CompiledRoute[] = [];

	private register(method: string, pattern: string, handler: PublicHandler | AuthedHandler, isPublic: boolean): this {
		this.routes.push({ method, segments: compile(pattern), public: isPublic, handler });
		return this;
	}

	get(pattern: string, handler: AuthedHandler): this {
		return this.register("GET", pattern, handler, false);
	}

	post(pattern: string, handler: AuthedHandler): this {
		return this.register("POST", pattern, handler, false);
	}

	put(pattern: string, handler: AuthedHandler): this {
		return this.register("PUT", pattern, handler, false);
	}

	patch(pattern: string, handler: AuthedHandler): this {
		return this.register("PATCH", pattern, handler, false);
	}

	delete(pattern: string, handler: AuthedHandler): this {
		return this.register("DELETE", pattern, handler, false);
	}

	publicGet(pattern: string, handler: PublicHandler): this {
		return this.register("GET", pattern, handler, true);
	}

	publicPost(pattern: string, handler: PublicHandler): this {
		return this.register("POST", pattern, handler, true);
	}

	private match(
		route: CompiledRoute,
		method: string,
		segments: string[],
	): Record<string, string> | null {
		if (route.method !== method || route.segments.length !== segments.length) return null;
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
			if (!params) continue;
			if (route.public) {
				return (route.handler as PublicHandler)({ request, env, params });
			}
			const principal = await authenticate(request, env);
			if (!principal) throw new HttpError(401, "Authentication required");
			return (route.handler as AuthedHandler)({ request, env, params, principal });
		}
		return null;
	}
}
