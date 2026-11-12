import { createHmac } from "node:crypto"
import { Resolver } from "node:dns/promises"
import { Database, schema } from "@parley/db"
import {
  type DatabaseUnavailable,
  type DnsRecord,
  isPageHost,
  PAGE_SUBDOMAIN_PROOF_PATH,
  pageSubdomainOf,
  sendingDomainOfPageHost,
  type TeamId,
} from "@parley/domain"
import { eq } from "drizzle-orm"
import { Config, Context, Effect, Layer, Option, Redacted, Ref } from "effect"
import type { SqlError } from "effect/sql"
import { PublicUrl } from "../config/public-url.ts"
import { safeFetch } from "../files/safe-fetch.ts"
import { classifySqlError } from "./sql-errors.ts"

/** Looks up a name's CNAME DNS records. Tests swap it so they never reach DNS. */
export const CnameLookup = Context.Reference<(name: string, signal: AbortSignal) => Promise<ReadonlyArray<string>>>(
  "@parley/core/CnameLookup",
  {
    defaultValue: () => async (name, signal) => {
      const resolver = new Resolver({ timeout: 2_000, tries: 2 })
      signal.addEventListener("abort", () => resolver.cancel())
      return resolver.resolveCname(name)
    },
  },
)

/**
 * Asks a page subdomain over HTTPS for its proof of a challenge, or undefined when it doesn't
 * answer. An answer reached through a redirect to another host doesn't count: one-click
 * unsubscribes are POSTs, which wouldn't follow it. Tests swap it so they never reach the network.
 */
export const PageProofRequest = Context.Reference<
  (host: string, challenge: string, signal: AbortSignal) => Promise<string | undefined>
>("@parley/core/PageProofRequest", {
  defaultValue: () => async (host, challenge, signal) => {
    const answer = await safeFetch(`https://${host}${PAGE_SUBDOMAIN_PROOF_PATH}?challenge=${challenge}`, signal, 1024)
    if (!answer || new URL(answer.url).host !== host) return undefined
    return new TextDecoder().decode(answer.bytes).trim()
  },
})

/** A challenge is random text of this shape; anything else gets no proof. */
const CHALLENGE = /^[A-Za-z0-9-]{16,64}$/

/** How long a page subdomain that answered is trusted to still answer, before an email asks again. */
const ANSWER_TTL_MS = 10 * 60_000

const dnsName = (name: string) => name.trim().toLowerCase().replace(/\.$/, "")

/**
 * Page subdomains: go.acme.com for the sending domain acme.com, where the pages and images its
 * emails link to are served, so every address in an email matches the sender's domain.
 *
 * The host serving Parley has to route the page subdomain here and hold its certificate.
 * PAGE_SUBDOMAIN_TARGET is the name the host gives for a team's CNAME to point at; unset, there
 * are no page subdomains and emails use the public address. A page subdomain counts as found only
 * when it answers over HTTPS with this server's proof, which shows its DNS, certificate and
 * routing all work. Process tier: the team is passed per call or read from the host.
 */
export class PageSubdomains extends Context.Service<
  PageSubdomains,
  {
    /** A sending domain's page subdomain DNS record, checked now. Undefined when there are no page subdomains. */
    readonly record: (domain: string) => Effect.Effect<DnsRecord | undefined>
    /**
     * A domain's DNS records as this server's settings have them now: its page subdomain's added,
     * not yet found, when they don't list one; pointed at the current target if that changed; and
     * left out when there are no page subdomains.
     */
    readonly listed: (domain: string, records: ReadonlyArray<DnsRecord>) => ReadonlyArray<DnsRecord>
    /**
     * Where the addresses in an email from the domain go: its page subdomain when that was found
     * and still answers, else null (the public address).
     */
    readonly origin: (domain: string, records: ReadonlyArray<DnsRecord>) => Effect.Effect<string | null>
    /**
     * What this server answers a page subdomain's proof request with: a value only it can produce
     * for that host and that challenge, so an old answer can't be replayed. Undefined for a
     * challenge that isn't one of ours.
     */
    readonly proof: (host: string, challenge: string) => string | undefined
    /**
     * `origin` while the page subdomain it names still answers, else null. For work that outlives
     * the moment an origin was chosen, such as a broadcast sent in batches.
     */
    readonly live: (origin: string | null | undefined) => Effect.Effect<string | null>
    /** Whether a request's host is a page subdomain rather than this server's own address. */
    readonly isPageHost: (host: string) => boolean
    /** The team whose sending domain a page host belongs to, or undefined when it's no team's. */
    readonly teamOf: (host: string) => Effect.Effect<TeamId | undefined, DatabaseUnavailable>
    /** `content` with its hosted images (D120) served from `origin`; unchanged when that's null. */
    readonly relocate: (content: string, origin: string | null | undefined) => string
  }
