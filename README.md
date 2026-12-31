# CloakWP Local

CloakWP Local runs WordPress on your computer so you can build new sites and quickly test changes before you deploy to the cloud.

To test a PHP change in your theme or plugin, save the file and refresh the page. [Xdebug runs separately](#debug-php), so you can step through a request without restarting the site or slowing down every page load.

CloakWP Local is [fully open source](https://github.com/cloak-labs/cloakwp-local). The [config is plain JavaScript](#change-a-project-default) that you commit alongside your site. Your team can run `npx cloakwp-local up` in every project, and you decide what it does in each one. Import your agency's defaults, then pin a different PHP version for one site or add a WP-CLI check after startup.

A coding agent can preview those steps with `npx cloakwp-local --dry-run up` or [check for port conflicts](#everyday-commands) with `npx cloakwp-local --json doctor`. Both commands return JSON.

[Install](#install-cloakwp-local) · [Start an existing site](#start-an-existing-site) · [Create a fresh site](#create-a-fresh-site) · [Test a database change](#before-trying-a-plugin-or-database-change) · [Compare local WordPress tools](#how-it-compares)

## Install CloakWP Local

CloakWP Local runs classic WordPress, Bedrock, CloakWP Bedrock and subdirectory multisite with Docker Compose. Edit files on your computer, run WP-CLI and Composer with the site's PHP version, and check PHP mail in a local inbox.

**Coming from Spinup Local WP?** [Check the Compose project name and database path first](docs/configuration.md#upgrade-from-spinup-local-wp). The original `@cloakwp/spinup-local-wp` package remains available. Its successor, `@cloakwp/local`, includes both `cloakwp-local` and `spinup-local-wp`.

Use Node 24 or newer for the default Portless HTTPS setup, Docker Engine 25 or newer and a recent Compose plugin. On Node 20 or 22, use HTTP or your own proxy provider. The stack uses [health check start intervals](https://docs.docker.com/reference/dockerfile/#healthcheck), profiles and `up --wait`. You can use Docker Desktop or a local Linux engine. The containers supply PHP, Composer and WP-CLI.

Install the CLI as a development dependency in your project. When upgrading, remove the old package first because both packages provide the `spinup-local-wp` executable.

```sh
npm install --save-dev @cloakwp/local
npx cloakwp-local --help
```

With a linked workspace dependency, use `pnpm exec cloakwp-local` after installing workspace dependencies. For a direct checkout, call `node /path/to/cloakwp-local/bin/cloakwp-local.js` from your WordPress project.

## Start an existing site

1. Check your development environment. Point WordPress at the Compose hostname `mysql` with your local database name, username and password. Match the site's home URL to the HTTP port or local HTTPS proxy. Existing WordPress settings and content stay under your control.
2. For a Composer project, run `npx cloakwp-local composer install`. This also works before the site starts.
3. Run the checks and start the site.

```sh
npx cloakwp-local config
npx cloakwp-local doctor
npx cloakwp-local up
npx cloakwp-local wp core version
```

Open the HTTPS address printed by `up`. [Portless](docs/workflows.md#pick-the-url-first) maps it to Nginx on [127.0.0.1:8080](http://127.0.0.1:8080) by default. The first start may ask to trust its local certificate authority. Set `proxy: false` for HTTP only. For PHP 8.3 and 8.4, [Local checks for a prebuilt image](docs/workflows.md#choose-a-php-runtime) and builds locally if the image is unavailable.

[Mailpit](http://127.0.0.1:8025) captures PHP mail. Configure SMTP plugins to use `mailhog:1025` inside the stack. The hostname stays compatible with Spinup. Plugins configured with an external mail API or SMTP server can still send real email.

An existing checkout needs its own database import or WordPress installation. `up` starts the services without installing WordPress or editing your files. See the [configuration guide](docs/configuration.md) for database settings, paths, custom ports and migration steps.

## Create a fresh site

From a directory where the CLI is installed, choose a folder that doesn't exist yet.

```sh
npx cloakwp-local create demo
npx cloakwp-local --root demo status
npx cloakwp-local --root demo wp option get home
npx cloakwp-local --root demo down
```

`create` checks for free ports, saves the chosen ports and a unique project name, generates database credentials and WordPress salts, starts the stack and downloads core into `public/`. [WP-CLI generates an admin password](https://developer.wordpress.org/cli/commands/core/install/). Save it from the terminal and sign in as `admin` at the printed URL. The example opens at `https://demo.localhost`. Choose another name with `create demo --hostname=shop` or use `create demo --no-proxy --port=8085` for HTTP.

The generated site is a sandbox. Its `.gitignore` excludes WordPress, including changes inside `public/`, and the two files containing credentials. Use your own source-controlled checkout for plugin or theme development. The database lives in a Compose volume. `down` keeps it. **Adding `--volumes` to down deletes the named database volume.**

## Before trying a plugin or database change

Pause writes to the local database. Save a snapshot and test that it imports.

```sh
npx cloakwp-local --root demo snapshot save clean
npx cloakwp-local --root demo snapshot verify clean
```

To undo database changes, run `npx cloakwp-local --root demo snapshot restore clean --yes`. Local verifies the snapshot, saves a recovery copy of the current tables and checks the restored database. [Review what snapshots cover](docs/workflows.md#save-a-restore-point) before using them on an existing project.

## Everyday commands

Place CloakWP Local options before the command. Tool arguments after it pass through as separate arguments. Use `npx` or `pnpm exec` for project-local installations.

| Command                                         | What it does                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `cloakwp-local init`                            | Writes an editable config and a sample `health` command. Keeps any config already present.         |
| `cloakwp-local --json config`                   | Prints resolved settings and commands, excluding the process environment and database credentials. |
| `cloakwp-local --json doctor`                   | Checks paths, core files, Compose, the daemon and host ports. Errors set a nonzero exit code.      |
| `cloakwp-local --dry-run up`                    | Shows the command plan without running hooks or subprocesses.                                      |
| `cloakwp-local up`                              | Starts services in the background and waits for health checks. `start` is an alias.                |
| `cloakwp-local rebuild`                         | Rebuilds images and recreates running services.                                                    |
| `cloakwp-local status`                          | Lists containers and published ports. `ps` is an alias.                                            |
| `cloakwp-local logs -f wordpress`               | Follows the PHP logs.                                                                              |
| `cloakwp-local wp plugin list --format=json`    | Runs WP-CLI using the resolved core path.                                                          |
| `cloakwp-local wp-debug option get home`        | Runs one WP-CLI command through Xdebug.                                                            |
| `cloakwp-local php -v` or `cloakwp-local shell` | Runs PHP or opens a shell in the WordPress container.                                              |
| `cloakwp-local composer install`                | Runs a disposable Composer container using the same PHP build.                                     |
| `cloakwp-local reload`                          | Sends USR2 to the enabled PHP pools for a graceful reload.                                         |
| `cloakwp-local restart`, `stop`, `down`         | Restart, stop or remove containers and networks.                                                   |
| `cloakwp-local dc up -d --remove-orphans`       | Passes a native command to Compose. `compose` and `docker-compose` are aliases.                    |

## Change a project default

Run `cloakwp-local init` and edit `cloakwp.local.mjs`. This example sets up `https://studio.localhost`, turns off the mail service, changes the HTTP port, adds a command and checks the installation after startup.

```js
import { defineConfig } from "@cloakwp/local";

export default defineConfig({
  proxy: { hostname: "studio" },
  ports: { http: 8085 },
  features: { mail: false },
  commands: {
    up: ({ defaults }, args) => [
      ...defaults.up(args),
      ...defaults.wp(["core", "is-installed"]),
    ],
    plugins: ({ defaults }, args) => defaults.wp(["plugin", "list", ...args]),
  },
});
```

`cloakwp-local plugins --status=active` now uses your project command. You can replace any stack command, add or replace Compose files, or supply the runner that executes each step. You can also [replace Portless with your own HTTPS provider](docs/workflows.md#replace-portless). See [configuration and extension examples](docs/configuration.md) and [the design review](docs/design.md).

## Debug PHP

Ordinary requests run with Xdebug off. Nginx sends requests with a debugging or profiling trigger to a separate pool of PHP workers that start on demand. Both pools use the same files and database.

Map `/var/www/html` to your WordPress directory in the IDE and listen on port 9003. Use a browser debugger extension or append `?XDEBUG_SESSION_START=editor` to the URL. The session cookie sends subsequent requests, including editor AJAX, to the debug pool. Visit `?XDEBUG_SESSION_STOP=1` to stop.

Nginx checks query and cookie names. Body-only triggers stay on the ordinary pool. `XDEBUG_TRIGGER` can start profiling as well as step debugging. Use the session cookie for step debugging alone. You can disable the debug service with `features.debug: false`.

We [tested this setup on three sites](https://github.com/cloak-labs/cloakwp-local/pull/2). On the two that previously ran Xdebug on admin requests, the median time to serve the editor's HTML fell by about 44%. The third already had Xdebug off for those requests and showed no consistent change. These timings exclude browser rendering.

## If something goes wrong

- **Wrong site or an empty database.** Check the project, database directory and web root in `config` before importing anything. A different Compose project has its own volume.
- **A port is busy.** Run `doctor`, change the relevant port and update the site's home URL if needed. A local HTTPS proxy can keep its public URL while forwarding to another port.
- **Uploads or CLI files have the wrong owner.** Check the owner of the affected host directory. On Linux, use `user` for CLI writes and grant the PHP worker write access only where needed.
- **A fresh installation stopped halfway.** Enter the new folder and run `doctor` and `up`. Run `wp core download` if core is missing. If `wp core is-installed` reports an uninstalled site, run `wp core install --url=SITE_URL --title=Local --admin_user=admin --admin_email=admin@example.test --skip-email` replacing `SITE_URL` with the URL from `config`. Prefix these commands with `cloakwp-local`.
- **Changed a Dockerfile or PHP version.** Run `rebuild` without service arguments to refresh all enabled services and the Composer image.

## How it compares

| Tool                                                                                                            | When it's a good fit                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CloakWP Local**                                                                                               | Your team builds WordPress sites every day and wants a shared Docker setup you can adapt in JavaScript. Each project can [replace built-in commands](docs/configuration.md#build-or-replace-commands) or [use its own HTTPS proxy](docs/workflows.md#replace-portless). |
| [Local](https://localwp.com/) or [DevKinsta](https://kinsta.com/devkinsta/)                                     | You prefer a desktop app that connects to your host. Local works with WP Engine and Flywheel. DevKinsta lets you push changes to Kinsta staging.                                                                                                                        |
| [WordPress Studio](https://github.com/Automattic/studio)                                                        | You want to run WordPress without Docker and manage sites from a desktop app, the CLI or an agent connected through MCP.                                                                                                                                                |
| [WordPress Playground](https://wordpress.org/playground/)                                                       | You want to try a theme or plugin in your browser or share a demo that others can recreate with a [Blueprint](https://developer.wordpress.org/playground/blueprints/).                                                                                                  |
| [`wp-env`](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-env/)                | You're developing a plugin or theme and want to test it against different WordPress versions using `.wp-env.json`.                                                                                                                                                      |
| [DDEV](https://docs.ddev.com/en/stable/users/usage/architecture/) or [Lando](https://docs.lando.dev/landofile/) | You work across several frameworks and want to configure each project's services in YAML.                                                                                                                                                                               |
