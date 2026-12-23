import { describe, expect, it } from "@effect/vitest"
import { companyFieldReader, contactFieldReader, type Filter, matchesFilter } from "@parley/domain"
import { Effect } from "effect"
import { CoreLive, implementations as run } from "../src/index.ts"
import { Fixture } from "./fixture.ts"

const email = (address: string) => ({ address: address as never })

describe("filters", () => {
  it.effect("the server's SQL and the web's evaluator agree", () =>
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
      const tags = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Tags",
        type: "multi-select",
        options: [
          { id: "vip", label: "VIP" },
          { id: "beta", label: "Beta" },
        ],
      })
      const score = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Score",
        type: "number",
      })
      const renewal = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Renewal",
        type: "date",
      })
      const active = yield* run["fields.create"](f.jane, {
        teamId: f.acme,
        recordType: "contact",
        name: "Active",
        type: "checkbox",
      })

      const acme = yield* run["companies.create"](f.jane, {
        teamId: f.acme,
        name: "Acme",
        domains: [{ domain: "acme.io" as never }],
      })
      yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        firstName: "Ana",
        lastName: "Lopez",
        emails: [email("ana@acme.io")],
        ownerId: f.sam.userId,
        address: { line1: null, line2: null, city: "Sydney", region: null, postcode: null, country: "AU" },
        custom: {
          [plan.id]: "pro",
          [tags.id]: ["vip", "beta"],
          [score.id]: 90,
          [renewal.id]: "2026-01-15",
          [active.id]: true,
        },
      })
      yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        firstName: "Ben",
        emails: [email("ben@gmail.com")],
        phones: [{ number: "+61400000001" as never }],
        custom: { [plan.id]: "free", [tags.id]: ["beta"], [score.id]: 40 },
      })
      yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName: "Cy", custom: { [renewal.id]: "2027-06-01" } })

      const filters: ReadonlyArray<Filter> = [
        { match: "all", conditions: [{ field: "email", operator: "contains", value: "ACME" }] },
        { match: "all", conditions: [{ field: "email", operator: "does-not-contain", value: "acme" }] },
        { match: "all", conditions: [{ field: "email", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "name", operator: "starts-with", value: "an" }] },
        { match: "all", conditions: [{ field: "name", operator: "is", value: "ben" }] },
        { match: "all", conditions: [{ field: "phone", operator: "is-not-empty" }] },
        { match: "all", conditions: [{ field: "company", operator: "is-any-of", value: [acme.id, "unknown"] }] },
        {
          match: "all",
          conditions: [{ field: "company", operator: "is-any-of", value: [acme.id.replaceAll("-", "")] }],
        },
        { match: "all", conditions: [{ field: "company", operator: "is-none-of", value: [acme.id, "unknown"] }] },
        { match: "all", conditions: [{ field: "company", operator: "is-none-of", value: ["unknown"] }] },
        { match: "all", conditions: [{ field: "company", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "owner", operator: "is-any-of", value: [f.sam.userId] }] },
        { match: "all", conditions: [{ field: "owner", operator: "is-none-of", value: [f.sam.userId] }] },
        { match: "all", conditions: [{ field: "owner", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "city", operator: "is", value: "sydney" }] },
        { match: "all", conditions: [{ field: "city", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "country", operator: "is-not", value: "AU" }] },
        { match: "all", conditions: [{ field: "country", operator: "is-not-empty" }] },
        { match: "all", conditions: [{ field: `custom:${plan.id}`, operator: "is-any-of", value: ["pro"] }] },
        { match: "all", conditions: [{ field: `custom:${plan.id}`, operator: "is-none-of", value: ["pro"] }] },
        { match: "all", conditions: [{ field: `custom:${tags.id}`, operator: "has-all-of", value: ["vip", "beta"] }] },
        { match: "all", conditions: [{ field: `custom:${tags.id}`, operator: "has-none-of", value: ["vip"] }] },
        { match: "all", conditions: [{ field: `custom:${tags.id}`, operator: "is-empty" }] },
        { match: "all", conditions: [{ field: `custom:${score.id}`, operator: "greater-than", value: 50 }] },
        { match: "all", conditions: [{ field: `custom:${score.id}`, operator: "is-empty" }] },
        { match: "all", conditions: [{ field: `custom:${renewal.id}`, operator: "before", value: "2026-06-01" }] },
        { match: "all", conditions: [{ field: `custom:${active.id}`, operator: "is-not-checked" }] },
        { match: "all", conditions: [{ field: "createdAt", operator: "in-last-days", value: 1 }] },
        {
          match: "any",
          conditions: [
            { field: `custom:${score.id}`, operator: "less-than", value: 50 },
            { field: `custom:${renewal.id}`, operator: "after", value: "2027-01-01" },
          ],
        },
      ]

      const all = (yield* run["contacts.list"](f.jane, { teamId: f.acme, limit: 200 })).items
      for (const filter of filters) {
        const server = (yield* run["contacts.list"](f.jane, { teamId: f.acme, filter, limit: 200 })).items
          .map((contact) => contact.displayName)
          .sort()
        const local = all
          .filter((contact) => matchesFilter(filter, contactFieldReader(contact)))
          .map((contact) => contact.displayName)
          .sort()
        expect({ filter: filter.conditions, names: server }).toEqual({ filter: filter.conditions, names: local })
      }

      // Companies too, including the computed contact count.
      const companies = (yield* run["companies.list"](f.jane, { teamId: f.acme, limit: 200 })).items
      const countFilter: Filter = {
        match: "all",
        conditions: [{ field: "contactCount", operator: "greater-than", value: 0 }],
      }
      const serverCompanies = (yield* run["companies.list"](f.jane, { teamId: f.acme, filter: countFilter })).items.map(
        (company) => company.name,
      )
      expect(serverCompanies).toEqual(
        companies
          .filter((company) => matchesFilter(countFilter, companyFieldReader(company)))
          .map((company) => company.name),
      )
      expect(serverCompanies).toEqual(["Acme"])

      // The company profile fields (D132) agree too.
      yield* run["companies.create"](f.jane, {
        teamId: f.acme,
        name: "Profiled",
        industry: "Computer Software",
        employees: 10,
        yearFounded: 2020,
        annualRevenue: 1_000_000,
      })
      yield* run["companies.create"](f.jane, { teamId: f.acme, name: "Small", industry: "Retail", employees: 2 })
      const profiled = (yield* run["companies.list"](f.jane, { teamId: f.acme, limit: 200 })).items
      const companyFilters: ReadonlyArray<Filter> = [
        { match: "all", conditions: [{ field: "industry", operator: "contains", value: "software" }] },
        { match: "all", conditions: [{ field: "industry", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "employees", operator: "greater-than", value: 5 }] },
        { match: "all", conditions: [{ field: "employees", operator: "is-empty" }] },
        { match: "all", conditions: [{ field: "yearFounded", operator: "equals", value: 2020 }] },
        { match: "all", conditions: [{ field: "annualRevenue", operator: "less-than", value: 5_000_000 }] },
        { match: "all", conditions: [{ field: "annualRevenue", operator: "is-not-empty" }] },
      ]
      for (const filter of companyFilters) {
        const server = (yield* run["companies.list"](f.jane, { teamId: f.acme, filter, limit: 200 })).items
          .map((company) => company.name)
          .sort()
        const local = profiled
          .filter((company) => matchesFilter(filter, companyFieldReader(company)))
          .map((company) => company.name)
          .sort()
        expect({ filter: filter.conditions, names: server }).toEqual({ filter: filter.conditions, names: local })
      }
      const byEmployees = yield* run["companies.list"](f.jane, {
        teamId: f.acme,
        sort: { field: "employees", direction: "desc" },
      })
      expect(byEmployees.items.slice(0, 2).map((company) => company.name)).toEqual(["Profiled", "Small"])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("sorts with stable pages, and rejects bad conditions in our words", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      for (const name of ["Cleo", "Abe", "Bea", "Dot"]) {
        yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName: name })
      }
      const first = yield* run["contacts.list"](f.jane, {
        teamId: f.acme,
        sort: { field: "name", direction: "asc" },
        limit: 2,
      })
      expect(first.items.map((contact) => contact.displayName)).toEqual(["Abe", "Bea"])
      const second = yield* run["contacts.list"](f.jane, {
        teamId: f.acme,
        sort: { field: "name", direction: "asc" },
        limit: 2,
        cursor: first.nextCursor ?? "",
      })
      expect(second.items.map((contact) => contact.displayName)).toEqual(["Cleo", "Dot"])

      const bad = yield* run["contacts.list"](f.jane, {
        teamId: f.acme,
        filter: {
          match: "all",
          conditions: [
            { field: "shoe-size", operator: "equals", value: 9 },
            { field: "email", operator: "greater-than", value: 3 },
            { field: "name", operator: "contains" },
          ],
        },
      }).pipe(Effect.flip)
      expect(bad._tag).toBe("InputRejected")
      if (bad._tag === "InputRejected") {
        expect(bad.problems.map((problem) => [problem.field, problem.problem])).toEqual([
          ["filter.conditions.0", "not-allowed"],
          ["filter.conditions.1", "invalid-format"],
          ["filter.conditions.2", "missing"],
        ])
      }
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("refuses filter values that would make a bad or runaway query", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      for (const value of [1.5, 1e12]) {
        const refused = yield* run["contacts.list"](f.jane, {
          teamId: f.acme,
          filter: { match: "all", conditions: [{ field: "createdAt", operator: "in-last-days", value }] },
        }).pipe(Effect.flip)
        expect(refused._tag).toBe("InputRejected")
      }
      // A forged cursor starts from the top rather than failing.
      yield* run["contacts.create"](f.jane, { teamId: f.acme, firstName: "Ada" })
      const id = crypto.randomUUID()
      const forged = [
        "2020-01-01T00:00:00Z|x",
        `2020-02-30T00:00:00.000000Z|${id}`,
        `2020-01-01T25:00:00.000000Z|${id}`,
        `0000-01-01T00:00:00.000000Z|${id}`,
        `now|${id}`,
        `2020-01-01T00:00:00.000000Z|${id}|more`,
      ]
      for (const cursor of forged) {
        const page = yield* run["contacts.list"](f.jane, { teamId: f.acme, cursor: btoa(cursor) })
        expect(page.items).toHaveLength(1)
      }
    }).pipe(Effect.provide(CoreLive)),
  )
})
