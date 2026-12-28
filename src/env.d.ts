// Optional runtime secret, added after the first deploy (or via .dev.vars
// locally). Declared here instead of in cloudflare.config.ts so the first
// one-click deploy does not fail waiting for a required secret. Cloudflare
// keeps existing secrets across subsequent deploys.
declare namespace Cloudflare {
	interface Env {
		ENCRYPTION_KEY?: string;
	}
}
