# Parley

An open-source CRM that's fast, simple, and built for people and agents.

Start with the [contributor documentation](docs/README.md) for architecture and rules. Setup, checks, and deployment are below.

## Run it locally

Needs Bun 1.4+ and Docker.

```sh
cp .env.example .env            # then set BETTER_AUTH_SECRET to 32 random bytes (openssl rand -hex 32)
bun install
bun run db:up                   # Postgres on localhost:5433
bun run db:migrate
bun run dev                     # https://parley.localhost, via portless
```

- Web app: https://parley.localhost. Create an account, then a team.
- `bun run dev` runs through [portless](https://github.com/vercel-labs/portless), which gives the app a random port behind a stable `.localhost` URL and tells the app its address in `PORTLESS_URL`. The first run asks for sudo once, to trust a local certificate and listen on port 443. In a linked git worktree the URL gets the branch name in front, so several copies can run at once.
- Without portless, `bun run dev:app` serves http://localhost:3000, using `BETTER_AUTH_URL` from `.env` as the app's address.
- HTTP API: `/api/v1`, with OpenAPI at `/api/v1/openapi.json`.
- MCP: `/mcp` (Streamable HTTP). Authenticate with an API key in `x-api-key` or `Authorization: Bearer`.

## Check it

```sh
bun run typecheck
bun run lint
bun run test                    # needs the database running, with .env loaded
```

## Deploy it

Parley ships as one container (`Dockerfile`): the web app, the HTTP API and MCP on port 3000. It needs Postgres, and runs its migrations each time it starts.

```sh
docker build -t parley .
docker run -p 3000:3000 \
  -e DATABASE_URL=postgres://user:password@host:5432/parley \
  -e BETTER_AUTH_SECRET=$(openssl rand -hex 32) \
  -e BETTER_AUTH_URL=https://parley.example.com \
  parley
```

- `BETTER_AUTH_URL` is the public address people and agents use; sign-in and OAuth only work there.
- Behind a proxy or Cloudflare, set `IP_ADDRESS_HEADER` (for example `cf-connecting-ip`) so sign-in and form rate limits apply per visitor. When it's set, it's the only header trusted for a visitor's address.
- Sign-up is closed by default: the first account on a new server, then only invited addresses. Set `PARLEY_SIGNUP_DOMAINS` (for example `nitric.io,suga.app`) to let your own addresses sign up without an invitation. Every account confirms its email address before signing in, so set up email (`RESEND_API_KEY`, `EMAIL_FROM`) before inviting anyone; without it, confirmation links only appear in the server's log.
- To put the links and images in each team's emails on its own sending domain, route `go.<sending domain>` to Parley at your host and set `PAGE_SUBDOMAIN_TARGET` to the name those domains should CNAME to. Without it, emails link to `BETTER_AUTH_URL`.
- Email, file storage and the rest are optional; see `.env.example`.
- Without Docker: `bun install`, `bun run --cwd apps/web build`, then `bun packages/db/src/migrate.ts && bun apps/web/serve.ts`.

## License

[MIT](LICENSE)
