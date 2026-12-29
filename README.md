# upfirst

You run `git pull`, then start your app:

```
$ bun run dev
error: Cannot find package 'zod'
```

You install it and try again:

```
$ bun run dev
error: connect ECONNREFUSED 127.0.0.1:6379
```

You start Redis and try again:

```
$ bun run dev
error: column "team_id" does not exist
```

With upfirst, you run one command. It finds all three problems, fixes them, then starts your app:

```
$ upfirst bun run dev
Getting this app ready:
  • 1 package is missing or out of date (zod)
  • redis (port 6379) is not running
  • 1 database change has not been applied (0001_add_teams)
→ bun install --frozen-lockfile
→ docker compose up -d --wait redis
Apply to myapp on localhost:5432? [Y/n] y
→ bunx --no-install drizzle-kit migrate
✓ Ready (checked packages, settings, services, database)
Listening on http://localhost:3000
```

If nothing is missing, it prints `✓ Ready` and starts your app.

## Install

It isn't on npm yet, so install it from a clone:

```
git clone https://github.com/ejportega/upfirst.git
cd upfirst
bun install
bun link
```

Then put `upfirst` in front of the command you use in your own project: `upfirst bun run dev`, `upfirst npm run dev`, `upfirst pnpm dev`. You need Node 20 or newer.

## What it checks

- **Packages:** installs what your lockfile has and `node_modules` doesn't. Works with npm, pnpm, yarn and bun.
- **Services:** finds the `localhost` addresses in your `.env`, and starts the ones that are off with Docker Compose.
- **Database:** runs Prisma, Drizzle or Knex migrations that your local Postgres doesn't have yet.
- **Settings:** lists what is in `.env.example` but not in your `.env`. You add them yourself.
- **Port:** if another program is using your app's port, shows the command to stop it.
- **Node:** tells you if the project needs a different version.

It never edits your `.env`, stops another program or changes a database that isn't on `localhost`. It asks before it changes a database that already has tables.

## Options

```
upfirst           check and fix, without starting anything
upfirst --check   only show what is missing
upfirst --yes     don't ask before changing the database
```

To skip a check or use your own migration command, add this to `package.json`:

```json
"upfirst": { "skip": ["node", "REDIS_URL"], "database": "bun run db:migrate" }
```

## Limits

The database check doesn't support MySQL, SQLite, MongoDB, Prisma 8, or `db push` without migration files, and it has only been tested on Linux. The packages check doesn't support Yarn Plug'n'Play.

If you reach a remote database through a tunnel, it looks local to upfirst. Answer no when it asks, and don't use `--yes` there.

## License

MIT
