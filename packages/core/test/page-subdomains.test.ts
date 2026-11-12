import { describe, expect, it } from "@effect/vitest"
import type { TeamId } from "@parley/domain"
import { ConfigProvider, Effect, Layer } from "effect"
import {
  CnameLookup,
  CoreLive,
  Mailer,
  PageProofRequest,
  PageSubdomains,
  type Principal,
  PublicUrl,
  implementations as run,
} from "../src/index.ts"
import { Sending } from "../src/services/sending.ts"
import { Fixture } from "./fixture.ts"

const unique = () => crypto.randomUUID().slice(0, 8)
const TARGET = "0123abcd.cname.test.suga.example"

/** The server as its host configures it: with a name for page subdomains to point at. */
const WithPageSubdomains = CoreLive.pipe(
  Layer.provide(
    ConfigProvider.layer(ConfigProvider.fromUnknown({ ...process.env, PAGE_SUBDOMAIN_TARGET: `${TARGET}.` })),
  ),
)

/**
 * The outside world, in place of DNS and HTTPS: the hosts whose CNAME points at the target, and
 * the hosts the server's host routes here (which answer with whatever proof the server gives).
 */
const outside = () => {
  const pointing = new Set<string>()
  const served = new Set<string>()
  let proofOf = (_host: string, _challenge: string): string | undefined => undefined
  return {
    pointing,
    served,
    answerWith: (proof: (host: string, challenge: string) => string | undefined) => {
      proofOf = proof
    },
    provide: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(CnameLookup, async (name) => (pointing.has(name) ? [`${TARGET}.`] : [])),
        Effect.provideService(PageProofRequest, async (host, challenge) =>
          served.has(host) ? proofOf(host, challenge) : undefined,
        ),
      ),
  }
}

const setUpSender = (owner: Principal, teamId: TeamId, domain: string) =>
  run["senders.create"](owner, {
    teamId,
    name: "Acme News",
    address: `news@${domain}` as never,
    legalName: "Acme Pty Ltd",
    postalAddress: "1 Market St, Sydney NSW 2000",
  })

