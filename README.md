# codex-sub-proxy

Run a tiny OpenAI-compatible proxy for ChatGPT/Codex subscription-backed models.

[![CI](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/codeql.yml/badge.svg)](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/codeql.yml)
[![Security](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/security.yml/badge.svg)](https://github.com/tech-grandpa/codex-sub-proxy/actions/workflows/security.yml)
[![Container](https://img.shields.io/badge/container-ghcr.io%2Ftech--grandpa%2Fcodex--sub--proxy-blue)](https://github.com/tech-grandpa/codex-sub-proxy/pkgs/container/codex-sub-proxy)
[![License](https://img.shields.io/badge/license-Apache--2.0-green)](./LICENSE)

`codex-sub-proxy` gives trusted internal tools a small `/v1/chat/completions` and `/v1/responses` API while it handles ChatGPT/Codex OAuth, the private Codex backend route, SSE adaptation, and a few compatibility quirks.

It is designed to be easy to run as a Docker sidecar, easy to audit, and honest about the OpenAI API surface it does not implement.

## Table Of Contents

- [Why Use It](#why-use-it)
- [Warning](#warning)
- [Quick Start](#quick-start)
- [Docker Images](#docker-images)
- [Upgrading](#upgrading)
- [Supported API](#supported-api)
- [How It Works](#how-it-works)
- [Configuration](#configuration)
- [Examples](#examples)
- [Web Search](#web-search)
- [Function Tools and Rich Output](#function-tools-and-rich-output)
- [Operations](#operations)
- [Files](#files)
- [Smoke Test](#smoke-test)
- [Client Configuration](#client-configuration)
- [Development](#development)
- [Contributing](#contributing)
- [CI And Publishing](#ci-and-publishing)
- [Troubleshooting](#troubleshooting)
- [Security](#security)
- [License](#license)

## Why Use It

Use `codex-sub-proxy` when you already have ChatGPT/Codex subscription access and want a practical OpenAI-compatible HTTP surface for private infrastructure.

Good fits:

- Point LiteLLM-like clients, transcription analyzers, or internal automation at one stable base URL.
- Keep older tools that know `/v1/chat/completions` working while using Codex-backed Responses upstream.
- Run a small Docker sidecar instead of deploying a larger gateway.
- Support both streaming and non-streaming clients.
- Expose Codex-backed hosted web search to trusted clients.
- Pass inline file content to Codex model requests without adding a separate storage service.

Poor fits:

- Public API gateways.
- Full OpenAI API compatibility.
- Workloads that require stable vendor-supported backend contracts.
- File upload/list/delete workflows through `/v1/files`.

## Warning

This project uses unofficial/private ChatGPT/Codex backend behavior. It may violate provider terms, may stop working without notice, and should be used only where you have reviewed the legal, security, and operational risk.

Do not expose this service directly to the public internet. Put it behind a private network boundary and always set `PROXY_API_KEY` outside isolated local development.

## Quick Start

### 1. Create `.env`

```sh
cp .env.example .env
```

### 2. Generate ChatGPT/Codex Credentials

```sh
docker run --rm ghcr.io/tech-grandpa/codex-sub-proxy:latest \
  node dist/src/cli/login.js
```

The command prints a device URL and code to stderr. Open the URL, authorize the code, and the command writes credentials to stdout:

```json
{
  "refresh_token": "...",
  "access_token": "...",
  "expires_at": 1760000000
}
```

Put those values into `.env`:

```sh
PROXY_API_KEY=choose-a-long-random-local-key
OPENAI_REFRESH_TOKEN=...
OPENAI_ACCESS_TOKEN=...
OPENAI_EXPIRES_AT=...
```

### 3. Run The Proxy

```sh
docker run --rm \
  --name codex-sub-proxy \
  -p 3000:3000 \
  --env-file .env \
  ghcr.io/tech-grandpa/codex-sub-proxy:latest
```

Or with Docker Compose:

```sh
docker compose up
```

Use a different env file with Compose:

```sh
ENV_FILE=/path/to/proxy.env docker compose up
```

### 4. Verify It Responds

```sh
curl -s http://localhost:3000/healthz
```

Expected:

```json
{"ok":true}
```

## Docker Images

Images are published to GitHub Container Registry:

```text
ghcr.io/tech-grandpa/codex-sub-proxy
```

Tags:

| Tag | Meaning |
| --- | --- |
| `latest` | Current default branch image |
| `main` | Current `main` branch image |
| `sha-<commit>` | Immutable commit image |
| `<git-tag>` | Release tag image, for example `v0.1.0` |

Stop a named local container:

```sh
docker rm -f codex-sub-proxy
```

## Upgrading

### To 0.3.0

If you run the published Docker image, nothing changes: it already ships the required Node version. Read this if you run the proxy from source, for example with `npm start` or a process manager on a shared host.

**Dependency requirements**

| | Before 0.3.0 | From 0.3.0 |
| --- | --- | --- |
| Node.js | `>=22` | exactly `26.14.0` (pinned in `.node-version`) |
| npm engine check | advisory | enforced (`.npmrc` sets `engine-strict=true`) |
| `@types/node` | 22.x | 26.x, pinned to the runtime's major version |
| Biome | not used | `@biomejs/biome` 2.6 (dev only) |

`npm ci` and `npm install` now fail on any other Node version. On a host where Node is shared with other services, install Node 26.14.0 side by side with a version manager (`nodenv`, `asdf`, `mise`, `nvm`, `fnm`), which can read `.node-version` directly, instead of changing the system Node. Bypassing the check with `--engine-strict=false` is not supported.

**Behavior changes clients may notice**

- Chat message `content` must be a string, an array, or `null`; other values are rejected with `400` instead of being coerced to a string.
- Malformed or truncated upstream responses (non-JSON bodies, invalid SSE, streams without a terminal event) fail with `502 upstream_protocol_error` instead of being passed through.
- Upstream HTTP failures use specific error types: `upstream_unavailable`, `upstream_rejected`, `upstream_auth_error`, and `upstream_rate_limited` (`503`).
- Unexpected internal errors return a generic `Internal server error` message.
- New timeout and limit settings apply defaults (see [Configuration](#configuration)), including a 30 s idle timeout for streams, a 120 s deadline for non-streaming responses, and at most 100 concurrent streams per process.
- Set `OPENAI_TOKEN_FILE` to persist rotated refresh tokens across restarts; Docker Compose now does this by default on the `codex-token-data` volume.

## Supported API

| Route | Status | Notes |
| --- | --- | --- |
| `GET /healthz` | Supported | Health check |
| `GET /metrics` | Supported | Authenticated Prometheus metrics |
| `GET /v1/models` | Supported | Returns the configured local model list |
| `POST /v1/responses` | Supported | Streaming, non-streaming, and hosted `web_search` tools |
| `POST /v1/chat/completions` | Supported | Streaming, non-streaming, function tools, and `web_search_options` compatibility |
| `/v1/files` | Not supported | Returns `501`; use inline `input_file` parts |
| Embeddings, audio, images, batches, Assistants | Not supported | Outside this proxy's scope |

This is not a transparent full OpenAI API proxy. It is a focused compatibility shim for model calls.

### Chat Completions Fields

The Codex backend rejects unknown request fields, so chat requests are translated field by field instead of being forwarded as-is:

| Chat field | Sent upstream as |
| --- | --- |
| `messages` | `instructions` (system/developer) and `input` items; assistant `tool_calls` and `tool` messages become `function_call` / `function_call_output` items |
| `tools`, `tool_choice` | Responses function tools and tool choice |
| `reasoning_effort` | `reasoning.effort` |
| `response_format`, `verbosity` | `text.format`, `text.verbosity` |
| `web_search_options` | A `web_search` tool (see [Web Search](#web-search)) |
| `reasoning`, `text`, `parallel_tool_calls`, `prompt_cache_key`, `truncation`, `include` | Forwarded unchanged |

Every other field is dropped, including `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, `stop`, `n`, `seed`, `metadata`, and `store`; the Codex backend does not accept them. Responses come back with chat `tool_calls`, a `tool_calls`/`length`/`content_filter`/`stop` finish reason, and chat-style `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`). Streaming clients get usage in a final chunk when they send `stream_options: { "include_usage": true }`. If the upstream response fails mid-stream, the stream ends with an `error` chunk instead of `[DONE]`.

## How It Works

```text
OpenAI-compatible client
        |
        v
codex-sub-proxy
        |
        v
private ChatGPT/Codex Responses backend
```

The proxy:

- refreshes ChatGPT OAuth access tokens with `OPENAI_REFRESH_TOKEN`
- atomically persists rotated credentials when `OPENAI_TOKEN_FILE` is configured and coordinates refreshes through a cross-process lock
- authenticates callers with `PROXY_API_KEY`
- converts chat-completion requests into Responses payloads
- maps Chat Completions `web_search_options` to a Responses `web_search` tool
- translates chat function tools, tool calls, and tool results to and from Responses function calls
- relays Responses SSE for streaming `/v1/responses`
- translates upstream SSE into `chat.completion.chunk` events for streaming chat clients
- maps function definitions, calls, tool results, refusals, annotations, usage, and non-text output between the two APIs
- collapses upstream SSE into JSON for non-streaming clients
- preserves inline `input_file` content parts
- strips known unsupported upstream fields

Current upstream target:

```text
${CODEX_BASE_URL}${CODEX_RESPONSES_PATH}
```

Default:

```text
https://chatgpt.com/backend-api/codex/responses
```

## Configuration

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `HOST` | `0.0.0.0` | No | Bind address inside the container |
| `PORT` | `3000` | No | HTTP port inside the container |
| `PROXY_API_KEY` | unset | Strongly recommended | Bearer token required from proxy callers |
| `OPENAI_REFRESH_TOKEN` | unset | Yes | ChatGPT OAuth refresh token |
| `OPENAI_ACCESS_TOKEN` | unset | No | Optional initial access token |
| `OPENAI_EXPIRES_AT` | unset | No | Access-token expiry as Unix seconds or milliseconds |
| `OPENAI_CHATGPT_ACCOUNT_ID` | unset | Sometimes | Optional ChatGPT account/workspace id |
| `OPENAI_TOKEN_FILE` | unset | No | Atomic token-state file for restart-safe refresh-token rotation; Compose uses a persistent volume by default |
| `CODEX_BASE_URL` | `https://chatgpt.com/backend-api/codex` | No | Private Codex backend base URL |
| `CODEX_RESPONSES_PATH` | `/responses` | No | Private Codex Responses path |
| `CODEX_MODELS` | `gpt-5.5,gpt-5.5-pro,gpt-5.4,gpt-5.4-mini` | No | Comma-separated ids returned by `/v1/models` |
| `UPSTREAM_CONNECT_TIMEOUT_MS` | `10000` | No | Deadline for upstream headers |
| `UPSTREAM_RESPONSE_TIMEOUT_MS` | `120000` | No | Total deadline for non-streaming upstream responses |
| `UPSTREAM_IDLE_TIMEOUT_MS` | `30000` | No | Maximum pause between streaming chunks |
| `SHUTDOWN_GRACE_MS` | `30000` | No | Maximum stream/request drain time during shutdown |
| `HEADERS_TIMEOUT_MS` | `15000` | No | Incoming HTTP header deadline |
| `REQUEST_TIMEOUT_MS` | `30000` | No | Incoming request-body deadline |
| `KEEP_ALIVE_TIMEOUT_MS` | `5000` | No | Idle keep-alive timeout |
| `MAX_CONCURRENT_STREAMS` | `100` | No | Per-process downstream stream limit |
| `MAX_CONNECTIONS` | `1000` | No | Maximum simultaneous HTTP connections per process |
| `MAX_REQUEST_BYTES` | `1000000` | No | Maximum JSON request-body size |

The token file contains OAuth secrets and is created with mode `0600`. Mount its parent directory on persistent, access-controlled storage. File locking coordinates replicas only when they share that same filesystem; use a custom `TokenStore` implementation when deployments need a database or external secret manager.

## Examples

Set your proxy key first:

```sh
export PROXY_API_KEY=choose-a-long-random-local-key
```

### Models

```sh
curl -s http://localhost:3000/v1/models \
  -H "Authorization: Bearer ${PROXY_API_KEY}"
```

### Chat Completions

```sh
curl -s http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "messages": [
      { "role": "system", "content": "Answer tersely." },
      { "role": "user", "content": "Say the proxy works." }
    ]
  }'
```

### Streaming Chat Completions

```sh
curl -N http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Say the proxy works." }
    ]
  }'
```

### Responses

```sh
curl -s http://localhost:3000/v1/responses \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "instructions": "Answer tersely.",
    "input": "Say the proxy works."
  }'
```

### Streaming Responses

```sh
curl -N http://localhost:3000/v1/responses \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "stream": true,
    "input": "Say the proxy works."
  }'
```

## Web Search

Web search is a hosted upstream tool. The proxy does not search the web itself; it forwards the tool request to the private Codex Responses backend and relays the resulting response or SSE events.

Use Responses-style tools when your client supports `/v1/responses`:

```sh
curl -s http://localhost:3000/v1/responses \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "tools": [{ "type": "web_search" }],
    "tool_choice": "auto",
    "input": "Search the web for one current OpenAI headline and return the URL."
  }'
```

Chat-compatible clients can use `web_search_options`. The proxy converts this into a Responses `web_search` tool before forwarding the request:

```sh
curl -s http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "web_search_options": {
      "search_context_size": "medium"
    },
    "messages": [
      {
        "role": "user",
        "content": "Search the web for one current OpenAI headline and return the URL."
      }
    ]
  }'
```

When both `tools` and `web_search_options` are present on a chat request, explicit `tools` win and `web_search_options` is removed before forwarding.

## Function Tools and Rich Output

Chat function definitions are flattened into Responses function tools. Assistant `tool_calls` become `function_call` input items, and `tool` messages become `function_call_output` items. Responses function calls are mapped back to Chat `tool_calls` for both streaming and non-streaming requests.

Refusal text and URL annotations use the corresponding Chat message fields. Responses output types without a standard Chat Completions representation are preserved in the `response_output` extension field rather than silently discarded. Reasoning items are intentionally omitted because they are not model-visible Chat output.

When `stream_options.include_usage` is true, the proxy emits the standard final empty-choice usage chunk. Responses token counts are translated to Chat `prompt_tokens`, `completion_tokens`, and `total_tokens` names.

## Operations

Every response includes `X-Request-Id`; a valid caller-supplied ID is preserved. Logs are structured JSON and redact authorization, token, secret, API-key, body, and payload fields. Request paths use bounded route labels rather than raw unknown URLs.

`GET /metrics` requires the same bearer authentication as model routes and exposes request counts/latency, classified upstream outcomes/latency, and the active-stream gauge in Prometheus format.

`SIGTERM` and `SIGINT` stop new connections, close idle sockets, drain active work for `SHUTDOWN_GRACE_MS`, and then force-close remaining connections.

## Files

The proxy does not implement OpenAI's `/v1/files` upload/list/delete API. Those routes return `501`.

What works today is inline file content inside model requests:

- `/v1/responses` preserves `input_file` content parts.
- `/v1/chat/completions` maps `{ "type": "file", "file": { ... } }` chat parts to Responses `input_file` parts.
- Inline `file_data` data URLs work when the private backend accepts them.

Example:

```sh
curl -s http://localhost:3000/v1/responses \
  -H "Authorization: Bearer ${PROXY_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.5",
    "input": [
      {
        "role": "user",
        "content": [
          { "type": "input_text", "text": "Summarize this file." },
          {
            "type": "input_file",
            "filename": "notes.txt",
            "file_data": "data:text/plain;base64,aGVsbG8="
          }
        ]
      }
    ]
  }'
```

## Smoke Test

After the container is running:

```sh
ENV_FILE=.env ./scripts/smoke-test.sh
```

The smoke test checks:

- health
- caller authentication
- model listing
- chat completions
- Responses
- streaming chat completions
- streaming Responses

The smoke test calls the live private backend, so it requires valid credentials.

## Client Configuration

Point OpenAI-compatible clients at:

```sh
OPENAI_BASE_URL=http://codex-sub-proxy:3000/v1
OPENAI_API_BASE=http://codex-sub-proxy:3000/v1
OPENAI_API_KEY=${PROXY_API_KEY}
OPENAI_MODEL=gpt-5.5
```

Use `/v1/chat/completions` for older clients. Use `/v1/responses` when your client can send Responses-style payloads.

## Development

Use npm only when changing or testing the project locally:

The supported development runtime is pinned in `.node-version` and matches the production container exactly. Version managers such as `nodenv`, `asdf`, and `mise` can read this file directly.

```sh
npm install
npm test
npm run typecheck
npm run check
npm run build
npm start
```

Run the login helper without Docker:

```sh
npm run build
npm run login
```

Build a local development image:

```sh
docker build -t codex-sub-proxy:local .
docker run --rm \
  --name codex-sub-proxy-local \
  -p 3000:3000 \
  --env-file .env \
  codex-sub-proxy:local
```

The unit tests use Node's built-in test runner and do not call the real ChatGPT backend.

## Contributing

All changes go through short-lived feature branches and pull requests targeting `main`. Pull requests are squash-merged, so the PR title is the commit title that lands on `main`.

Use Conventional Commit PR titles:

```text
feat: add streaming option
fix: handle expired token refresh
docs: clarify Docker setup
```

The PR title is also the release signal used by release automation: `fix:` means patch, `feat:` means minor, and `!` or `BREAKING CHANGE:` means major. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the full workflow.

## CI And Publishing

GitHub Actions are defined in:

- [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)
- [`.github/workflows/codeql.yml`](./.github/workflows/codeql.yml)
- [`.github/workflows/dependency-review.yml`](./.github/workflows/dependency-review.yml)
- [`.github/workflows/pr-title.yml`](./.github/workflows/pr-title.yml)
- [`.github/workflows/release-from-tag.yml`](./.github/workflows/release-from-tag.yml)
- [`.github/workflows/release-please.yml`](./.github/workflows/release-please.yml)
- [`.github/workflows/security.yml`](./.github/workflows/security.yml)

On every push and pull request:

- verify whether the change is documentation-only
- install dependencies and run checks with the exact production Node version from `.node-version`
- build the Docker `test` target so tests also run on the same pinned Alpine image as production
- run type, lint, and formatting checks when code paths changed
- build the Docker image without pushing it when code paths changed

On pushes to `main` and pull requests targeting `main`:

- run CodeQL static analysis
- run dependency and container vulnerability checks

On pushes to `main`:

- build the Docker image
- push it to GitHub Container Registry
- publish `main`, `latest`, and `sha-<commit>` image tags

On feature-branch pushes:

- run verification
- do not publish persistent Docker images

On pull requests:

- validate the PR title against Conventional Commits
- Dependency Review blocks newly introduced vulnerable dependencies at moderate severity or higher.
- Docker builds run with `push: false`.

On a weekly schedule:

- Dependabot checks npm, Docker, and GitHub Actions updates.
- CodeQL re-runs static analysis.
- `npm audit` checks dependency advisories.
- Trivy scans the repository filesystem and Docker image, then uploads SARIF results to GitHub code scanning.

Version tags are published as matching image tags. For example, `v0.1.0` is published as:

```text
ghcr.io/tech-grandpa/codex-sub-proxy:v0.1.0
```

Tags matching `v*` also create a GitHub Release with generated release notes. Release PRs are managed by release-please from Conventional Commit history.

For protected branches, release-please works best with a `RELEASE_PLEASE_TOKEN` repository secret so release PRs trigger the same required checks as human-authored PRs.

## Troubleshooting

`401 Unauthorized`

- Set `PROXY_API_KEY` in the server environment.
- Send `Authorization: Bearer ${PROXY_API_KEY}` from the client.

`502 upstream_error`

- Re-run the login helper if credentials may be expired.
- Confirm `CODEX_RESPONSES_PATH=/responses`.
- Confirm the account has Codex access.
- Check whether ChatGPT changed the private backend route or request contract.

Docker cannot bind port `3000`

- Another process is already listening on that port.
- Stop it or map a different host port, for example `-p 3001:3000`.

## Security

- Never commit `.env` or real OAuth credentials.
- Treat `OPENAI_REFRESH_TOKEN` like a password.
- Keep this service on private networks.
- Set `PROXY_API_KEY` for every non-local deployment.
- Avoid logging prompts, completions, API keys, or OAuth tokens.

## License

Apache-2.0
