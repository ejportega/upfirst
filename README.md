# upfirst

**Stop fixing your dev setup one error at a time.**

Put `upfirst` in front of the command that starts your app. It finds missing packages, stopped services and database changes you don't have yet, asks before each fix, then starts your app.

![upfirst finds a missing package, a stopped Redis and a new database change. It asks before fixing each one, then starts the app.](docs/run.svg)

<p align="center"><sub>A real run on a small demo app, after pulling new code. Some output of the commands is left out.</sub></p>

## Quick start

You need Node 20 or newer, and [Bun](https://bun.sh) to install it:

```sh
git clone https://github.com/ejportega/upfirst
cd upfirst
bun install
bun link
```

Then go to your own project and start it the way you always do, with `upfirst` in front:

```sh
upfirst bun run dev     # or npm run dev, pnpm dev, yarn dev
```

There's nothing to configure, and your project doesn't change.

## Why use it

- **You see the problems together.** Without it, you fix the package error, then hit the Redis error, then the database error.
- **It asks first.** You see the exact command before it runs, and its output while it runs. Say no, and it skips that fix and still starts your app.
- **It checks what's really there.** It compares your lockfile with `node_modules`, tries to reach each service, and asks your database which changes it already has.
- **It works on code you just cloned.** It reads the files the project already has, so nobody has to set it up first.
- **It stays out of the way.** When nothing is missing, you get one line, `✓ Ready`, and your app starts.

## What it checks

| Looks for | Where | What it does |
| --- | --- | --- |
| Missing, old or half-installed packages | Your lockfile and `node_modules` | Installs them with npm, pnpm, yarn or Bun |
| Services that are off | `localhost` addresses in your `.env` | Starts them with Docker Compose |
| Database changes you don't have yet | Prisma, Drizzle or Knex migrations, and your local Postgres | Runs the migrations |
| Missing settings | `.env.example` and your `.env` | Lists them, and you add them |
| A port that's taken | The port your app uses | Shows the command to free it |
| The wrong Node version | `package.json`, `.nvmrc` and `.node-version` | Tells you which one to use |

It never edits your `.env`, stops another program or changes a database that isn't on `localhost`.

## Commands and settings

```sh
upfirst bun run dev    # check, fix, then start your app
upfirst                # check and fix, without starting anything
upfirst --check        # only show what is missing
upfirst --yes          # fix without asking, for scripts
```

The defaults work without changes. To skip a check or use your own migration command, add this to `package.json`:

```json
"upfirst": { "skip": ["node", "REDIS_URL"], "database": "bun run db:migrate" }
```

<details>
<summary>How is this different from mise?</summary>

[mise](https://mise.jdx.dev) installs tools such as Node, and can install packages and start services too, once you describe them in a `mise.toml`. upfirst needs no config, and also finds the migrations your database is missing. You can use both.

</details>

## Limits

- **Database:** no MySQL, SQLite, MongoDB, Prisma 8, or `db push` without migration files. On a Mac, it has only been tested with Prisma.
- **Packages:** no Yarn Plug'n'Play. Bun, yarn 4 and pnpm 9 can leave no sign that an install was cut off, so with those upfirst only knows about installs it started itself.
- **Tunnels:** if you reach a remote database through a tunnel, it looks local to upfirst. Answer no when it asks, and don't use `--yes` there.

## License

[MIT](LICENSE)
