# Veyl

A one-click-deployable secrets manager API for Cloudflare Workers, with all state stored in a single D1 database. There is no frontend or dashboard: everything is managed over JSON HTTP endpoints.

- **Single Worker + D1** — no servers, KV, or external services.
- **Projects, environments, and secrets** — organize secrets per project and environment.
- **Project memberships** — record who belongs to a project (permissions enforcement is intentionally deferred for now).
- **Project-scoped API keys** — give CLIs and CI pipelines a Bearer token that only works for one project.
- **Encrypted at rest** — secret values are encrypted with AES-256-GCM using a key derived from your `ENCRYPTION_KEY` Worker secret.
- **Zero-setup schema** — tables and indexes are created automatically on the first request.

## Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOUR_GITHUB_USER/veyl)

> Replace `YOUR_GITHUB_USER/veyl` with the public GitHub or GitLab repository URL before publishing this README.

The Deploy to Cloudflare button clones the repository, builds it with `cf build`, and deploys it with `cf deploy --prebuilt`. The D1 database (`DB`) is provisioned automatically. The D1 schema is created on the first request, so no migration step is needed.

### 1. Set `ENCRYPTION_KEY` after the first deploy

The first deploy succeeds without any secrets configured. After it finishes, add an `ENCRYPTION_KEY` Worker secret — otherwise endpoints that store, reveal, or export secrets will return `503` with a clear error message.

Generate a key:

```sh
openssl rand -base64 32
```

Then set it in either of these ways:

- **Dashboard:** Workers & Pages → your Worker → Settings → Variables and Secrets → Add → type **Secret**, name `ENCRYPTION_KEY`, paste the value, then Deploy.
- **CLI:**

  ```sh
  cf workers secrets update ENCRYPTION_KEY --worker <your-worker-name> --type secret_text
  ```

  The CLI prompts for the secret value without echoing it.

`ENCRYPTION_KEY` must be at least 16 characters. Keep it stable: changing it makes previously stored secrets undecryptable. Production builds intentionally omit it as a required binding in `cloudflare.config.ts` so the first deploy does not fail waiting for a secret before the Worker exists; Cloudflare preserves existing Worker secrets on later deploys. The binding is only declared for local development and tests.

### 2. Create the first user

The first person to call `POST /api/setup` becomes the first user. After that, setup is closed and additional users can only be created by an authenticated user (`POST /api/users`).

```sh
export VEYL_URL="https://your-worker.your-subdomain.workers.dev"

curl -s -X POST "$VEYL_URL/api/setup" \
  -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","name":"Admin","password":"password123"}'
```

The response contains a session token (`vss_...`). Store it in `VEYL_TOKEN`:

```sh
export VEYL_TOKEN="vss_..."
```

## API overview

All authenticated routes expect `Authorization: Bearer <token>`, where the token is either a session token (`vss_...`) from setup/login, or a project-scoped API key (`vsk_...`). Errors use the shape `{ "error": "message" }` with an appropriate HTTP status.

### Auth and users

| Method | Path               | Auth      | Description                                                                 |
| ------ | ------------------ | --------- | --------------------------------------------------------------------------- |
| `GET`  | `/api/setup`       | Public    | Returns `{ "needsSetup": boolean }`                                         |
| `POST` | `/api/setup`       | Public    | Creates the first user (only while no users exist); returns a session token |
| `POST` | `/api/auth/login`  | Public    | Logs in with email/password; returns a session token                        |
| `POST` | `/api/auth/logout` | Session   | Revokes the current session                                                 |
| `GET`  | `/api/auth/me`     | Any token | Returns the current user                                                    |
| `GET`  | `/api/users`       | Session   | Lists users                                                                 |
| `POST` | `/api/users`       | Session   | Creates a user (`email`, `name`, `password`)                                |

### Projects and members

| Method   | Path                                       | Auth      | Description                                                                      |
| -------- | ------------------------------------------ | --------- | -------------------------------------------------------------------------------- |
| `GET`    | `/api/projects`                            | Any token | Lists projects; API keys only see their own project                              |
| `POST`   | `/api/projects`                            | Session   | Creates a project (`name`, optional `description`); creator becomes a member     |
| `GET`    | `/api/projects/:projectId`                 | Any token | Project detail with environments and members                                     |
| `PATCH`  | `/api/projects/:projectId`                 | Session   | Updates `name` and/or `description`                                              |
| `DELETE` | `/api/projects/:projectId`                 | Session   | Deletes the project and cascades to environments, secrets, members, and API keys |
| `POST`   | `/api/projects/:projectId/members`         | Session   | Adds a member by `email` or `userId`                                             |
| `DELETE` | `/api/projects/:projectId/members/:userId` | Session   | Removes a member                                                                 |

### Environments

| Method   | Path                                    | Auth      | Description                             |
| -------- | --------------------------------------- | --------- | --------------------------------------- |
| `POST`   | `/api/projects/:projectId/environments` | Any token | Creates an environment (`name`)         |
| `GET`    | `/api/environments/:environmentId`      | Any token | Gets an environment                     |
| `PATCH`  | `/api/environments/:environmentId`      | Any token | Renames an environment                  |
| `DELETE` | `/api/environments/:environmentId`      | Any token | Deletes the environment and its secrets |

