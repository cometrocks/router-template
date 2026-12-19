# Integration-only GraphQL admission controls

This opt-in image adds per-router rate and concurrency limits **before GraphQL body aggregation and JSON parsing**. It is not an authentication mechanism or a universal HTTP/WAF layer. IAM's shared seven-operation QA quotas must remain enabled when QA is eventually activated.

The default `Dockerfile` and `router.yaml` are unchanged. Select `Dockerfile.integration` only for Comet's integration router after review/merge authorization. Never change the production service's build settings. The wrapper validates fixed project, environment name/ID, and router service IDs, rejects development-mode overrides, renders the runtime configuration, validates it using the pinned Router 2.7.0 binary, then executes the original `/init` supervisor. MCP and other runtime services retain their original startup path.

## Modes and explicit budgets

| Variable | Meaning |
| --- | --- |
| `COMET_ROUTER_INGRESS_MODE` | `off` (default), `observe`, or `enforce`; any other value fails startup. |
| `COMET_ROUTER_INGRESS_RATE_PER_SECOND` | Required only in enforce: native shared capacity for a one-second interval, canonical integer 1–10000. |
| `COMET_ROUTER_INGRESS_MAX_IN_FLIGHT` | Required only in enforce: native concurrency capacity, canonical integer 1–10000. |

These validation ceilings are not recommended deployment values or measured capacity. There are no default enforcement budgets. Each router process owns its limits; adding replicas multiplies aggregate capacity. The native interval budget is not a smooth global request distribution.

`off` and `observe` add no native limits. Both preserve the baseline YAML exactly with the observation option disabled. Sparse edge requests and latency percentiles do not establish instantaneous concurrency.

### Active-request observation

Set `COMET_ROUTER_OBSERVE_METRICS=1` only on the pinned integration router in
`observe` mode. The default is `0`. The option adds a Prometheus listener at
`127.0.0.1:19091/metrics` inside the router container. Keep this port off
ingress. Collect through an integration service shell pinned to a deployment
instance using `railway ssh --deployment-instance`. Run this inside the
container so the exporter response and labels stay there:

```sh
scrape=$(curl --fail --silent --max-time 2 http://127.0.0.1:19091/metrics) &&
  printf '%s\n' "$scrape" | awk -f /opt/comet/observation-metrics.awk
```

The filter emits the active count and, once available, the duration count and
sum. Treat an empty or failed read as a missing sample. Record deployment and
instance IDs, sample interval, gaps, and maximum sampled active requests for
each instance. Use the largest per-instance maximum in the budget review. Short
overlaps can fall between samples. Interpret that maximum alongside the request
rate, latency, controlled overlap test, and an explicit workload margin.
Remove the option before switching to `enforce`.

Do not pass secrets in these settings. Errors are fixed diagnostic labels, never environment/configuration dumps. `DEV_MODE` must be absent or empty. The pinned runtime hardcodes `/config/router_config.yaml`; `APOLLO_ROUTER_CONFIG_PATH` alone does not choose an alternate configuration. Arbitrary nested `APOLLO_ROUTER_*__*` variable names are not a substitute for the explicit configuration in this image.

## Startup diagnostics and configuration drift

Startup errors identify the failing check without echoing supplied values, paths, configuration contents or native validator output. Labels are stable; each has the `COMET_ROUTER_INGRESS_` prefix:

| Label suffix | Check / operator action |
| --- | --- |
| `ARGUMENTS_INVALID` | The image's renderer invocation must provide exactly the base and output paths. |
| `SCOPE_INVALID` | One or more fixed Railway project/environment/service identities are missing or different. Verify deployment identity against the reviewed pins. |
| `DEV_MODE_INVALID` | Remove the nonempty `DEV_MODE` override. |
| `MODE_INVALID` | Use exactly `off`, `observe` or `enforce`, or leave the setting unset. |
| `METRICS_MODE_INVALID` | Use `0` or omit the option. Use `1` only in `observe` mode. |
| `METRICS_BASE_CONFLICT` | Review the baseline telemetry layout before enabling observation. |
| `RATE_INVALID` | In enforce mode, supply a canonical integer within the documented rate range. |
| `CONCURRENCY_INVALID` | In enforce mode, supply a canonical integer within the documented concurrency range. |
| `BASE_UNREADABLE` | The repository-controlled base must be a readable regular file and its policy check must complete. |
| `BASE_CONFLICT` | The base already contains `traffic_shaping`; review the baseline and renderer together before deployment. |
| `RENDER_FAILED` | Configuration staging or atomic publication failed; check the image filesystem and destination permissions without dumping configuration. |
| `NATIVE_VALIDATION_FAILED` | The rendered configuration failed native Router validation; reproduce using the reviewed configuration without secrets before deployment. |

