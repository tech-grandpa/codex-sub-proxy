import assert from "node:assert/strict";
import test from "node:test";

import { loadConfig, parseExpiresAt } from "../src/config.js";

test("parseExpiresAt accepts seconds and milliseconds and rejects invalid values", () => {
  assert.equal(parseExpiresAt("1778799721"), 1_778_799_721);
  assert.equal(parseExpiresAt("1778799721000"), 1_778_799_721);
  assert.equal(parseExpiresAt("12.9"), 12);

  for (const invalid of [undefined, "", "nope", "0", "-1", "Infinity"]) {
    assert.equal(parseExpiresAt(invalid), undefined);
  }
});

test("loadConfig applies defaults and trims optional credentials", () => {
  const config = loadConfig({
    PROXY_API_KEY: "  proxy-secret  ",
    OPENAI_REFRESH_TOKEN: "   ",
    OPENAI_ACCESS_TOKEN: " access-token ",
    CODEX_MODELS: " gpt-5.5, ,gpt-5.4-mini ",
  });

  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 3000);
  assert.equal(config.proxyApiKey, "proxy-secret");
  assert.equal(config.openaiRefreshToken, undefined);
  assert.equal(config.openaiAccessToken, "access-token");
  assert.deepEqual(config.codexModels, ["gpt-5.5", "gpt-5.4-mini"]);
});

test("loadConfig falls back to a model when CODEX_MODELS contains only whitespace", () => {
  const config = loadConfig({
    HOST: "127.0.0.1",
    PORT: "8080",
    CODEX_MODELS: " , ",
    CODEX_BASE_URL: "https://example.test/codex",
    CODEX_RESPONSES_PATH: "v1/responses",
  });

  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8080);
  assert.deepEqual(config.codexModels, ["gpt-5.5"]);
  assert.equal(config.codexBaseUrl, "https://example.test/codex");
  assert.equal(config.codexResponsesPath, "v1/responses");
});

test("loadConfig validates PORT before server startup", () => {
  assert.equal(loadConfig({ PORT: "0" }).port, 0);
  assert.equal(loadConfig({ PORT: "65535" }).port, 65_535);

  for (const port of ["", "3000.5", "-1", "65536", "not-a-port"]) {
    assert.throws(() => loadConfig({ PORT: port }), /PORT must be an integer/);
  }
});

test("loadConfig validates operational limits and exposes safe defaults", () => {
  const config = loadConfig({});
  assert.equal(config.upstreamConnectTimeoutMs, 10_000);
  assert.equal(config.upstreamResponseTimeoutMs, 120_000);
  assert.equal(config.upstreamIdleTimeoutMs, 30_000);
  assert.equal(config.maxConcurrentStreams, 100);
  assert.equal(config.maxConnections, 1_000);
  assert.equal(config.maxRequestBytes, 1_000_000);

  for (const [name, value] of [
    ["UPSTREAM_CONNECT_TIMEOUT_MS", "0"],
    ["UPSTREAM_RESPONSE_TIMEOUT_MS", "NaN"],
    ["MAX_CONCURRENT_STREAMS", "1.5"],
    ["MAX_CONNECTIONS", "0"],
    ["MAX_REQUEST_BYTES", "-1"],
  ]) {
    assert.throws(() => loadConfig({ [name]: value }), new RegExp(`${name} must be a positive integer`));
  }
});
