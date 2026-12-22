import { userText } from "@parley/errors"
import { CsvError, type Options, parse } from "csv-parse/browser/esm/sync"
import { Result } from "effect"
import { InputRejected } from "./errors/input.ts"

/** CSV (RFC 4180) for import and export (D62). Browser-safe, so the web app can preview a file. */

const EXACT = {
  bom: true,
  record_delimiter: ["\r\n", "\n", "\r"],
  relax_column_count: true,
}
/** Allows spaces around quoted cells, dropping those around the rest too, and stray quote marks. */
const SPACED = { ...EXACT, ltrim: true, relax_quotes: true, rtrim: true }
/** Allows text after a closing quote, as in `"Big" Bob`, which csv-parse refuses with rtrim. */
const LOOSE = { ...SPACED, rtrim: false }

/** The rows, or undefined when the text is malformed for these options. */
const parsedWith = (text: string, options: Options): Array<Array<string>> | undefined => {
  try {
    return parse(text, options)
  } catch (error) {
    if (error instanceof CsvError) return undefined
    throw error
  }
}

const isBlank = (cells: ReadonlyArray<string>) => cells.every((value) => value.trim() === "")

/** How many blank rows come before the header. */
const headerIndex = (text: string): number => {
  for (let to = 1; ; to *= 2) {
    let blank = 0
    let read = 0
    // Counted as rows are read, so a row that SPACED refuses doesn't change how those before it read.
    const on_record = (cells: Array<string>) => {
      if (blank === read && isBlank(cells)) blank++
      read++
      return cells
    }
    parsedWith(text, { ...SPACED, to, on_record })
    if (blank < to) return blank
  }
}

/**
 * The header row of a malformed file, each cell read on its own: exactly if it's quoted, and with
 * the spaces around it if not. Columns are mapped by their headers, so "Topic" and "Topic " must
 * stay two headers whatever is wrong elsewhere.
 */
const headerWithSpaces = (text: string, index: number): Array<string> | undefined => {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  // Only a byte order mark that starts the file is dropped: anywhere else, it's part of a cell.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
  let start = text.startsWith("\uFEFF") ? encoder.encode("\uFEFF").length : 0
  const cast: Options["cast"] = (value, cell) => {
    // For a row's first cell this starts with the line end before it, which isn't the cell's.
    const written = decoder.decode(bytes.subarray(start, cell.bytes)).replace(/^[\r\n]+/, "")
    start = cell.bytes + 1
    return cell.quoting ? (parsedWith(written.trim(), EXACT)?.[0]?.[0] ?? value) : written
  }
  return parsedWith(text, { ...LOOSE, cast, to: index + 1 })?.[index]
}

const parseMalformed = (text: string): Array<Array<string>> => {
  const rows = parsedWith(text, SPACED) ?? parse(text, LOOSE)
  const index = headerIndex(text)
  const header = headerWithSpaces(text, index)
  return header ? [header, ...rows.slice(index + 1)] : rows
}

/**
 * Parses CSV text into rows of cells, leaving out blank rows. A well-formed file is read exactly,
 * spaces included. In others, spaces around cells are dropped, except in the header where they can
 * be kept, and a quote mark inside an unquoted cell, such as `5" pipe`, is part of its text. Refuses
 * a file with a quoted cell that never ends: every row after it would be read as part of that cell.
 */
export const parseCsv = (text: string): Result.Result<Array<Array<string>>, InputRejected> => {
  try {
    const rows = parsedWith(text, EXACT) ?? parseMalformed(text)
    return Result.succeed(rows.filter((cells) => !isBlank(cells)))
  } catch (error) {
    if (!(error instanceof CsvError) || error.code !== "CSV_QUOTE_NOT_CLOSED") throw error
    return Result.fail(
      new InputRejected({
        problems: [
          {
            field: "csv",
            problem: "invalid-format",
            userMessage: userText`A cell in this file starts with a quote mark (") that's never closed. Fix that cell and try again.`,
          },
        ],
      }),
    )
  }
}

