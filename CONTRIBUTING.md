# Contributing to @cavi-ai/api-client

Thanks for contributing. This package is the shared bridge between many agent
runtimes and the apps that consume them, so the bar is: **adding a provider or a
feature should be additive — a small module, not a fork.** This guide explains the
workflow, the boundary rules, and the checklists for the two most common
contributions (a new provider, a new feature).

Please follow the project [Code of Conduct](CODE_OF_CONDUCT.md) in issues, pull
requests, reviews, and discussions.

## Quick start

```sh
git clone https://git.cavi-ai.xyz/cavi-ai/cavi-api-client.git
cd cavi-api-client
pnpm install

pnpm test           # vitest run — guardrails + behavior (the only test command)
pnpm run coverage   # coverage report (text + html + lcov)
pnpm run build      # tsc → dist/
pnpm run lint:md    # markdownlint on published + contributor docs
pnpm run verify     # tests + build + lint:md + pack dry-run
pnpm exec tsc --noEmit # typecheck only
```

- **Node `>=20`.** Target ES2022, `strict` on.
- **pnpm `10.32.1`.** Corepack reads `packageManager` and installs from
  `pnpm-lock.yaml`.
- **There is no separate linter.** `tsc` under `strict` is the type gate.
- **ESM throughout.** Relative imports use the `.js` extension on `.ts` sources
  (`moduleResolution: "Bundler"`). Import `from "./foo.js"`, not `"./foo"`.
- **Husky hooks.** `pre-commit` runs `pnpm test`; `pre-push` runs
  `pnpm run verify`.

## The package boundary (read this first)

The boundary is enforced by tests, not honor system. Before you start, skim
[`src/__tests__/package-hardening.test.ts`](src/__tests__/package-hardening.test.ts) — it is the
authoritative contract. It fails the build on:

- Imports from app-local or retired host packages.
- API route literals (bare or URL-embedded) outside `*paths.ts` and
  `contracts/surfaces.ts`.
- Layout drift (reappearance of removed flat source layouts, non-allowlisted
  files at `src/` root, `tsconfig.json` `include` drifting from its allowlist).
- Product team-registry slugs baked into the package (registry data is
  runtime-supplied; `TEAM_REGISTRY_CONFIG.teams` ships empty).

**Update a hardening test only when the boundary intentionally changes**, and say
so explicitly in your PR.

### Dependency direction

```text
core → contracts
core/contracts → extensions/cavi
core/contracts → providers/hermes | providers/openclaw | providers/claude | providers/codex | providers/gemini | frameworks/react
```

Lower layers never import upward. Concretely:

- **`core/`** is provider-agnostic. No product knowledge, no `extensions/cavi/`,
  concrete `providers/`, or `frameworks/` imports. Universal concepts — the
  `RuntimeClient` contract, runs, run-stream events, transports — live here.
- **`contracts/`** owns global paths, surfaces, and the agnostic team manifest. No imports
  from `extensions/` or providers.
- **`extensions/cavi/`** owns CAVI-specific clients, extension contracts, adapters,
  domain DTOs, registry wrappers.
- **`core/gateway/providers/`** is the plugin boundary; `providers/hermes`,
  `providers/openclaw`, `providers/claude`, `providers/codex`, and
  `providers/gemini` are the built-in adapters (Claude, Codex, and Gemini are
  runtime-only — they implement `RuntimeClient`, not a gateway).
- **`frameworks/react/`** imports `core/gateway` and React only. New UI-framework
  bindings live as siblings under `frameworks/`.

The module map and package overview live in [`README.md`](README.md).

Gateway internals are grouped by owner folder under `src/core/gateway/`
(`client`, `agent`, `run`, `rpc`, `snapshots`, `resources`, `envelope`,
`portal`). `src/core/gateway/index.ts` is the only aggregate in that folder and
must re-export owner-folder indexes directly. New source should import from the
owner folder or from the canonical aggregate.

## Adding a provider

