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

Three errors, one after another, and you haven't written any code yet.

upfirst finds all of it at once, asks before each fix, then starts your app:

```
$ upfirst bun run dev
Getting this app ready:
  • 1 package is missing or out of date (zod)
  • redis (port 6379) is not running
  • 1 database change has not been applied (0001_add_teams)
Run bun install --frozen-lockfile? [Y/n] y
Run docker compose up -d --wait redis? [Y/n] y
Run bunx --no-install drizzle-kit migrate on myapp at localhost:5432? [Y/n] y
✓ Ready (checked packages, settings, services, database)
Listening on http://localhost:3000
```

(Each command's own output is left out here. You see it live.)

When nothing is missing, you get one line, `✓ Ready`, and your app starts.

## Does it work on a real project?

We tried it on [Documenso](https://github.com/documenso/documenso), an open source app with over 2,000 packages, a database, Redis and a mail server.

First, a new clone whose install had been cut off halfway. upfirst noticed, installed the packages again, started the services, applied all 165 database changes and started the app.

Then we switched to newer code, the way a `git pull` would. This is what it found:

```
Getting this app ready:
  • 193 packages are missing or out of date (tailwindcss, @aws-sdk/xml-builder, semver, …)
  • redis (port 63790) is not running
  • 9 database changes have not been applied (20260910120000_add_allow_document_rejection_setting, 20260922002213_add_envelope_contents, …)
```

We checked all three by hand, and they were right. Documenso needed no setup for upfirst. It read the files that were already there.

It wasn't all smooth. Two of the tools Documenso uses gave trouble on a computer with Node 26, and we had to work around them. So now, when a step fails, upfirst tells you if the project uses a different Node version than you do.

## Install

It isn't on npm yet, so install it from a clone:

```
git clone https://github.com/ejportega/upfirst.git
cd upfirst
bun install
bun link
```

Then go to your own project and put `upfirst` in front of the command you already use:

```
upfirst bun run dev
upfirst npm run dev
upfirst pnpm dev
```

You need Node 20 or newer. The project itself doesn't change, so it also works on code that isn't yours.

## What it checks

| | What it does |
|---|---|
| **Packages** | Compares `node_modules` with your lockfile, and installs what is missing, old or half-installed. Works with npm, pnpm, yarn and bun. |
| **Services** | Finds the `localhost` addresses in your `.env`, and starts the ones that are off with Docker Compose. |
| **Database** | Runs the Prisma, Drizzle or Knex migrations that your local Postgres doesn't have yet. |
| **Settings** | Lists what is in `.env.example` but not in your `.env`. You add them yourself. |
| **Port** | If another program is using your app's port, shows the command to stop it. |
| **Node** | Tells you if the project needs a different version. |

## What it won't do

- Run a command without asking, unless you use `--yes`.
- Edit your `.env`.
- Stop another program.
- Change a database that isn't on `localhost`.

If you say no to a fix, it skips that one and still starts your app.

## Options

```
upfirst           check and fix, without starting anything
upfirst --check   only show what is missing
upfirst --yes     fix without asking, for scripts
```

To skip a check or use your own migration command, add this to `package.json`:

```json
"upfirst": { "skip": ["node", "REDIS_URL"], "database": "bun run db:migrate" }
```

## How is this different from mise?

[mise](https://mise.jdx.dev) installs tools such as Node, and can install packages and start services too, once you describe them in a `mise.toml`. upfirst needs no config. It looks at the files your project already has and at what is really on your computer, including which migrations your database is missing. You can use both.

## Limits

- **Database:** no MySQL, SQLite, MongoDB, Prisma 8, or `db push` without migration files. On a Mac, it has only been tested with Prisma.
- **Packages:** no Yarn Plug'n'Play. bun, yarn 4 and pnpm 9 can leave no sign that an install was cut off, so with those upfirst only knows about installs it started itself.
- **Tunnels:** if you reach a remote database through a tunnel, it looks local to upfirst. Answer no when it asks, and don't use `--yes` there.

## License

MIT
