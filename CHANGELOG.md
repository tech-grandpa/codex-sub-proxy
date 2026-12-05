# Changelog

## [0.3.0](https://github.com/tech-grandpa/codex-sub-proxy/compare/v0.2.1...v0.3.0) (2026-12-05)


### Features

* harden proxy runtime and compatibility ([#32](https://github.com/tech-grandpa/codex-sub-proxy/issues/32)) ([7abbc15](https://github.com/tech-grandpa/codex-sub-proxy/commit/7abbc150205f2090cdf0c2ac8173efe26d6d89cd))

### ⚠ Upgrade notes

Docker image users need no action: the image ships the required runtime. If you run the proxy from source (for example on a shared host), check the following before updating:

* **Node.js is now pinned to exactly 26.14.0** (previously `>=22`). `.npmrc` sets `engine-strict=true`, so `npm ci` / `npm install` fail on any other version. Install Node 26.14.0 side by side with a version manager that reads `.node-version` (`nodenv`, `asdf`, `mise`, `nvm`, `fnm`) instead of changing the system Node.
* **`@types/node` moves from 22.x to 26.x**, and **Biome 2.6** is a new dev dependency.
* **Stricter request and upstream validation:** chat message `content` must be a string, an array, or `null` (otherwise `400`); malformed or truncated upstream responses fail with `502 upstream_protocol_error`; upstream HTTP failures use specific error types (`upstream_unavailable`, `upstream_rejected`, `upstream_auth_error`, `upstream_rate_limited`); unexpected internal errors return a generic message.
* **New timeout and limit defaults** apply (stream idle timeout 30 s, non-streaming response deadline 120 s, 100 concurrent streams per process). Set `OPENAI_TOKEN_FILE` to persist rotated refresh tokens; Docker Compose does this by default.

See the [Upgrading](https://github.com/tech-grandpa/codex-sub-proxy#upgrading) section of the README for details.

## [0.2.1](https://github.com/tech-grandpa/codex-sub-proxy/compare/v0.2.0...v0.2.1) (2026-10-22)


### Bug Fixes

* **chat:** translate chat-only request fields instead of forwarding them ([#26](https://github.com/tech-grandpa/codex-sub-proxy/issues/26)) ([168b31a](https://github.com/tech-grandpa/codex-sub-proxy/commit/168b31a75accdbd63eca9fe227a97aa822f930e6))
* **docker:** upgrade Alpine packages to patch zlib CVE-2026-85091 ([#27](https://github.com/tech-grandpa/codex-sub-proxy/issues/27)) ([25c3609](https://github.com/tech-grandpa/codex-sub-proxy/commit/25c36097e04d3372654731cde59197faf2ad6b6e))

## [0.2.0](https://github.com/tech-grandpa/codex-sub-proxy/compare/v0.1.1...v0.2.0) (2026-05-16)


### Features

* add chat web search options mapping ([b9b0d6a](https://github.com/tech-grandpa/codex-sub-proxy/commit/b9b0d6a5b4dd714f1ed478216ad4182a60bd6176))

## [0.1.1](https://github.com/tech-grandpa/codex-sub-proxy/compare/v0.1.0...v0.1.1) (2026-05-15)


### Bug Fixes

* prune npm from runtime image ([#5](https://github.com/tech-grandpa/codex-sub-proxy/issues/5)) ([4a092a4](https://github.com/tech-grandpa/codex-sub-proxy/commit/4a092a48adeb95922eb659f2eb6ea40b7bcc1c8d))
