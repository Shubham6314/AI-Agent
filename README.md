# DevPilot

Production-oriented autonomous AI coding agent platform (monorepo).

**Current scope** — Milestones 1–5.1: foundation, Prisma/pgvector, workspace scan, Gemini chat, and codebase indexing/embeddings. Semantic search, agents, LangGraph, auth, Redis, BullMQ, and Docker are not included yet.

## Architecture

| Package / App           | Name                     | Role                                         |
| ----------------------- | ------------------------ | -------------------------------------------- |
| `apps/web`              | `@devpilot/web`          | React + Vite + TypeScript frontend           |
| `apps/api`              | `@devpilot/api`          | NestJS REST API                              |
| `apps/ai-engine`        | `@devpilot/ai-engine`    | Independent Node.js AI orchestration service |
| `packages/shared-types` | `@devpilot/shared-types` | Shared types and API contracts               |
| `packages/config`       | `@devpilot/config`       | Shared TypeScript / tooling presets          |

### Ports

| Service   | Port   |
| --------- | ------ |
| Web       | `5173` |
| API       | `3000` |
| AI engine | `3001` |

### How apps will communicate (later milestones)

```
Browser (web)  --REST-->  API (NestJS)  --HTTP/internal-->  AI engine
                              ^
                              |
                    @devpilot/shared-types (contracts)
```

- The web app talks to the API over HTTP (JSON REST).
- The API will orchestrate work and call the AI engine as an independent process/service.
- Shared request/response shapes live in `@devpilot/shared-types` to avoid drift.

## Prerequisites

- Node.js **>= 20**
- npm **>= 10** (workspaces)
- PostgreSQL (local install; no Docker in this project)
- pgAdmin 4 (optional but recommended for DB setup)

## Setup

```bash
# From repository root
npm install

# Build shared types first (also done by root build)
npm run build:shared-types
```

Copy environment examples as needed:

```bash
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/ai-engine/.env.example apps/ai-engine/.env
cp apps/web/.env.example apps/web/.env
```

Do not commit real secrets. Values in `.env.example` files are safe defaults for local development.

### Database setup (Milestone 2)

Prisma **6.19.x** lives in `apps/api` (`@prisma/client` + `prisma`). The schema is at `apps/api/prisma/schema.prisma`.

#### 1. Create the database in pgAdmin

1. Open **pgAdmin 4** and connect to your local PostgreSQL server.
2. Right-click **Databases** → **Create** → **Database…**
3. Set **Database** name to: `devpilot_db`
4. Keep the owner as your usual PostgreSQL role (often `postgres`).
5. Save / create the database.
6. Note the role **username** and **password** you use to connect (pgAdmin login / server properties). DevPilot never stores a real password in the repo.

#### 2. Configure `DATABASE_URL`

Edit `apps/api/.env` (created from `.env.example`):

```env
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/devpilot_db?schema=public"
```

Replace `USER` and `PASSWORD` with your PostgreSQL credentials. If the password contains special characters (`@`, `#`, `/`, etc.), URL-encode them.

#### 3. Generate client and run migrations

Only after `DATABASE_URL` is set correctly:

```bash
# Validate schema (no DB write)
npm run prisma:validate

# Generate Prisma Client
npm run prisma:generate

# Create and apply the initial migration (requires working DATABASE_URL)
npm run prisma:migrate:dev -- --name init
```

Optional: browse tables with `npm run prisma:studio`.

#### Prisma scripts (root)

| Script                          | Purpose                      |
| ------------------------------- | ---------------------------- |
| `npm run prisma:validate`       | Validate `schema.prisma`     |
| `npm run prisma:generate`       | Generate Prisma Client       |
| `npm run prisma:migrate:dev`    | Dev migrations (interactive) |
| `npm run prisma:migrate:deploy` | Apply migrations (CI/prod)   |
| `npm run prisma:studio`         | Open Prisma Studio           |

#### Database health check

After the API is running with a valid `DATABASE_URL` and migrations applied:

