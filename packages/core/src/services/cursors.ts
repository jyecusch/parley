import { isUuid } from "@parley/domain"
import { sql } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"

/*
 * Page cursors: opaque to callers, so they can change. Keyset cursors point after a row by its
 * time and id; with a custom sort, pages are by position instead ("o:<offset>"). Anything that
 * isn't a cursor we made reads as the first page, never as a bad value reaching the query.
 */

/** Deep offsets get slower; past this many records a filter is the better tool. */
export const MAX_OFFSET = 1_000_000

interface Cursor {
  /** UTC, to the microsecond, as cursorTime writes it. */
  readonly at: string
  readonly id: string
}

/**
 * A row's time for its cursor, as text: Postgres keeps microseconds, and a Date only milliseconds.
 * Rows changed together share a time, so a cursor even slightly before it would skip the rest.
 */
export const cursorTime = (time: AnyPgColumn) =>
  sql<string>`to_char(${time} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

/** A cursor pointing after the row with this time, from cursorTime, and id. */
export const encodeCursor = (at: string, id: string) => btoa(`${at}|${id}`)

/** The time and id a cursor points after, or undefined when it isn't one of ours. */
export const decodeCursor = (cursor: string): Cursor | undefined => {
  try {
    const [at = "", id = "", ...extra] = atob(cursor).split("|")
    // Cursors given out before they had microseconds have three decimals.
    if (extra.length > 0 || !isUuid(id) || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(\d{3})?Z$/.test(at))
      return undefined
    // A date that doesn't exist, such as February 30, reads as another one or none.
    const toMilliseconds = `${at.slice(0, 23)}Z`
    return new Date(toMilliseconds).toISOString() === toMilliseconds ? { at, id } : undefined
  } catch {
    return undefined
  }
}

/** The rows after a cursor, newest first and then by id, descending. */
export const afterCursor = (time: AnyPgColumn, id: AnyPgColumn, cursor: Cursor) =>
  sql`(${time}, ${id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`

/**
 * Newest first, then by id: the order afterCursor pages in, for a list with an index on these
 * columns made with .desc(). Drizzle makes that index with nulls last, and Postgres only reads an
 * index in order for a query that says the same, even when the columns are never null.
 */
export const newestFirst = (time: AnyPgColumn, id: AnyPgColumn) => sql`${time} desc nulls last, ${id} desc nulls last`

export const encodeOffset = (offset: number) => btoa(`o:${offset}`)

export const decodeOffset = (cursor: string | undefined): number => {
  if (!cursor) return 0
  try {
    const text = atob(cursor)
    const offset = text.startsWith("o:") ? Number(text.slice(2)) : 0
    return Number.isInteger(offset) && offset > 0 ? Math.min(offset, MAX_OFFSET) : 0
  } catch {
    return 0
  }
}
