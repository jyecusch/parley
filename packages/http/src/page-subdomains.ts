import { PageSubdomains } from "@parley/core"
import { type DatabaseUnavailable, PAGE_SUBDOMAIN_PROOF_PATH, type TeamId } from "@parley/domain"
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"

/**
 * Whose records a request may be answered from. On a sending domain's page subdomain, only that
 * domain's team: one team's domain never serves another team's link or image. "any" is the
 * server's own address, and also a page host that is no team's any more: emails already sent
 * carry its addresses, and a signed link must keep working after its sending domain is removed.
 */
export const pageScopeOf = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<TeamId | "any", DatabaseUnavailable, PageSubdomains> =>
  Effect.gen(function* () {
    const pages = yield* PageSubdomains
    const host = request.headers.host ?? ""
    if (!pages.isPageHost(host)) return "any"
    return (yield* pages.teamOf(host)) ?? "any"
  })

/** The team a scope limits a read to, if it limits it. */
export const teamOfScope = (scope: TeamId | "any"): TeamId | undefined => (scope === "any" ? undefined : scope)

/**
 * A page subdomain's proof: a value only this server can produce for the host it was asked on and
 * the challenge it was sent.
 * Parley requests it over HTTPS to check that a page subdomain's DNS, certificate and routing all
 * lead here before any email uses it.
 */
export const PageSubdomainRoutesLive = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const pages = yield* PageSubdomains
    yield* router.add("GET", PAGE_SUBDOMAIN_PROOF_PATH, (request) => {
      const host = request.headers.host ?? ""
      const challenge = new URL(request.url, "http://parley").searchParams.get("challenge") ?? ""
      const proof = pages.isPageHost(host) ? pages.proof(host, challenge) : undefined
      return Effect.succeed(
        proof
          ? HttpServerResponse.text(proof, { headers: { "cache-control": "no-store" } })
          : HttpServerResponse.text("Not found", { status: 404 }),
      )
    })
  }),
)