- Process health: [http://localhost:3000/health](http://localhost:3000/health)
- Database health: [http://localhost:3000/health/db](http://localhost:3000/health/db)

### Local workspace scanning (Milestone 3)

Flow:

```
Web UI  --REST-->  API (Prisma)  --HTTP POST /internal/workspace/scan-->  AI engine (read-only FS scan)
                      ^
                      └── persists scanStatus + scanMetadata (AI engine never touches the DB)
```

1. Start all apps: `npm run dev`
2. Open [http://localhost:5173](http://localhost:5173)
3. Register a project with an **absolute** folder path (e.g. `D:\projects\my-app`)
4. Click **Scan workspace**
5. Review languages, frameworks, file counts, and directory tree

API endpoints:

| Method | Path                            | Purpose                      |
| ------ | ------------------------------- | ---------------------------- |
| `GET`  | `/projects`                     | List projects + workspaces   |
| `POST` | `/projects`                     | Register project + workspace |
| `GET`  | `/projects/:projectId`          | Project detail               |
| `POST` | `/workspaces/:workspaceId/scan` | Trigger scan via AI engine   |

AI engine internal endpoint: `POST /internal/workspace/scan` with `{ "rootPath": "<absolute path>" }`.

Tests:

```bash
npm test
npm run test:ai-engine
npm run test:api
```

### Gemini chat (Milestone 4)

Flow:

```
Web Chat UI  --POST /ai/chat-->  API  --POST /internal/ai/generate-->  AI engine Gemini provider
                                                                    (GEMINI_API_KEY stays here only)
```

1. Copy `apps/ai-engine/.env.example` → `apps/ai-engine/.env`
2. Set a real `GEMINI_API_KEY` from Google AI Studio (never commit it)
3. Optionally set `GEMINI_MODEL` (default `gemini-3.8-flash`)
4. Start apps: `npm run dev`
5. Open [http://localhost:5173](http://localhost:5173) → **Chat**
6. Send a message such as `Explain what NestJS is`

API:

| Method | Path       | Purpose                                       |
| ------ | ---------- | --------------------------------------------- |
| `POST` | `/ai/chat` | `{ "message": "..." }` → Gemini text response |

AI engine internal endpoint: `POST /internal/ai/generate`

### Local Ollama

Ollama can serve chat and embeddings on this machine. Text generation and embeddings are chosen separately. Gemini and Groq stay available.

Start Ollama (the Windows app starts it for you; otherwise run the server):

```powershell
ollama serve
```

Pull the models DevPilot expects:

```powershell
ollama pull qwen2.5-coder:1.5b
ollama pull embeddinggemma-2:latest
```

Use Ollama for both chat and embeddings. In `apps/ai-engine/.env`:

```env
LLM_PROVIDER=ollama
EMBEDDING_PROVIDER=ollama

OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_CHAT_MODEL=qwen2.5-coder:1.5b
OLLAMA_EMBEDDING_MODEL=embeddinggemma-2:latest
EMBEDDING_DIMENSIONS=768
OLLAMA_TIMEOUT_MS=120000
```

In `apps/api/.env`, point search and incremental indexing at that same embedding model. `vector(768)` does not mean a Gemini vector and an EmbeddingGemma vector can be mixed:

```env
EMBEDDING_MODEL=embeddinggemma-2:latest
EMBEDDING_DIMENSIONS=768
```

Restart `npm run dev`. If Ollama is selected but the URL or model name is missing, the AI engine exits at startup. It does not switch to Gemini or Groq. If the daemon is down, chat and embedding requests fail with a connection error.

Switch back to Gemini:

```env
LLM_PROVIDER=gemini
EMBEDDING_PROVIDER=gemini
EMBEDDING_MODEL=gemini-embedding-001
```

`GEMINI_API_KEY` is required again for that choice. Set it only in `apps/ai-engine/.env`.

Switch chat to Groq and keep Gemini embeddings:

```env
LLM_PROVIDER=groq
EMBEDDING_PROVIDER=gemini
EMBEDDING_MODEL=gemini-embedding-001
```

`GROQ_API_KEY` belongs in `apps/ai-engine/.env`. If that key is empty, chat falls back to Gemini. Ollama does not use that fallback.

Existing chunk rows stay in PostgreSQL. The next workspace index re-embeds a chunk when its stored `embeddingModel` differs from `EMBEDDING_MODEL`, even if the file content is unchanged, and updates that row in place. Search only returns chunks stored for the configured model, so Gemini vectors are not compared with EmbeddingGemma vectors. Run index again after changing `EMBEDDING_MODEL`. Do not delete the workspace to switch models.

Check the local daemon before starting DevPilot:

```powershell
ollama list
curl.exe http://localhost:11434/api/chat -H "Content-Type: application/json" -d '{"model":"qwen2.5-coder:1.5b","messages":[{"role":"user","content":"Say hello"}],"stream":false}'
curl.exe http://localhost:11434/api/embed -H "Content-Type: application/json" -d '{"model":"embeddinggemma-2:latest","input":"hello"}'
```

The embed response's `embeddings[0]` length should be 768. Then send a Chat message in the web app and index a workspace. The AI engine log line shows `llm=ollama/...` and `embeddings=ollama/embeddinggemma-2:latest`.

## Development

Run all three applications:

```bash
npm run dev
```

Or start each independently:

```bash
npm run dev:web
npm run dev:api
npm run dev:ai-engine
```

Equivalent workspace commands:

```bash
npm run dev -w @devpilot/web
npm run dev -w @devpilot/api
npm run dev -w @devpilot/ai-engine
```

### Health checks

- API: [http://localhost:3000/health](http://localhost:3000/health)
- AI engine: [http://localhost:3001/health](http://localhost:3001/health)

Response shape (`@devpilot/shared-types`):

```json
{
  "status": "ok",
  "service": "api",
  "timestamp": "2026-11-03T12:00:00.000Z"
}
```

## Build

```bash
# All packages/apps (shared-types first, then each app)
npm run build

# Independently
npm run build:shared-types
npm run build:web
npm run build:api
npm run build:ai-engine
```

Production start after build:

```bash
npm run start -w @devpilot/api
npm run start -w @devpilot/ai-engine
npm run preview -w @devpilot/web
```

## Quality

```bash
npm run typecheck
npm run lint
npm run format
npm run format:check
```

## npm workspaces

Root `package.json` declares:

```json
"workspaces": ["apps/*", "packages/*"]
```

- Dependencies are hoisted where possible; workspace packages link via `"@devpilot/shared-types": "*"`.
- Run a script in one package with `npm run <script> -w @devpilot/<name>`.
- Root scripts orchestrate multi-app `dev` / `build` / `typecheck`.

## Environment conventions

| Variable                            | Used by        | Purpose                                                    |
| ----------------------------------- | -------------- | ---------------------------------------------------------- |
| `NODE_ENV`                          | api, ai-engine | Runtime mode                                               |
| `API_PORT` / `API_HOST`             | api            | Listen address (default `3000`)                            |
| `CORS_ORIGIN`                       | api            | Allowed browser origin                                     |
| `AI_ENGINE_URL`                     | api            | AI engine base URL                                         |
| `AI_ENGINE_TIMEOUT_MS`              | api            | Upstream timeout for scan/chat                             |
| `DATABASE_URL`                      | api            | PostgreSQL connection string (required)                    |
| `AI_ENGINE_PORT` / `AI_ENGINE_HOST` | ai-engine      | Listen address (default `3001`)                            |
| `LLM_PROVIDER` / `AI_PROVIDER`      | ai-engine      | Text provider (`gemini`, `groq`, or `ollama`)              |
| `EMBEDDING_PROVIDER`                | ai-engine      | Embedding provider (`gemini` or `ollama`)                  |
| `GEMINI_API_KEY`                    | ai-engine only | Gemini API key (never expose to web/api; unused by Ollama) |
| `GEMINI_MODEL`                      | ai-engine      | Gemini chat model (default `gemini-3.8-flash`)             |
| `GEMINI_TIMEOUT_MS`                 | ai-engine      | Gemini HTTP timeout                                        |
| `OLLAMA_BASE_URL`                   | ai-engine      | Local Ollama daemon (default `http://localhost:11434`)     |
| `OLLAMA_CHAT_MODEL`                 | ai-engine      | Ollama chat model                                          |
| `OLLAMA_EMBEDDING_MODEL`            | ai-engine      | Ollama embedding model                                     |
| `OLLAMA_TIMEOUT_MS`                 | ai-engine      | Ollama chat and embedding timeout                          |
| `EMBEDDING_MODEL`                   | api            | Must match the active AI engine embedding model id         |
| `EMBEDDING_DIMENSIONS`              | api, ai-engine | Vector size (768; must match `vector(768)`)                |
| `VITE_API_URL`                      | web            | API base URL (client)                                      |
| `VITE_AI_ENGINE_URL`                | web            | Reserved; web must not call Gemini directly                |

Env loaders under each app’s `src/config/env.ts` validate required values and are structured for a future Zod schema without requiring Zod yet.

## Folder structure

```
devpilot/
├── apps/
│   ├── web/           # React + Vite frontend
│   ├── api/           # NestJS REST API + Prisma (feature modules)
│   │   └── prisma/    # schema.prisma (PostgreSQL)
│   └── ai-engine/     # Lightweight Node HTTP service
├── packages/
│   ├── shared-types/  # Shared contracts (e.g. HealthResponse)
│   └── config/        # Shared TSConfig presets
├── package.json       # npm workspaces root
├── tsconfig.base.json
├── .eslintrc.cjs
├── .prettierrc
├── .env.example
└── README.md
```
