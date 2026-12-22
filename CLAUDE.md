# CLAUDE.md

Usage and setup are in [README.md](./README.md). The npm project is in
`upsun-mcp/`; its scripts are in [`package.json`](./upsun-mcp/package.json).
To release or deploy, follow [RELEASING.md](./RELEASING.md). Bump the version
only in a release PR.

## Adding a command

1. `src/command/<feature>.ts`: export `register<Feature>(adapter: McpAdapter)`,
   registering tools with `zod` schemas built from `Schema` in `helper.ts`.
2. Export it from `src/command/index.ts`.
3. Call it in the `UpsunMcpServer` constructor (`src/mcpUpsun.ts`).

Read tools add `full: Schema.full()` to the schema and return
`Response.json(full ? result : lean(result))`. For an enveloped list, pass
`lean(result, { itemsKey: 'items' })` so the pagination links survive.

A tool throws `ClientError` (`src/core/errorReporting.ts`) for an input error
that the caller can fix. Sentry gets every other error.

Output schemas run in shadow: `OUTPUT_SCHEMAS` in `src/core/outputSchemas.ts`
maps a tool to a schema of its JSON text, which no tool declares to MCP yet.
`ToolWrapper` checks each output and never changes it. A violation (a result
that a real `outputSchema` would reject) goes to Sentry as a warning, once an
hour per path; a drift (a key unknown to the spec) goes to the logs and spans
only. To add a tool, write its schema from the OpenAPI spec, with
`z.looseObject` and the shape that the tool really returns (camelCase for
`get()`, snake_case for `list()`). The shared read cases then fail on any
violation, in the e2e and integration suites.

## Gotchas

- Write tools are off by default; only the `enable-write` header enables them.
- The Upsun SDK's `list()` returns snake_case HAL; `info()`/`get()` return
  camelCase objects. The `.d.ts` types don't reflect this.
- HTTP is stateless and serves MCP 2026-07-28 and 2025-era clients: each
  request to `/mcp` gets a fresh `UpsunMcpServer`, so state can't persist
  between requests. The one exception: API-key `UpsunClient`s (and their access
  tokens) are cached in `mcpUpsun.ts`, keyed by a hash of the key.
- Forwarding an upstream 401 (`forwardUpstream401`) relies on JSON responses in
  `transport/http.ts`, which settle only after the tool completes. That's why
  2025-era requests bypass the SDK's legacy leg, which always streams.
- Bearer tokens are verified locally (ES256 or ES384 signature from the Auth JWKS,
  issuer, expiry, audience). In tests, sign them with `test/helpers/jwt.ts`
  and pass its verifier to `GatewayServer`; an unsigned JWT gets 401.
- Run the tests with `env -u PORT` if `PORT` is set in your shell: one
  config test expects the default port 3000.
- `npm run test:integration` runs the built server against the mock API in
  `test/integration/helpers/mockApi.ts`. Add a row to `CASES` in
  `test/shared/readTools.ts` (read tools, shared with the e2e suite) or
  `write.int.ts` (write tools) for a new tool.
  A known bug is an `it.failing` test, outside the shared `CASES` table. The mock must send every array and map
  field that the SDK's `FromJSON` reads (it calls `.map()` on them), or the
  tool fails.
- Coverage thresholds are in `jest.config.ts`; check with `npm run coverage:check`.
- ts-jest does not type-check the tests; `npm run typecheck:test` does, in CI.
