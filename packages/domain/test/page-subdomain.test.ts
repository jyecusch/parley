import { describe, expect, it } from "vitest"
import { isPageHost, pageHostServes, pageSubdomainOf, sendingDomainOfPageHost } from "../src/page-subdomain.ts"

describe("page subdomains", () => {
  it("names a sending domain's page subdomain, and reads the domain back from a host", () => {
    expect(pageSubdomainOf("updates.acme.com")).toBe("go.updates.acme.com")
    expect(sendingDomainOfPageHost("GO.Updates.Acme.com:443")).toBe("updates.acme.com")
  })

  it("treats a go. host as a page host unless it is the server's own address", () => {
    expect(isPageHost("go.acme.com", "app.parley.page")).toBe(true)
    expect(isPageHost("Go.Acme.com:443", "app.parley.page")).toBe(true)
    expect(isPageHost("app.parley.page", "app.parley.page")).toBe(false)
    expect(isPageHost("go.parley.page", "go.parley.page")).toBe(false)
    expect(isPageHost("gopher.acme.com", "app.parley.page")).toBe(false)
  })

  it("serves only what an email links to", () => {
    for (const path of [
      "/f/confirm/abc.def",
      "/api/forms/confirm/abc.def",
      "/unsubscribe/abc.def",
      "/api/unsubscribe/abc.def",
      "/i/0b4df664-2a1c-4c58-9b0c-3f0a5d1e2f3a",
      "/api/page-subdomain",
    ]) {
      expect(pageHostServes(path), path).toBe(true)
    }
    for (const path of [
      "/",
      "/sign-in",
      "/mcp",
      "/api/v1/contacts",
      "/api/auth/get-session",
      "/api/files/team/logo.png",
      "/f/0b4df664-2a1c-4c58-9b0c-3f0a5d1e2f3a",
      "/api/forms/0b4df664-2a1c-4c58-9b0c-3f0a5d1e2f3a/submissions",
      "/i/a/b",
      "/t/team/contacts",
    ]) {
      expect(pageHostServes(path), path).toBe(false)
    }
  })
})
