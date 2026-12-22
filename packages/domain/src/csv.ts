import { userText } from "@parley/errors"
import { CsvError, parse } from "csv-parse/browser/esm/sync"
import { Result } from "effect"
import { InputRejected } from "./errors/input.ts"

/** CSV (RFC 4180) for import and export (D62). Browser-safe, so the web app can preview a file. */

/**
 * Parses CSV text into rows of cells, leaving out blank rows. A quote mark inside an unquoted cell,
 * such as `5" pipe`, is part of its text. Refuses a file with a quoted cell that never ends: every
 * row after it would be read as part of that cell.
 */
export const parseCsv = (text: string): Result.Result<Array<Array<string>>, InputRejected> => {
  try {
    const rows = parse(text, {
      bom: true,
      ltrim: true,
      record_delimiter: ["\r\n", "\n", "\r"],
      relax_column_count: true,
      relax_quotes: true,
    })
    return Result.succeed(rows.filter((cells) => cells.some((value) => value.trim() !== "")))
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

const cellOf = (value: string) => {
  // A leading =, +, - or @ would run as a formula in a spreadsheet; a quote mark keeps it as text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Writes rows as CSV, with CRLF line ends. */
export const toCsv = (rows: ReadonlyArray<ReadonlyArray<string>>): string =>
  `${rows.map((cells) => cells.map(cellOf).join(",")).join("\r\n")}\r\n`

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
