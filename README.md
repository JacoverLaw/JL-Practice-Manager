# JL Practice Manager

Practice management and accounting for Jacover Law, self-hosted. Built with Nuxt 4, Nuxt UI and PostgreSQL.

This repository currently holds **Phase 0, the foundation**: sign-in, roles, the audit log, the app shell and deployment files. Practice, billing, trust and accounting modules arrive in later phases.

## What is here

- **Sign-in** with email and password, plus two-step sign-in with an authenticator app. Passkeys are planned and not built yet.
- **Two roles.** Owner sees everything. Accountant sees only Accounting and Reports. The rule lives in `shared/roles.ts` and is enforced on both the server and the pages.
- **Audit log.** Every sign-in and change is recorded. Database triggers reject any update, delete or truncate of the log.
- **App shell.** Sidebar navigation, command palette (Cmd+K), and placeholder pages for modules that later phases deliver.
- **No outside requests.** Fonts and icons are bundled, so pages load without contacting any third-party service.

## Run it locally

Requires Node 22, pnpm and PostgreSQL.

```sh
pnpm install
cp .env.example .env        # then fill in the three values
pnpm db:migrate
pnpm user:create --email you@example.com --name "Your Name" --role owner
pnpm dev
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the app with hot reload |
| `pnpm build` | Build for production into `.output` |
| `pnpm test` | Run tests. Set `TEST_DATABASE_URL` to a scratch database to include the database tests, which wipe that database |
| `pnpm typecheck` | Check types |
| `pnpm db:generate` | Create a migration after changing `server/db/schema.ts` |
| `pnpm db:migrate` | Apply migrations. The server also applies them on start |
| `pnpm user:create` | Create a user |

## Layout

```
app/        Pages, layouts and components (Nuxt UI)
server/     API routes, database schema and migrations
shared/     Code used by both, such as role rules
scripts/    Command-line tools
deploy/     Docker Compose, backup and restore scripts for the Mac Mini
docs/       Deployment guide
tests/      Automated tests
```

## Deploying

See [docs/DEPLOY.md](docs/DEPLOY.md).