The whole point of the provider model is that you do **not** edit core to add a
provider. Every provider implements the universal `RuntimeProviderModule`;
`GatewayProviderModule` **extends** it for gateway-backed providers that also need
teams/kanban/workspace/operator surfaces. Runtime-only providers (like Claude /
Anthropic, Codex / OpenAI Responses, or Gemini / Google) implement
`RuntimeProviderModule` alone. Built-in wiring lives in
`src/providers/{hermes,openclaw,claude,codex,gemini}/provider-module.ts`;
third-party providers are passed as modules/registries by the host app.

Checklist:

1. **Implement the module.** At minimum `kind`, optional `aliases`, and the
   relevant `create*` factory. A gateway provider reuses `GatewayApiClient` with a
   surface name; a runtime-only provider implements `RuntimeClient` directly. Only
   override what genuinely differs (headers, auth scheme, endpoint map, default surface).

   ```ts
   import { GatewayApiClient } from "@cavi-ai/api-client";
   import { type GatewayProviderModule } from "@cavi-ai/api-client/core/gateway";

   // Gateway-backed provider (teams/kanban/workspace + runs):
   export const acmeProvider: GatewayProviderModule = {
     kind: "acme",
     aliases: ["acme-gateway"],
     createApiClient: (options) => new GatewayApiClient(options, "acme-api"),
   };
   // Runtime-only providers implement RuntimeProviderModule instead — no gateway
   // surfaces, just getRuntimeCapabilities + startRun (+ optional getRun/cancelRun/streamRun).
   ```

2. **Do not fork the engine.** The SSE parser, RPC protocol, retry semantics, and
   trace behavior are written once in `core`. A provider customizes headers,
   endpoint maps, factories, defaults, or maps a shared method to the provider's
   current transport (for example, OpenClaw run methods over WebSocket RPC) —
   nothing else.
3. **Routes go in path-owner files.** If your provider needs new routes, add them
   to `src/contracts/paths.ts` (or a surface contract), never inline.
4. **Keep extension plugins in extensions.** Provider modules must not import
   `src/extensions/**`. If a provider can run a product/plugin surface, expose
   that as an extension capability helper (for example
   `withCaviControlOperatorCapabilities`) and compose it in the consumer.
5. **Keep keys clean.** Keys are normalized (trimmed, lowercased); `generic`
   aliases `gateway`. Don't shadow built-in keys — duplicates throw by design.
6. **Test it.** Construct the client with a mocked `fetch`/`WebSocket` and assert
   the first request hits the right path with the right headers. Add a registry
   test if you add resolution behavior.

## Adding a feature

1. **Decide the layer.** Generic transport/data/runtime → `core/`. A route or
   global surface contract → `contracts/`. CAVI-specific shaping or routes →
   `extensions/cavi/`. Provider-only behavior → `providers/<name>/`.
2. **Don't duplicate a core type.** If `core` already models the concept (a run, a
   run-stream event), re-export and extend — never copy it downstream.
3. **Route every loader through degradation.** New data loaders use `withFallback`
   / `withMutationResult` with a mock and an expected-contract summary. Remember:
   401/403 and `unknown`-classified errors must still throw.
4. **Export from the right entry.** Add public API to `src/index.ts` and, if it
   belongs to a slice, the relevant subpath entry. Keep provider-specific names out
   of the provider-agnostic surface unless the provider module owns that name.

## Tests

- `pnpm test` runs the full suite (guardrails + behavior). It must pass before a PR
  merges.
- Test files are `*.test.ts(x)` under `src/__tests__/**`; they are excluded from
  the build. Production modules must not import test fixtures.
- For new public exports, add a smoke test that constructs the client/helper and
  verifies its contract (path + headers, or transform output).
- Run `pnpm run coverage` and try not to regress coverage on the surface you touch.

## Commits and pull requests

- Keep PRs focused. One provider, one feature, or one fix per PR.
- Describe **what** changed and **why**; if you touched a hardening test, explain
  the boundary change.
- Update [`CHANGELOG.md`](CHANGELOG.md) under `[Unreleased]` for any user-facing
  change.
- Make sure `pnpm test` and `pnpm run build` pass locally.

## Reporting issues

- Bugs and feature requests: <https://github.com/cavi-ai/cavi-api-client/issues>.
- Security vulnerabilities: **do not** open a public issue — see
  [`SECURITY.md`](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