describe("page subdomains", () => {
  it.effect(
    "lists the DNS record, and counts it found only once the page subdomain answers with this server's proof",
    () => {
      const world = outside()
      return Effect.gen(function* () {
        const f = yield* Fixture
        const pages = yield* PageSubdomains
        world.answerWith(pages.proof)
        const domain = `send-${unique()}.example.com`
        const host = `go.${domain}`
        const record = { type: "CNAME", name: host, value: TARGET, priority: null }

        const added = yield* run["sendingDomains.create"](f.jane, { teamId: f.acme, domain: domain as never })
        expect(added.records).toContainEqual({ ...record, status: "pending" })

        // The team's CNAME alone isn't enough: the host has to route the name here too.
        world.pointing.add(host)
        const pointed = yield* run["sendingDomains.verify"](f.jane, { teamId: f.acme, sendingDomainId: added.id })
        expect(pointed.records).toContainEqual({ ...record, status: "pending" })

        // Something else answering there doesn't count.
        world.served.add(host)
        world.answerWith(() => "someone else's server")
        const wrong = yield* run["sendingDomains.verify"](f.jane, { teamId: f.acme, sendingDomainId: added.id })
        expect(wrong.records).toContainEqual({ ...record, status: "pending" })

        world.answerWith(pages.proof)
        const found = yield* run["sendingDomains.verify"](f.jane, { teamId: f.acme, sendingDomainId: added.id })
        expect(found.records).toContainEqual({ ...record, status: "verified" })
        expect(found.records.filter((entry) => entry.name === host)).toHaveLength(1)
        expect(yield* run["sendingDomains.list"](f.jane, { teamId: f.acme })).toContainEqual(
          expect.objectContaining({ id: added.id, records: found.records }),
        )
      }).pipe(world.provide, Effect.provide(WithPageSubdomains))
    },
  )

  it.effect(
    "puts an email's addresses on the page subdomain while it answers, and on the public address otherwise",
    () => {
      const world = outside()
      return Effect.gen(function* () {
        const f = yield* Fixture
        const pages = yield* PageSubdomains
        const mailer = yield* Mailer
        const sending = yield* Sending
        world.answerWith(pages.proof)
        const base = (yield* PublicUrl).replace(/\/$/, "")
        const domain = `send-${unique()}.example.com`
        const host = `go.${domain}`
        const added = yield* run["sendingDomains.create"](f.jane, { teamId: f.acme, domain: domain as never })
        yield* setUpSender(f.jane, f.acme, domain)
        const broadcast = yield* run["broadcasts.create"](f.sam, { teamId: f.acme, name: "October update" })
        const testSend = Effect.gen(function* () {
          yield* run["broadcasts.testSend"](f.sam, { teamId: f.acme, broadcastId: broadcast.id })
          const sent = (yield* mailer.outbox).at(-1)
          return { oneClick: sent?.headers?.["List-Unsubscribe"] ?? "", text: sent?.text ?? "" }
        })

        // Not found yet: everything stays on the public address.
        const before = yield* testSend
        expect(before.oneClick.startsWith(`<${base}/api/unsubscribe/`)).toBe(true)
        expect(before.text).toContain(`${base}/unsubscribe/`)
        expect((yield* sending.sendAsForTeam(f.acme, null))?.pageOrigin).toBeNull()

        world.served.add(host)
        yield* run["sendingDomains.verify"](f.jane, { teamId: f.acme, sendingDomainId: added.id })
        const on = yield* testSend
        expect(on.oneClick.startsWith(`<https://${host}/api/unsubscribe/`)).toBe(true)
        expect(on.text).toContain(`https://${host}/unsubscribe/`)
        expect(on.text).not.toContain(base)
        // A form's confirmation email goes out as the same sender, so its link moves too.
        expect((yield* sending.sendAsForTeam(f.acme, null))?.pageOrigin).toBe(`https://${host}`)
        // Hosted images move with the links; other addresses are left alone.
        expect(pages.relocate(`<img src="${base}/i/abc"> <a href="${base}/f/1">`, `https://${host}`)).toBe(
          `<img src="https://${host}/i/abc"> <a href="${base}/f/1">`,
        )

        // It stops answering (say, the CNAME was removed): the next check sends emails back to the public address.
        world.served.delete(host)
        yield* run["sendingDomains.verify"](f.jane, { teamId: f.acme, sendingDomainId: added.id })
        const after = yield* testSend
        expect(after.oneClick.startsWith(`<${base}/api/unsubscribe/`)).toBe(true)
      }).pipe(world.provide, Effect.provide(WithPageSubdomains))
    },
  )

  it.effect("without a target from the host, sending domains have no page subdomain", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const pages = yield* PageSubdomains
      const domain = `send-${unique()}.example.com`
      const added = yield* run["sendingDomains.create"](f.jane, { teamId: f.acme, domain: domain as never })
      expect(added.records.some((entry) => entry.name === `go.${domain}`)).toBe(false)
      expect(
        yield* pages.origin(domain, [
          { type: "CNAME", name: `go.${domain}`, value: TARGET, priority: null, status: "verified" },
        ]),
      ).toBeNull()
    }).pipe(
      Effect.provide(
        CoreLive.pipe(
          Layer.provide(
            ConfigProvider.layer(ConfigProvider.fromUnknown({ ...process.env, PAGE_SUBDOMAIN_TARGET: undefined })),
          ),
        ),
      ),
    ),
  )

  it.effect("knows which team a page host belongs to", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const pages = yield* PageSubdomains
      const domain = `send-${unique()}.example.com`
      yield* run["sendingDomains.create"](f.jane, { teamId: f.acme, domain: domain as never })
      expect(pages.isPageHost(`go.${domain}`)).toBe(true)
      expect(pages.isPageHost(new URL(yield* PublicUrl).host)).toBe(false)
      expect(yield* pages.teamOf(`GO.${domain}:443`)).toBe(f.acme)
      expect(yield* pages.teamOf(`go.nobody-${unique()}.example.com`)).toBeUndefined()
    }).pipe(Effect.provide(CoreLive)),
  )
})