### Secrets

| Method   | Path                                                          | Auth      | Description                                        |
| -------- | ------------------------------------------------------------- | --------- | -------------------------------------------------- |
| `GET`    | `/api/environments/:environmentId/secrets`                    | Any token | Lists secret keys and metadata (never values)      |
| `PUT`    | `/api/environments/:environmentId/secrets/:key`               | Any token | Creates or updates a secret (`{ "value": "..." }`) |
| `GET`    | `/api/environments/:environmentId/secrets/:key`               | Any token | Reveals a secret value (`cache-control: no-store`) |
| `DELETE` | `/api/environments/:environmentId/secrets/:key`               | Any token | Deletes a secret                                   |
| `GET`    | `/api/environments/:environmentId/export?format=json\|dotenv` | Any token | Exports all secrets in an environment              |

Secret keys must match `[A-Za-z_][A-Za-z0-9_]*` and values must be strings up to 65,536 characters.

### Project-scoped API keys

API keys are created and revoked with a user session. The plaintext token is returned only once, at creation time; only its SHA-256 hash is stored.

| Method   | Path                                       | Auth    | Description                                                                                   |
| -------- | ------------------------------------------ | ------- | --------------------------------------------------------------------------------------------- |
| `GET`    | `/api/projects/:projectId/api-keys`        | Session | Lists API keys for the project (no token values)                                              |
| `POST`   | `/api/projects/:projectId/api-keys`        | Session | Creates a key (`name`, optional `expiresAt`); returns `{ "apiKey": ..., "token": "vsk_..." }` |
| `DELETE` | `/api/projects/:projectId/api-keys/:keyId` | Session | Revokes a key immediately                                                                     |

An API key authenticates as the user who created it, but can only access its own project: project detail, environments, and secrets. It cannot list/create users, create/patch/delete projects, manage members, or manage API keys.

### Health

`GET /api/health` is public and returns `{ "ok": true, "service": "veyl" }`.

## Walkthrough

```sh
# Create a project (the slug is generated from the name)
curl -s -X POST "$VEYL_URL/api/projects" \
  -H "authorization: Bearer $VEYL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"Acme API","description":"Backend secrets"}'
export PROJECT_ID="..."

# Create an environment
curl -s -X POST "$VEYL_URL/api/projects/$PROJECT_ID/environments" \
  -H "authorization: Bearer $VEYL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"Production"}'
export ENV_ID="..."

# Store a secret
curl -s -X PUT "$VEYL_URL/api/environments/$ENV_ID/secrets/DATABASE_URL" \
  -H "authorization: Bearer $VEYL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"value":"postgres://user:pass@example.com/db"}'

# Reveal it
curl -s "$VEYL_URL/api/environments/$ENV_ID/secrets/DATABASE_URL" \
  -H "authorization: Bearer $VEYL_TOKEN"

# Export a .env file
curl -s "$VEYL_URL/api/environments/$ENV_ID/export?format=dotenv" \
  -H "authorization: Bearer $VEYL_TOKEN"

# Create a project-scoped API key for a CLI or CI job
curl -s -X POST "$VEYL_URL/api/projects/$PROJECT_ID/api-keys" \
  -H "authorization: Bearer $VEYL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"CI"}'
export VEYL_API_KEY="vsk_..."

# Use the API key; it can only see this project
curl -s "$VEYL_URL/api/projects" -H "authorization: Bearer $VEYL_API_KEY"
curl -s "$VEYL_URL/api/environments/$ENV_ID/export?format=dotenv" \
  -H "authorization: Bearer $VEYL_API_KEY"
```

## Local development

```sh
bun install
cp .dev.vars.example .dev.vars   # then set ENCRYPTION_KEY in .dev.vars
bun run dev                      # cf dev
bun run test                     # Vitest via @cloudflare/vitest-plugin
bun run check                    # cf workers types && vp check (lint + typecheck + format)
```

`.dev.vars` is gitignored. During local `cf dev`, `cloudflare.config.ts` declares `ENCRYPTION_KEY` so the value from `.dev.vars` is passed to the Worker; production builds omit that required binding so first deploys work before the secret is configured.

## Security notes

- Secrets are encrypted with AES-256-GCM. The master key is derived from `ENCRYPTION_KEY` using HKDF-SHA256; every value gets a random 12-byte IV.
- Encrypted values are bound to their environment and key name via additional authenticated data, so moving a ciphertext row to another environment or key fails to decrypt.
- Passwords are hashed with PBKDF2-SHA256 (100,000 iterations, per-user random salt).
- Session and API key tokens are random 256-bit values stored only as SHA-256 hashes in D1.
- Reveal and export responses include `cache-control: no-store`.

## Project layout

```text
cloudflare.config.ts   Worker bindings (D1) and runtime config
src/index.ts           Worker fetch entrypoint and route registration
src/schema.ts          Idempotent D1 schema created on first use
src/router.ts          Small method + path parameter router
src/auth.ts            Session and project-scoped API key authentication
src/crypto.ts          Password hashing, tokens, AES-GCM encryption helpers
src/routes/            Auth/users, projects/members, environments, secrets, API keys
test/index.test.ts     End-to-end API tests against local D1/Workers runtime
```