/**
 * The header row as a reader that doesn't handle spaces around quoted cells sees it: without the
 * spaces before each header, and with the quote marks of one that has a space after it. Callers may
 * name columns this way, so it's another name for each of parseCsv's headers.
 */
export const looseHeaders = (text: string): ReadonlyArray<string> => {
  const row = headerIndex(text) + 1
  return parsedWith(text, { ...LOOSE, from: row, to: row })?.[0] ?? []
}

/** Writes rows as CSV that parseCsv reads back exactly, for our own use. For export, use toCsv. */
export const plainCsv = (rows: ReadonlyArray<ReadonlyArray<string>>): string =>
  rows
    .map((cells) =>
      cells.map((cell) => (/^\s|\s$|[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(","),
    )
    .join("\r\n")

/** Writes rows as CSV for export, with CRLF line ends. */
export const toCsv = (rows: ReadonlyArray<ReadonlyArray<string>>): string =>
  // A leading =, +, - or @ would run as a formula in a spreadsheet; a quote mark keeps it as text.
  `${plainCsv(rows.map((cells) => cells.map((cell) => (/^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell))))}\r\n`

/** The fields a CSV column can map to when importing, by record type. Custom fields are "custom:<id>". */
/** Address columns, the same for contacts (D128) and companies; aliases include HubSpot's headers. */
const ADDRESS_FIELDS = [
  { field: "line1", label: "Street", aliases: ["street", "address", "address line 1", "street address"] },
  { field: "line2", label: "Street, line 2", aliases: ["address line 2", "street 2", "street address 2"] },
  { field: "city", label: "City", aliases: ["city", "town", "suburb"] },
  { field: "region", label: "State or region", aliases: ["region", "state", "province", "county", "state/region"] },
  { field: "postcode", label: "Postcode", aliases: ["postcode", "zip", "zip code", "postal code"] },
  { field: "country", label: "Country", aliases: ["country", "country code", "country/region"] },
] as const

/** A record's original created date (D129), applied to records the import creates. */
const CREATED_FIELD = {
  field: "createdAt",
  label: "Created",
  aliases: ["created", "created at", "create date", "date created"],
} as const

/** Social profile columns, one per network (D133), as "social:<network>"; HubSpot's headers included. */
const socialFields = (recordType: "contact" | "company") =>
  [
    {
      field: "social:linkedin",
      label: "LinkedIn",
      aliases:
        recordType === "company"
          ? [
              "linkedin",
              "linkedin company page",
              "linkedin company page url",
              "linkedin page",
              "linkedin url",
              "linkedin handle",
            ]
          : ["linkedin", "linkedin url", "linkedin profile", "linkedin handle"],
    },
    {
      field: "social:x",
      label: "X (Twitter)",
      aliases: ["x", "x handle", "twitter", "twitter handle", "twitter username", "twitter url"],
    },
    {
      field: "social:facebook",
      label: "Facebook",
      aliases: ["facebook", "facebook company page", "facebook page", "facebook url"],
    },
    { field: "social:instagram", label: "Instagram", aliases: ["instagram", "instagram handle", "instagram url"] },
    { field: "social:youtube", label: "YouTube", aliases: ["youtube", "youtube channel", "youtube url"] },
    { field: "social:github", label: "GitHub", aliases: ["github", "github username", "github url"] },
    { field: "social:bluesky", label: "Bluesky", aliases: ["bluesky", "bluesky handle"] },
  ] as const

export const IMPORT_FIELDS = {
  contact: [
    { field: "firstName", label: "First name", aliases: ["first name", "first", "given name", "firstname"] },
    { field: "lastName", label: "Last name", aliases: ["last name", "last", "surname", "family name", "lastname"] },
    { field: "name", label: "Full name", aliases: ["name", "full name", "fullname"] },
    { field: "email", label: "Email", aliases: ["email", "e-mail", "email address", "primary email"] },
    { field: "emails", label: "Other emails", aliases: ["other emails", "emails", "additional email addresses"] },
    {
      field: "phone",
      label: "Phone",
      aliases: ["phone", "phone number", "mobile", "phones", "mobile phone number", "mobile phone"],
    },
    {
      field: "company",
      label: "Company",
      aliases: ["company", "organization", "organisation", "companies", "company name"],
    },
    { field: "title", label: "Title", aliases: ["title", "job title", "position", "role"] },
    ...ADDRESS_FIELDS,
    {
      field: "subscriptionStatus",
      label: "Subscription status",
      aliases: ["subscription status", "subscription", "subscribed", "marketing email", "email consent"],
    },
    {
      field: "unsubscribed",
      label: "Unsubscribed (true or false)",
      aliases: ["unsubscribed", "unsubscribed from all email", "opted out of email: marketing emails", "opted out"],
    },
    {
      field: "bounced",
      label: "Bounced (true, or a reason)",
      aliases: [
        "bounced",
        "hard bounced",
        "email hard bounce reason",
        "invalid email address",
        "email address quarantined",
      ],
    },
    { field: "owner", label: "Contact owner", aliases: ["contact owner", "owner", "record owner", "account owner"] },
    ...socialFields("contact"),
    CREATED_FIELD,
  ],
  company: [
    { field: "name", label: "Name", aliases: ["name", "company", "company name"] },
    {
      field: "domains",
      label: "Domains",
      aliases: ["domain", "domains", "email domain", "company domain name", "additional domains"],
    },
    { field: "website", label: "Website", aliases: ["website", "url", "web", "website url"] },
    { field: "phone", label: "Phone", aliases: ["phone", "phone number"] },
    ...ADDRESS_FIELDS,
    { field: "owner", label: "Company owner", aliases: ["company owner", "owner", "record owner", "account owner"] },
    { field: "description", label: "Description", aliases: ["description", "company description"] },
    {
      field: "employees",
      label: "Employees",
      aliases: ["employees", "number of employees", "employee count", "headcount"],
    },
    { field: "industry", label: "Industry", aliases: ["industry"] },
    { field: "yearFounded", label: "Year founded", aliases: ["year founded", "founded", "founded year"] },
    { field: "annualRevenue", label: "Annual revenue", aliases: ["annual revenue", "revenue"] },
    { field: "logoUrl", label: "Logo (an image's address)", aliases: ["logo url", "logo", "logo image"] },
    ...socialFields("company"),
    CREATED_FIELD,
  ],
} as const

/**
 * Fields several columns may fill at once, their values combined: lists (emails, phones, domains)
 * and flags any of several columns can raise (HubSpot keeps consent in more than one).
 */
const COMBINED_FIELDS: ReadonlySet<string> = new Set([
  "emails",
  "phone",
  "domains",
  "unsubscribed",
  "bounced",
  ...socialFields("company").map((entry) => entry.field),
])

/**
 * Guesses which field each column holds from its header: built-in aliases first, then custom
 * field names. Columns it can't place are left out ("skip").
 */
export const guessMapping = (
  headers: ReadonlyArray<string>,
  recordType: "contact" | "company",
  custom: ReadonlyArray<{ readonly id: string; readonly name: string; readonly recordType: string }>,
): Record<string, string> => {
  const mapping: Record<string, string> = {}
  const used = new Set<string>()
  for (const header of headers) {
    const key = header.trim().toLowerCase()
    const builtIn = IMPORT_FIELDS[recordType].find(
      (entry) =>
        (!used.has(entry.field) || COMBINED_FIELDS.has(entry.field)) &&
        (entry.aliases as ReadonlyArray<string>).includes(key),
    )
    const customField = custom.find(
      (field) => field.recordType === recordType && field.name.toLowerCase() === key && !used.has(`custom:${field.id}`),
    )
    const field = builtIn?.field ?? (customField ? `custom:${customField.id}` : undefined)
    if (field) {
      mapping[header] = field
      used.add(field)
    }
  }
  return mapping
}