>()("@parley/core/PageSubdomains") {
  static readonly layer = Layer.effect(
    PageSubdomains,
    Effect.gen(function* () {
      const db = yield* Database
      const base = (yield* PublicUrl.pipe(Effect.orDie)).replace(/\/$/, "")
      const publicHost = new URL(base).host
      const secret = Redacted.value(yield* Config.Redacted("BETTER_AUTH_SECRET").pipe(Effect.orDie))
      const target = Option.filter(
        Option.map(yield* Config.option(Config.String("PAGE_SUBDOMAIN_TARGET")).pipe(Effect.orDie), dnsName),
        (name) => name !== "",
      )
      const answered = yield* Ref.make<ReadonlyMap<string, { readonly ok: boolean; readonly at: number }>>(new Map())
      const run = <A>(effect: Effect.Effect<A, SqlError.SqlError>) =>
        effect.pipe(Effect.catchTag("SqlError", classifySqlError))

      const proof = (host: string, challenge: string) =>
        CHALLENGE.test(challenge)
          ? createHmac("sha256", secret)
              .update(`parley-page-subdomain:${dnsName(host)}:${challenge}`)
              .digest("hex")
          : undefined

      /** Whether the page subdomain answers a fresh challenge with this server's proof right now. */
      const answers = (host: string) =>
        Effect.gen(function* () {
          const request = yield* PageProofRequest
          const challenge = crypto.randomUUID()
          const answer = yield* Effect.tryPromise((signal) => request(host, challenge, signal)).pipe(
            Effect.timeout("8 seconds"),
          )
          return answer !== undefined && answer === proof(host, challenge)
        }).pipe(
          Effect.orElseSucceed(() => false),
          Effect.tap((ok) => Ref.update(answered, (seen) => new Map(seen).set(host, { ok, at: Date.now() }))),
        )

      const pointsHere = (host: string, expected: string) =>
        Effect.gen(function* () {
          const lookup = yield* CnameLookup
          const names = yield* Effect.tryPromise((signal) => lookup(host, signal)).pipe(Effect.timeout("5 seconds"))
          return names.some((name) => dnsName(name) === expected)
        }).pipe(Effect.orElseSucceed(() => false))

      /** Whether the page subdomain answers, asked at most once every ANSWER_TTL_MS. */
      const stillAnswers = (host: string) =>
        Effect.gen(function* () {
          const last = (yield* Ref.get(answered)).get(host)
          const ok = last && Date.now() - last.at < ANSWER_TTL_MS ? last.ok : yield* answers(host)
          if (!ok) yield* Effect.logWarning(`page subdomain ${host} stopped answering: emails use the public address`)
          return ok
        })

      const recordOf = (domain: string, value: string, status: DnsRecord["status"]): DnsRecord => ({
        type: "CNAME",
        name: pageSubdomainOf(domain),
        value,
        priority: null,
        status,
      })

      return {
        record: (domain) =>
          Option.match(target, {
            onNone: () => Effect.succeed(undefined),
            onSome: (value) =>
              Effect.gen(function* () {
                const host = pageSubdomainOf(domain)
                if (yield* answers(host)) return recordOf(domain, value, "verified")
                // The team's part is done; the host has to add the name before it can answer.
                if (yield* pointsHere(host, value))
                  yield* Effect.logInfo(`page subdomain ${host} points here but isn't served yet: add it at the host`)
                return recordOf(domain, value, "pending")
              }),
          }),
        listed: (domain, records) => {
          const host = pageSubdomainOf(domain)
          return Option.match(target, {
            onNone: () => records.filter((record) => record.name !== host),
            onSome: (value) =>
              records.some((record) => record.name === host)
                ? records.map((record) =>
                    record.name === host && record.value !== value ? recordOf(domain, value, "pending") : record,
                  )
                : [...records, recordOf(domain, value, "pending")],
          })
        },
        origin: (domain, records) =>
          Effect.gen(function* () {
            if (Option.isNone(target)) return null
            const host = pageSubdomainOf(domain)
            const found = records.some(
              (record) => record.name === host && record.status === "verified" && record.value === target.value,
            )
            if (!found) return null
            return (yield* stillAnswers(host)) ? `https://${host}` : null
          }),
        live: (origin) =>
          Effect.gen(function* () {
            if (!origin || Option.isNone(target)) return null
            return (yield* stillAnswers(new URL(origin).host)) ? origin : null
          }),
        proof,
        isPageHost: (host) => isPageHost(host, publicHost),
        teamOf: (host) =>
          run(
            db.query((d) =>
              d
                .select({ teamId: schema.sendingDomains.teamId })
                .from(schema.sendingDomains)
                .where(eq(schema.sendingDomains.domain, sendingDomainOfPageHost(host))),
            ),
          ).pipe(Effect.map(([row]) => row?.teamId as TeamId | undefined)),
        relocate: (content, origin) => (origin ? content.replaceAll(`${base}/i/`, `${origin}/i/`) : content),
      }
    }),
  )
}