The identity and baseline checks apply in **every mode, including off**. If the Railway integration environment or service is recreated and its ID changes, switching to off does not bypass the identity pin. Restore the original `Dockerfile` build selection for rollback, or review and update the pins to the verified replacement integration identities. Never weaken or remove the scope checks to recover a deployment.

Future changes adding `traffic_shaping` to the shared `router.yaml` also make this integration image fail closed in all modes. Coordinate such changes with the renderer; do not append a second policy. Keep this warning in the integration documentation rather than modifying the shared baseline just for this wrapper.

## Scope and residual risk

Router 2.7 applies these controls to its configured GraphQL GET/POST route and returns HTTP 503 with `RATE_LIMITED` or `CONCURRENCY_LIMITED` under saturation. Malformed JSON on that route consumes admission capacity before parsing. Native timeout/body/complexity settings remain unchanged.

Unknown routes, CORS preflights, health/plugin endpoints, TCP connections and HTTP header reception are outside this plugin limiter. Routing/decompression/telemetry middleware also sits outside it. These controls are not edge bandwidth protection, a total listener-connection cap, tenant fairness, or a guarantee that disconnected downstream work is cancelled. Direct IAM requires its separate pre-parser guard. Keep QA disabled until the scoped protection and remaining rollout checks have been explicitly accepted and verified.

## Rollout

1. Run renderer tests and pinned-binary tests, review both router and IAM changes, then merge through the normal process. Default-image behavior remains unchanged even if the main branch triggers an existing build.
2. With QA disabled, set only the integration router's build Dockerfile to `Dockerfile.integration`. Verify immutable revision, hosting IDs, and successful deployment. Start with `observe`; do not install a runner credential as part of this step.
3. Collect a named observation window covering normal Dashboard and internal/helper traffic. Document sample coverage, expected parallel QA workload, selected headroom and the remaining uncertainty. Review explicit numeric rate/concurrency budgets alongside IAM budgets.
4. Enable `enforce` only after that review. Check effective rendered configuration and native validation, then verify ordinary requests and local negative-test evidence. Do not flood a live deployment to prove rejection.
5. Only after both paths' enforcement and compatibility checks pass may the separate QA provisioning/activation workflow continue.

Rollback: leave QA disabled, restore router mode `off` while the identity and baseline checks still pass, or restore the original `Dockerfile` build selection, and verify the resulting deployment. Off cannot recover from identity drift or a baseline policy conflict; use the original image path or a reviewed correction as described above. Do not change production, remove shared IAM auth quotas, delete a brand, or delete/disconnect/reconfigure its parent store or commerce connection.

## Validation

Run `node --test tests/ingress.test.mjs`. Set `ROUTER_TEST_BINARY` to a verified Router 2.7.0 executable and `REQUIRE_ROUTER_INTEGRATION=1` to require native tests rather than allow a local skip. Tests use synthetic schema/services only. Never supply GraphOS credentials for local tests. Tests verify base-file preservation, strict scope/settings, atomic rendering, native schema acceptance and observable admission behavior. CI additionally builds the integration image and tests the actual wrapper; a stopped local Docker daemon is not started by these tests.

Verified upstream boundaries: [router plugin wrapping](https://github.com/apollographql/router/blob/v2.7.0/apollo-router/src/services/router/service.rs#L892), [body aggregation](https://github.com/apollographql/router/blob/v2.7.0/apollo-router/src/services/router/service.rs#L742), [native load shedding](https://github.com/apollographql/router/blob/v2.7.0/apollo-router/src/plugins/traffic_shaping/mod.rs#L264).

## Private transport for integration storefront services

The pinned integration router accepts `COMET_ROUTER_PRIVATE_SUBGRAPHS=1` to send GraphQL calls to middleware, organizations and products-catalog through [Railway private networking](https://docs.railway.com/networking/private-networking). This affects every operation for those subgraphs on integration. Each uses its fixed service DNS name, port 8080 and path `/graphql`. The external router address, authentication, rate limits, concurrency controls and other subgraphs keep their existing configuration.

Before enabling, check each service identity, port and path against the current integration deployment. From the router container verify that each private endpoint answers an anonymous `query { __typename }` with HTTP 200 and a Query result. After deployment verify a real storefront route and LIVE catalogue, check GraphQL errors and compare router duration and downstream HTTP traffic. A GraphQL error can arrive with HTTP 200.

Unset the flag or set it to `0` and redeploy to restore GraphOS routing. There is no automatic public retry. Other values stop startup with `PRIVATE_SUBGRAPHS_INVALID`. A conflicting URL override in the baseline stops activation with `SUBGRAPH_BASE_CONFLICT`. These errors use the same diagnostic prefix as the other checks.
