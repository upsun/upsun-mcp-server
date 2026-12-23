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

A read tool returns `Response.json(result)`. Only when its raw JSON (`*Raw()`, or
a direct request) has `_links` or fields to leave out, add `full: Schema.full()`
to the schema and return `Response.json(full ? result : lean(result))`. For an
enveloped list, pass `lean(result, { itemsKey: 'items' })` so the pagination
links survive.

A tool throws `ClientError` (`src/core/errorReporting.ts`) for an input error
that the caller can fix. Sentry gets every other error.

Output schemas run in shadow: no tool declares them to MCP yet. `TOOL_OUTPUTS`
in `src/core/outputSchemas.ts` maps a read tool to the spec operation whose
response it returns; `openApiZod.ts` builds the zod schema from
`src/core/outputSpec.json`. `ToolWrapper` checks each output and never changes
it. A violation (a result that a real `outputSchema` would reject) goes to
Sentry as a warning, once an hour per path; a drift (a key unknown to the spec)
goes to the logs and spans only. To add a tool:

1. Add its operation to `outputSpec.json`:
   `node scripts/extract-output-spec.mjs <spec.json> "GET /path"`. With no
   operation, the script refreshes the file from a new spec.
2. Add a `TOOL_OUTPUTS` row. Set `casing: 'camel'` when the result went through
   an SDK `FromJSON` (most `get()`/`info()`/`list()` calls), `snake` for raw JSON
   (`list-activity`, `*Raw()` calls). Use `pick` for a part of the response and
   `ownKeys` for keys the tool adds.
3. Run the e2e suite with `MCP_E2E_CHECK_OUTPUT_SCHEMAS=1`: only the real API
   proves the schema. The integration mock sends too few fields.

## Gotchas

- Write tools are off by default; only the `enable-write` header enables them.
- The Upsun SDK converts each response to its model, lists included: camelCase
  fields, `Date` values, and no field that the API spec does not define (`_links`
  on most models). Exception: a task of a deployment keeps its unknown fields,
  with their raw names. `list-activity` and the SDK's `*Raw()` calls read the
  raw JSON: snake_case, with `_links`.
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
