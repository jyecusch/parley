import { describe, expect, it } from "@effect/vitest"
import { parseCsv, toCsv } from "@parley/domain"
import { Effect, Result } from "effect"
import { CoreLive, ImportRunner, implementations as run } from "../src/index.ts"
import { Fixture } from "./fixture.ts"

describe("CSV", () => {
  it("parses quotes, commas and line breaks, and escapes formulas on the way out", () => {
    expect(Result.getOrThrow(parseCsv('﻿name,note\r\n"Lopez, Ana","said ""hi""\nthen left"\r\n\r\n'))).toEqual([
      ["name", "note"],
      ["Lopez, Ana", 'said "hi"\nthen left'],
    ])
    expect(toCsv([["=SUM(A1)", "plain", "a,b"]])).toBe(`'=SUM(A1),plain,"a,b"\r\n`)
  })

  it("keeps a quote mark inside a cell as text, without losing the rows after it", () => {
    expect(
      Result.getOrThrow(parseCsv('name,city\r\nAcme 5" Pipes,Perth\n"Big" Bob,Hobart\rBeta, "Sydney, NSW"\n')),
    ).toEqual([
      ["name", "city"],
      ['Acme 5" Pipes', "Perth"],
      ['"Big" Bob', "Hobart"],
      ["Beta", "Sydney, NSW"],
    ])
  })

  it.effect("reads cells that identify a record or person exactly as written", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const field = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "'+Score",
        type: "number",
      })
      const csv = "Email,First name,'+Score,Owner\n'+ana@helio.co,Quoted,'-1,'+Pat\n+ana@helio.co,Plain,2,+Pat\n"
      const file = {
        teamId: f.acme,
        csv,
        mapping: { Email: "email", "First name": "firstName", "'+Score": `custom:${field.id}`, Owner: "owner" },
        owners: { "'+Pat": f.jane.userId, "+Pat": null },
      }
      const contacts = Effect.map(run["contacts.list"](f.jane, { teamId: f.acme }), ({ items }) =>
        [...items].sort((a, b) => a.displayName.localeCompare(b.displayName)),
      )
      const expected = [
        { firstName: "Plain", emails: [{ address: "+ana@helio.co" }], custom: { [field.id]: 2 }, ownerId: null },
        {
          firstName: "Quoted",
          emails: [{ address: "'+ana@helio.co" }],
          custom: { [field.id]: -1 },
          ownerId: f.jane.userId,
        },
      ]
      expect(yield* run["contacts.import"](f.jane, file)).toMatchObject({ created: 2, failed: [], warnings: [] })
      expect(yield* contacts).toMatchObject(expected)

      // In the background the file is written out again in parts, and each row finds its own contact.
      const started = yield* run["imports.start"](f.jane, { ...file, recordType: "contact" })
      yield* (yield* ImportRunner).drain
      const finished = yield* run["imports.get"](f.jane, { teamId: f.acme, importId: started.id })
      expect(finished).toMatchObject({ status: "finished", created: 0, updated: 2, failed: [], warnings: [] })
      expect(yield* contacts).toMatchObject(expected)
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("keeps custom email values, and values set on every row, exactly as written", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const field = (name: string, type: "email" | "single-select" | "multi-select") =>
        run["fields.create"](f.jane, {
          teamId: f.acme,
          recordType: "contact",
          name,
          type,
          ...(type === "email" ? {} : { options: [{ id: "one", label: "+1" }] }),
        })
      const billing = yield* field("Billing email", "email")
      const guest = yield* field("Guest", "single-select")
      const guests = yield* field("Guests", "multi-select")
      const csv = "First name,Billing email\nAna,+ana@helio.co\nBen,'+ana@helio.co\n"
      yield* run["contacts.import"](f.jane, { teamId: f.acme, csv })
      const { items } = yield* run["contacts.list"](f.jane, { teamId: f.acme })
      expect(items.map((contact) => [contact.firstName, contact.custom[billing.id]]).sort()).toEqual([
        ["Ana", "+ana@helio.co"],
        ["Ben", "'+ana@helio.co"],
      ])

      // The guard is only ever in a file: a label given as a value to set must be the option's own.
      for (const { id } of [guest, guests]) {
        const refused = run["contacts.import"](f.jane, { teamId: f.acme, csv, set: { [`custom:${id}`]: "'+1" } })
        expect(yield* Effect.flip(refused)).toMatchObject({
          _tag: "InputRejected",
          problems: [{ field: `set.custom:${id}` }],
        })
      }
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("reads text with its own quote mark before a plus as if export had added it", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      for (const firstName of ["+Ana", "'+Ana"]) {
        yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName })
      }
      const { csv } = yield* run["contacts.export"](f.jane, { teamId: f.acme })
      yield* run["contacts.import"](f.bob, { teamId: f.globex, csv })
      const { items } = yield* run["contacts.list"](f.bob, { teamId: f.globex })
      expect(items.map((contact) => contact.firstName)).toEqual(["+Ana", "+Ana"])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("keeps web addresses exactly as written", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const docs = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "company",
        name: "Docs",
        type: "url",
      })
      const csv = "Name,Website,Docs\nHelio,'+user@example.com,'+docs@example.com\n"
      const result = yield* run["companies.import"](f.jane, { teamId: f.acme, csv })
      expect(result).toMatchObject({ created: 1, warnings: [] })
      const { items } = yield* run["companies.list"](f.jane, { teamId: f.acme })
      expect(items).toMatchObject([
        { website: "https://'+user@example.com", custom: { [docs.id]: "https://'+docs@example.com" } },
      ])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("matches a select label that starts with a quote mark, separators included", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const guest = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Guest",
        type: "single-select",
        options: [
          { id: "plain", label: "+1|VIP" },
          { id: "quoted", label: "'+1|VIP" },
          { id: "guarded", label: "+2; VIP" },
        ],
      })
      const csv = "First name,Guest\nAna,+1|VIP\nBen,'+1|VIP\nCy,'+2; VIP\n"
      const result = yield* run["contacts.import"](f.jane, { teamId: f.acme, csv })
      expect(result).toMatchObject({ created: 3, warnings: [] })
      const { items } = yield* run["contacts.list"](f.jane, { teamId: f.acme })
      expect(items.map((contact) => [contact.firstName, contact.custom[guest.id]]).sort()).toEqual([
        ["Ana", "plain"],
        ["Ben", "quoted"],
        ["Cy", "guarded"],
      ])

      // Two columns can make up one label.
      const pair = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Pair",
        type: "single-select",
        options: [
          { id: "plain", label: "+1; VIP" },
          { id: "quoted", label: "'+1; VIP" },
          { id: "guarded", label: "+2; VIP" },
        ],
      })
      const split = yield* run["contacts.import"](f.jane, {
        teamId: f.acme,
        csv: "First name,A,B\nDi,+1,VIP\nEd,'+1,VIP\nFi,'+2,VIP\n",
        mapping: { "First name": "firstName", A: `custom:${pair.id}`, B: `custom:${pair.id}` },
      })
      expect(split).toMatchObject({ created: 3, warnings: [] })
      const after = yield* run["contacts.list"](f.jane, { teamId: f.acme })
      const pairs = after.items.flatMap((contact) =>
        contact.custom[pair.id] === undefined ? [] : [[contact.firstName, contact.custom[pair.id]]],
      )
      expect(pairs.sort()).toEqual([
        ["Di", "plain"],
        ["Ed", "quoted"],
        ["Fi", "guarded"],
      ])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("takes the formula guards off its own export: phones, numbers, text and options", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const original = {
        firstName: "=Ana",
        lastName: "O'Neil",
        emails: [{ address: "ana@helio.co" as never }],
        phones: [{ number: "+61400812337" as never }],
      }
      const fieldIn = (principal: typeof f.jane, teamId: typeof f.acme) =>
        run["fields.create"](principal, { teamId, recordType: "contact", name: "Score", type: "number" })
      const score = yield* fieldIn(f.jane, f.acme)
      const theirScore = yield* fieldIn(f.bob, f.globex)
      const guests = [
        { id: "one", label: "+1" },
        { id: "quoted", label: "'+2" },
      ]
      const optionsIn = (principal: typeof f.jane, teamId: typeof f.acme) =>
        run["fields.create"](principal, {
          teamId,
          recordType: "contact",
          name: "Guests",
          type: "multi-select",
          options: guests,
        })
      const guestsField = yield* optionsIn(f.jane, f.acme)
      const theirGuests = yield* optionsIn(f.bob, f.globex)
      yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        ...original,
        custom: { [score.id]: -5, [guestsField.id]: ["one", "quoted"] },
      })
      const { csv } = yield* run["contacts.export"](f.jane, { teamId: f.acme })
      expect(csv).toContain("'=Ana")
      expect(csv).toContain("'+61400812337")

      const result = yield* run["contacts.import"](f.bob, { teamId: f.globex, csv })
      expect(result).toMatchObject({ created: 1, failed: [], warnings: [] })
      const { items } = yield* run["contacts.list"](f.bob, { teamId: f.globex })
      expect(items).toMatchObject([
        { ...original, custom: { [theirScore.id]: -5, [theirGuests.id]: ["one", "quoted"] } },
      ])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("refuses a file with a quoted cell that never ends, and imports nothing", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const csv = 'First name,Email\n"Ana,ana@helio.co\nBen,ben@kumo.jp\n'
      const mapping = { "First name": "firstName", Email: "email" }
      const rejection = { _tag: "InputRejected", problems: [{ field: "csv", problem: "invalid-format" }] }
      expect(yield* Effect.flip(run["contacts.import"](f.jane, { teamId: f.acme, csv }))).toMatchObject(rejection)
      expect(
        yield* Effect.flip(run["imports.start"](f.jane, { teamId: f.acme, recordType: "contact", csv, mapping })),
      ).toMatchObject(rejection)
      const contacts = yield* run["contacts.export"](f.jane, { teamId: f.acme })
      expect(contacts.count).toBe(0)
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("imports contacts: creates, updates by email, affiliates by company, reports bad rows and values", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const plan = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Plan",
        type: "single-select",
        options: [
          { id: "free", label: "Free" },
          { id: "pro", label: "Pro" },
        ],
      })
      const existing = yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        firstName: "Ana",
        emails: [{ address: "ana@helio.co" as never }],
      })
      const csv = [
        "First name,Last name,Email,Company,Title,Plan",
        "Ana,Lopez,ana@helio.co,Helio,CTO,Pro",
        "Ben,Ng,ben@kumo.jp,Kumo,,free",
        "Cy,,not-an-email,,,",
        "Di,,di@kumo.jp,,,Enterprise",
      ].join("\n")
      const result = yield* run["contacts.import"](f.jane, { teamId: f.acme, csv })
      // A bad email still skips the row; a value a field can't take is left out, with a warning (D126).
      expect(result.created).toBe(2)
      expect(result.updated).toBe(1)
      expect(result.failed.map((failure) => failure.line)).toEqual([4])
      expect(result.warnings.map((warning) => [warning.line, warning.problems[0]?.field])).toEqual([
        [5, `custom.${plan.id}`],
      ])

      const ana = yield* run["contacts.get"](f.jane, { teamId: f.acme, contactId: existing.id })
      expect(ana).toMatchObject({ lastName: "Lopez", custom: { [plan.id]: "pro" } })
      expect(ana.affiliations).toMatchObject([{ companyName: "Helio", title: "CTO" }])

      const exported = yield* run["contacts.export"](f.jane, {
        teamId: f.acme,
        filter: { match: "all", conditions: [{ field: `custom:${plan.id}`, operator: "is-any-of", value: ["pro"] }] },
      })
      expect(exported.count).toBe(1)
      const [header, row] = Result.getOrThrow(parseCsv(exported.csv))
      expect(header).toContain("Plan")
      expect(row).toEqual(expect.arrayContaining(["Ana", "Lopez", "ana@helio.co", "Helio (CTO)", "Pro"]))
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("imports companies: matches by domain, then name; refuses free email domains per row", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      yield* run["companies.create"](f.jane, {
        teamId: f.acme,
        name: "Old name",
        domains: [{ domain: "helio.co" as never }],
      })
      const csv = [
        "Company,Domain,Website,City,Country",
        "Helio,https://www.helio.co/about,helio.co,Sydney,au",
        "Kumo,kumo.jp,,Tokyo,JP",
        "Gmail fans,gmail.com,,,",
        "Nowhere,,,,Australia",
        "Elsewhere,,,,Narnia",
      ].join("\n")
      const result = yield* run["companies.import"](f.jane, { teamId: f.acme, csv })
      // Countries come as a code or a name (D128); one Parley doesn't know is left out, with a warning.
      expect([result.created, result.updated]).toEqual([3, 1])
      expect(result.failed.map((failure) => [failure.line, failure.problems[0]?.field])).toEqual([[4, "row"]])
      expect(result.warnings.map((warning) => [warning.line, warning.problems[0]?.field])).toEqual([
        [6, "address.country"],
      ])
      const exported = yield* run["companies.export"](f.jane, { teamId: f.acme })
      const rows = Result.getOrThrow(parseCsv(exported.csv)).slice(1)
      expect(rows.map((row) => [row[0], row[1], row[6], row[9]]).sort()).toEqual([
        ["Elsewhere", "", "", ""],
        ["Helio", "helio.co", "Sydney", "AU"],
        ["Kumo", "kumo.jp", "Tokyo", "JP"],
        ["Nowhere", "", "", "AU"],
      ])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("exports a segment's contacts, and only from the team's own segments", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const ada = yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName: "Ada" })
      yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName: "Cy" })
      const segment = yield* run["segments.create"](f.jane, { teamId: f.acme, name: "VIPs", kind: "fixed" })
      yield* run["segments.addContacts"](f.jane, { teamId: f.acme, segmentId: segment.id, contactIds: [ada.id] })

      const exported = yield* run["contacts.export"](f.jane, { teamId: f.acme, segmentId: segment.id })
      expect(exported.count).toBe(1)
      expect(Result.getOrThrow(parseCsv(exported.csv))[1]).toEqual(expect.arrayContaining(["Ada"]))

      const theirs = yield* run["segments.create"](f.bob, { teamId: f.globex, name: "Theirs", kind: "fixed" })
      const refused = yield* run["contacts.export"](f.jane, { teamId: f.acme, segmentId: theirs.id }).pipe(Effect.flip)
      expect(refused._tag).toBe("SegmentNotFound")
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("sets values on every row, and adds to multi-select values when merging imports", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const products = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Products",
        type: "multi-select",
        options: [
          { id: "nitric", label: "Nitric Framework" },
          { id: "suga", label: "Suga Cloud" },
        ],
      })
      const target = `custom:${products.id}`
      const nitric = yield* run["contacts.import"](f.jane, {
        teamId: f.acme,
        csv: "Name,Email\nAna Lopez,ana@merge.co\nBen Ito,ben@merge.co\n",
        set: { [target]: "Nitric Framework" },
      })
      expect(nitric.created).toBe(2)

      // A second source: Ana is in both, so she keeps Nitric and gains Suga.
      yield* run["contacts.import"](f.jane, {
        teamId: f.acme,
        csv: "Name,Email\nAna Lopez,ana@merge.co\n",
        set: { [target]: "Suga Cloud" },
      })
      const listed = yield* run["contacts.list"](f.jane, { teamId: f.acme })
      const ana = listed.items.find((contact) => contact.displayName === "Ana Lopez")
      const ben = listed.items.find((contact) => contact.displayName === "Ben Ito")
      expect([...((ana?.custom[products.id] as ReadonlyArray<string>) ?? [])].sort()).toEqual(["nitric", "suga"])
      expect(ben?.custom[products.id]).toEqual(["nitric"])

      // Replace uses only the file's values.
      yield* run["contacts.import"](f.jane, {
        teamId: f.acme,
        csv: "Name,Email\nAna Lopez,ana@merge.co\n",
        set: { [target]: "Suga Cloud" },
        multiSelect: "replace",
      })
      const replaced = yield* run["contacts.list"](f.jane, { teamId: f.acme })
      expect(replaced.items.find((contact) => contact.displayName === "Ana Lopez")?.custom[products.id]).toEqual([
        "suga",
      ])

      // A value the field doesn't have refuses the whole import before any row.
      const refused = yield* run["contacts.import"](f.jane, {
        teamId: f.acme,
        csv: "Name,Email\nCy,cy@merge.co\n",
        set: { [target]: "Not a product" },
      }).pipe(Effect.flip)
      expect(refused._tag).toBe("InputRejected")
    }).pipe(Effect.provide(CoreLive)),
  )
})
