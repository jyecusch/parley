import { eq, sql } from "drizzle-orm"
import type { PgUUID } from "drizzle-orm/pg-core"
import { Schema } from "effect"

/** The exact text Postgres returns for a UUID, regardless of version or variant. */
export const isCanonicalUuid = Schema.is(Schema.String.check(Schema.isGUID(), Schema.isLowercased()))

/** Keep the UUID column indexable. Malformed or differently spelled opaque ids match nothing. */
export const uuidEquals = (column: PgUUID, id: string) => (isCanonicalUuid(id) ? eq(column, id) : sql`false`)
