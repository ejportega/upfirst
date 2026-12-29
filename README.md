# upfirst

**You pull the latest code, start the app, and it breaks. Put `upfirst` in front of the command and see what's missing first.**

```
$ npx upfirst npm run dev

Getting this app ready:
  • 1 package is missing or out of date (stripe)
  • cache (port 6379) is not running
  • 1 database change has not been applied (02_refunds.js)
→ npm install --no-save
→ docker compose up -d --wait cache
Apply to shop on localhost:5432? [Y/n] y
→ npx --no knex migrate:latest
✓ Ready (checked packages, settings, services, database, port 3000)

Shop is running on http://localhost:3000
```

When nothing is missing, it prints `✓ Ready` with what it checked, and starts your app. There is nothing to set up.

It is for running an app on your own computer. The app's database, cache and other services can be in Docker.

> **Not on npm yet**, so `npx upfirst` doesn't work today. To try it now, clone this repo, run `npm ci` in it, then use `node /path/to/upfirst/src/cli.js npm run dev` in your own project.

## What it checks

It compares what the project says it needs with what is really on your machine.

| | The project says | Your machine says | What upfirst does |
|---|---|---|---|
| **Packages** | the lockfile | what is installed in `node_modules` | runs your package manager's install, without changing the lockfile |
| **Settings** | `.env.example` | your `.env` files | shows you the lines to add |
| **Services** | local addresses in your `.env` | does anything answer there? | starts that service from your Docker Compose file |
| **Database** | the migration files | the list your database keeps of applied changes | runs your migration tool, and asks first if there are tables in it |
| **Port** | the port your app will use | is something already using it? | tells you what it is and the command to stop it |
| **Node** | `engines` in `package.json`, `.nvmrc` | the version you are running | tells you |

It works with npm, pnpm, yarn and bun, with Prisma, Drizzle and Knex on Postgres, and in repos with several apps.

## Use it

```
npx upfirst npm run dev    check, fix what it can, then run the command
npx upfirst                check and fix, without starting anything
npx upfirst --check        only look, change nothing (exit code 1 if something is missing)
```

Prefer `npx upfirst npm run dev` over putting `upfirst` inside your `dev` script. On a fresh clone nothing is installed yet, so the script couldn't find it.

If only you can fix something, such as a setting or a busy port, it tells you and still starts your app. If a step it runs fails, it shows the error and doesn't start the app.

## What it will never do

- **Change your `.env` file.** It shows the lines, and you add them.
- **Change a database that isn't on your machine.** It tells you what is missing and stops there.
- **Change a database with tables in it without asking.** It asks every time. `--yes` answers yes for you.
- **Touch another project's database.** Two projects often share an address such as `localhost:5432`. If none of the changes applied to a database are in this project, it leaves that database alone and tells you.
- **Stop another program.** It gives you the command and leaves the choice to you.
- **Send anything anywhere.** There is no account and no tracking.

"On your machine" means the address is `localhost`. If you use a tunnel that makes a remote database look local, answer no when it asks.

## What it can't see

When it finds something it can't check, it says so next to what it did check.

- Bugs in the code. It only checks the setup.
- A setting nobody added to `.env.example`, or a value that is wrong.
- Settings kept in YAML or other files, or in a secrets tool. It reads `.env` files and your terminal.
- Database changes on MySQL, SQLite or MongoDB, or with Prisma 8.
- Projects that use `db push` instead of migration files.
- Yarn Plug'n'Play packages.
- Packages the project no longer uses. They stay installed, and do no harm.
- A port your app picks in its own code.
- An app that runs inside a container itself, or in Kubernetes. It checks your computer, not the inside of the container.

## How it was tested

- **Packages:** in 12 open source projects, older versions of the code were checked out one after another, and upfirst's answer was compared with what npm, pnpm, yarn or bun said or did.
- **Database:** over the real migration history of 7 open source apps, upfirst named the same missing changes as `prisma migrate status` in 132 of 132 comparisons. The names were real, and the changes themselves were left empty. Drizzle and Knex were compared with their own tools in smaller projects.
- **Services:** with real Postgres and Redis containers.

It has only been run on Linux so far.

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

`skip` takes a check (`packages`, `settings`, `services`, `database`, `port`, `node`), a setting name or a service name. `database` replaces the migration command.

## License

MIT
