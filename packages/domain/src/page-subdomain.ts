/**
 * A sending domain's page subdomain: go.acme.com for acme.com. The pages and images an email from
 * the domain links to are served there, so every address in the email matches the sender's domain.
 */
export const PAGE_SUBDOMAIN_LABEL = "go"

export const pageSubdomainOf = (domain: string): string => `${PAGE_SUBDOMAIN_LABEL}.${domain}`

/** "GO.Acme.com:443" → "go.acme.com". */
const hostname = (host: string): string => host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")

/** Whether a request's host is some sending domain's page subdomain, and not this server's own address. */
export const isPageHost = (host: string, publicHost: string): boolean => {
  const name = hostname(host)
  return name.startsWith(`${PAGE_SUBDOMAIN_LABEL}.`) && name !== hostname(publicHost)
}

/** The sending domain a page host belongs to: "go.acme.com" → "acme.com". */
export const sendingDomainOfPageHost = (host: string): string => hostname(host).slice(PAGE_SUBDOMAIN_LABEL.length + 1)

/** Where the proof that this server serves a page subdomain is read. */
export const PAGE_SUBDOMAIN_PROOF_PATH = "/api/page-subdomain"

const SERVED = [
  /^\/f\/confirm\/[^/]+\/?$/,
  /^\/api\/forms\/confirm\/[^/]+$/,
  /^\/unsubscribe\/[^/]+\/?$/,
  /^\/api\/unsubscribe\/[^/]+$/,
  /^\/i\/[^/]+$/,
]

/**
 * Whether a page subdomain serves a path. Only what an email links to: the confirmation page, the
 * unsubscribe page, hosted images, and the requests those pages make. Sign-in, the app, the API
 * and MCP never run there.
 */
export const pageHostServes = (pathname: string): boolean =>
  pathname === PAGE_SUBDOMAIN_PROOF_PATH || SERVED.some((pattern) => pattern.test(pathname))
