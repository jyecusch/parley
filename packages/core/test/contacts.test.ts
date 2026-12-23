import { describe, expect, it } from "@effect/vitest"
import { Database, schema } from "@parley/db"
import { type ContactId, createContact, type TeamId } from "@parley/domain"
import { Effect, Schema } from "effect"
import { CoreLive, classifyDecodeError, implementations } from "../src/index.ts"
import { Fixture } from "./fixture.ts"

const run = implementations

describe("contacts operations", () => {
  it.effect("create, read, update, delete and restore, with activity attributed to the principal", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const created = yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        firstName: "Sam",
        lastName: "Lee",
        emails: [{ address: "Sam@Northwind.io" as never }],
      })
      expect(created.displayName).toBe("Sam Lee")
      expect(created.emails).toEqual([{ address: "sam@northwind.io", isPrimary: true }])

      const updated = yield* run["contacts.update"](f.jane, {
        teamId: f.acme,
        contactId: created.id,
        lastName: "Leigh",
      })
      expect(updated.displayName).toBe("Sam Leigh")

      const page = yield* run["contacts.list"](f.jane, { teamId: f.acme, search: "northwind" })
      expect(page.items.map((c) => c.id)).toContain(created.id)

      const deleted = yield* run["contacts.delete"](f.jane, { teamId: f.acme, contactId: created.id })
      expect(deleted.deletedAt).not.toBeNull()
      const gone = yield* run["contacts.get"](f.jane, { teamId: f.acme, contactId: created.id }).pipe(Effect.flip)
      expect(gone._tag).toBe("ContactNotFound")

      // Deleting released the email, so it can be reused...
      const reuser = yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        emails: [{ address: "sam@northwind.io" as never }],
      })
      // ...which blocks restoring the original until it's freed again.
      const blocked = yield* run["contacts.restore"](f.jane, { teamId: f.acme, contactId: created.id }).pipe(
        Effect.flip,
      )
      expect(blocked._tag).toBe("ContactEmailTaken")
      yield* run["contacts.delete"](f.jane, { teamId: f.acme, contactId: reuser.id })
      const restored = yield* run["contacts.restore"](f.jane, { teamId: f.acme, contactId: created.id })
      expect(restored.deletedAt).toBeNull()
      // Restoring a live contact is idempotent (D67).
      const again = yield* run["contacts.restore"](f.jane, { teamId: f.acme, contactId: created.id })
      expect(again.id).toBe(created.id)

      const activity = yield* run["contacts.activity"](f.jane, { teamId: f.acme, contactId: created.id })
      expect(activity.map((a) => a.kind)).toEqual(["created", "updated", "deleted", "restored"])
      expect(activity[0]?.actorName).toBe("Jane")
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("rejects a duplicate email with ContactEmailTaken naming the existing contact", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const first = yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        firstName: "Priya",
        emails: [{ address: "priya@helio.co" as never }],
      })
      const error = yield* run["contacts.create"](f.jane, {
        teamId: f.acme,
        emails: [{ address: "PRIYA@helio.co" as never }],
      }).pipe(Effect.flip)
      expect(error._tag).toBe("ContactEmailTaken")
      if (error._tag === "ContactEmailTaken") {
        expect(error.existing).toBe(first.id)
        expect(error.userMessage).toBe(
          "priya@helio.co is already used by Priya in Acme. Open Priya to update it there, or use a different email.",
        )
      }
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("never reveals another team's contacts or teams", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const secret = yield* run["contacts.create"](f.bob, { teamId: f.globex, firstName: "Hidden" })
      // Jane asks for Globex's contact through Acme: not found, as if it didn't exist (D37).
      const crossTeam = yield* run["contacts.get"](f.jane, { teamId: f.acme, contactId: secret.id }).pipe(Effect.flip)
      expect(crossTeam._tag).toBe("ContactNotFound")
      // Jane asks Globex directly: not a member, and the same answer as a team that doesn't exist (D35).
      const other = yield* run["contacts.list"](f.jane, { teamId: f.globex }).pipe(Effect.flip)
      const missing = yield* run["contacts.list"](f.jane, { teamId: "no-such-team" as TeamId }).pipe(Effect.flip)
      expect(other._tag).toBe("NotATeamMember")
      expect(missing._tag).toBe("NotATeamMember")
      expect(other.userMessage).toBe(missing.userMessage)
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("limits API keys to their scopes and their team", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const list = yield* run["contacts.list"](f.janeReadOnlyKey, { teamId: f.acme })
      expect(Array.isArray(list.items)).toBe(true)
      const write = yield* run["contacts.create"](f.janeReadOnlyKey, { teamId: f.acme, firstName: "Nope" }).pipe(
        Effect.flip,
      )
      expect(write._tag).toBe("ApiKeyScopeExcludes")
      expect(write.userMessage).toBe(
        "This API key can't change contacts and companies in Acme. Whoever created the API key can create one that can.",
      )
      const wrongTeam = yield* run["contacts.list"](f.janeKeyForGlobex, { teamId: f.acme }).pipe(Effect.flip)
      expect(wrongTeam._tag).toBe("ApiKeyNotValidForTeam")
      const teams = yield* run["teams.list"](f.janeReadOnlyKey, {})
      expect(teams.map((t) => t.id)).toEqual([f.acme])
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("rejects input in our own words, field by field", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const empty = yield* run["contacts.create"](f.jane, { teamId: f.acme }).pipe(Effect.flip)
      expect(empty._tag).toBe("InputRejected")
      expect(empty.userMessage).toBe("Add a name or an email so you can find this contact again.")

      const decodeFailure = yield* Schema.decodeUnknownEffect(createContact.input)(
        { teamId: f.acme, firstName: "", emails: [{ address: "not-an-email" }], phones: [{ number: "0400" }] },
        { errors: "all" },
      ).pipe(Effect.flip)
      const error = classifyDecodeError(decodeFailure)
      expect(error.problems.map((p) => [p.field, p.problem, p.userMessage])).toEqual([
        ["firstName", "too-short", "First name is too short."],
        ["emails.0.address", "invalid-format", "Email isn't in a valid format."],
        ["phones.0.number", "invalid-format", "Phone isn't in a valid format."],
      ])
      expect(error.userMessage).toBe("3 fields need fixing before this can be saved.")
    }).pipe(Effect.provide(CoreLive)),
  )

  it.effect("matches only the exact stored contact id and treats other spellings as missing", () =>
    Effect.gen(function* () {
      const f = yield* Fixture
      const db = yield* Database
      // Postgres can store UUIDs without version or variant bits.
      const id = `abcdef00-0000-0000-0000-${crypto.randomUUID().slice(-12)}`
      yield* db.query((d) => d.insert(schema.contacts).values({ id, teamId: f.acme, firstName: "Ana" }))
      const get = (contactId: string) =>
        run["contacts.get"](f.jane, { teamId: f.acme, contactId: contactId as ContactId })
      expect((yield* get(id)).id).toBe(id)
      for (const other of ["not-a-uuid", id.toUpperCase(), id.replaceAll("-", "")]) {
        expect((yield* get(other).pipe(Effect.flip))._tag).toBe("ContactNotFound")
      }
    }).pipe(Effect.provide(CoreLive)),
  )
})
