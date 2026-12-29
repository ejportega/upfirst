# upfirst

**You pull the latest code, start the app, and it breaks. Put `upfirst` in front of the command and it doesn't.**

```
$ npx upfirst npm run dev

Getting this app ready:
  • 3 packages are missing or out of date (stripe, zod, ms)
  • 1 new setting missing from .env: STRIPE_KEY
  • cache (port 6379) is not running
→ npm install
→ updated .env
  You still need to fill in: STRIPE_KEY
→ docker compose -f docker-compose.dev.yml up -d --wait cache
  • 1 database change has not been applied (0042_refunds)
→ npx drizzle-kit migrate
✓ Ready

> next dev
```

When nothing is missing, it prints `✓ Ready` and starts your app.

There is nothing to set up. It works on a fresh clone too.

It is for running an app on your own computer. The app's database, cache and other services can be in Docker.

## What it checks

It compares what the project says it needs with what is really on your machine.

| | The project says | Your machine says | The fix |
|---|---|---|---|
| **Packages** | the lockfile | what is installed in `node_modules` | runs your package manager's install |
| **Settings** | `.env.example` | `.env`, `.env.local` | adds new ones with a default, and lists the ones you must fill in |
| **Services** | local addresses in your `.env` | does anything answer there? | starts that service from your Docker Compose file |
| **Database** | migration files | the list your database keeps of applied changes | runs your migration tool |
| **Port** | the port your app will use | is something already using it? | tells you what it is, where it runs and the command to stop it |
| **Node** | `engines` in `package.json`, `.nvmrc` | the version you are running | tells you |

It works with npm, pnpm, yarn and bun, with Prisma, Drizzle and Knex on Postgres, and in repos with several apps.

## Use it

```
npx upfirst npm run dev    check, fix, then run the command
npx upfirst                check and fix, without starting anything
npx upfirst --check        only look, change nothing (exit code 1 if something is missing)
```

Prefer `npx upfirst npm run dev` over putting `upfirst` inside your `dev` script. On a fresh clone nothing is installed yet, so the script couldn't find it.

## What it will never do

- **Change a database that isn't on your machine.** It tells you what is missing and stops there.
- **Change a local database without asking.** It asks the first time, and remembers your answer for that database only. An empty database has nothing to lose, so it doesn't ask there.
- **Touch another project's database.** Two projects often share an address such as `localhost:5432`. If none of the changes applied to a database are in this project, it leaves that database alone and tells you.
- **Stop another program.** It gives you the command and leaves the choice to you.
- **Overwrite a setting.** It only adds lines to `.env`.
- **Start your app after a failed step.** It shows you the error instead.
- **Send anything anywhere.** There is no account and no tracking.

"On your machine" means the address is `localhost`. If you use a tunnel that makes a remote database look local, answer no when it asks.

## What it can't see

- Bugs in the code. It only checks the setup.
- A setting nobody added to `.env.example`.
- A secret you left empty. It tells you once, and adds it to `.env` as a comment.
- Database changes on MySQL, SQLite or MongoDB.
- Projects that use `db push` instead of migration files.
- Yarn Plug'n'Play packages.
- A port your app picks in its own code. It looks in your script, `PORT`, your app's address in `.env` and the usual port of your framework.
- Settings kept in YAML or other files. It reads `.env` files and your terminal, so tools that pass settings through the terminal work.
- An app that runs inside a container itself, or in Kubernetes. It checks your computer, not the inside of the container.

When it finds database changes but can't check them, it says so under `✓ Ready`.

## Options

In `package.json`, if you need them:

```json
{
  "upfirst": {
    "skip": ["REDIS_URL", "node"],
    "database": "npm run db:migrate"
  }
}
```

`skip` takes a check (`packages`, `env`, `services`, `database`, `port`, `node`), a setting name or a service name. `database` replaces the migration command.

`--yes` allows changes to the local database without asking.

## License

MIT
