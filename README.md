# upfirst

You pull the latest code, run the app, and it breaks. A package is missing, Redis is off, or there is a database change you haven't applied.

upfirst checks for that before your app starts, and fixes what it can. Put it in front of the command you already use:

```
$ npx upfirst npm run dev

Getting this app ready:
  • 1 package is missing or out of date (zod)
  • redis (port 6379) is not running
  • 1 database change has not been applied (0042_add_teams)
→ npm install --no-save
→ docker compose up -d --wait redis
Apply to myapp on localhost:5432? [Y/n] y
→ npx --no drizzle-kit migrate
✓ Ready (checked packages, settings, services, database, port 3000)
```

Then your command runs as usual. If nothing is missing, you only see the `✓ Ready` line.

**Not on npm yet**, so `npx upfirst` doesn't work today. To try it now, clone this repo, run `npm ci` in it, then use `node /path/to/upfirst/src/cli.js npm run dev` in your own project.

## What it checks

| | Compares | With | Then |
|---|---|---|---|
| **Packages** | the lockfile | `node_modules` | installs them |
| **Settings** | `.env.example` | your `.env` files | shows the lines to add |
| **Services** | local addresses in your `.env` | what is running | starts them from your Docker Compose file |
| **Database** | the migration files | the changes already applied | runs your migration tool |
| **Port** | the port your app uses | what is already using it | shows the command to stop it |
| **Node** | `engines` or `.nvmrc` | your version | tells you which one to switch to |

Works with npm, pnpm, yarn and bun, and with Prisma, Drizzle and Knex on Postgres. Monorepos work too.

## Commands

```
npx upfirst npm run dev    check, fix, then run the command
npx upfirst                check and fix only
npx upfirst --check        only look, change nothing (exit code 1 if something is missing)
npx upfirst --yes          don't ask before changing the database
```

## What it won't do

- Edit your `.env` file.
- Change a database that isn't on `localhost`. If you reach a remote database through a tunnel, it looks local, so answer no when it asks.
- Change a database that already has tables without asking, unless you use `--yes`.
- Touch a database that looks like another project's.
- Stop another program.

## Limits

- No MySQL, SQLite, MongoDB or Prisma 8.
- No `db push` projects. It needs migration files.
- No Yarn Plug'n'Play.
- It can't tell when a setting has the wrong value, or is missing from `.env.example`.
- It checks your computer, not the inside of a container.
- The database check has only been tested on Linux.

If it finds something it can't check, it says so.

## Options

In `package.json`:

```json
{
  "upfirst": {
    "skip": ["REDIS_URL", "node"],
    "database": "npm run db:migrate"
  }
}
```

`skip` takes a check (`packages`, `settings`, `services`, `database`, `port`, `node`), a setting name or a service name. `database` replaces the migration command.

## License

MIT
