# CloakWP Local

CloakWP Local runs WordPress on your computer. It's built for sites you keep working on over time. Stop a site today and come back months later to the same posts, settings, uploads and code.

It's [fully open source](https://github.com/cloak-labs/cloakwp-local), and your [coding agent](#everyday-commands) can start a site and run the same checks you do from the terminal. Your team can [share defaults across projects](docs/configuration.md#share-defaults-across-sites) and tailor the setup to each site in plain JavaScript.

## How it compares to alternatives

| Tool                                                                                                            | When it's a good fit                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CloakWP Local**                                                                                               | Your team builds WordPress sites every day. You want to keep your Docker/local environment defined in code and versioned with Git (truly agent-native), you want something solid that _just works_ but that is also fully customizable and open-source, and you don't want to be vendor-locked to any particular hosting company when it comes to deploying from local to cloud. |
| [Local](https://localwp.com/) or [DevKinsta](https://kinsta.com/devkinsta/)                                     | If you happen to host with WPEngine, Flywheel, or Kinsta, and don't plan on ever migrating from them, and you prefer a desktop app with a nice UI that connects directly to your cloud host, then consider using Local or DevKinsta.                                                                                                                                             |
| [WordPress Studio](https://github.com/Automattic/studio)                                                        | You want to run WordPress without Docker and manage sites from a desktop app, the CLI or an agent connected through MCP.                                                                                                                                                                                                                                                         |
| [WordPress Playground](https://wordpress.org/playground/)                                                       | You want to try a theme or plugin in your browser or share a demo that others can recreate with a [Blueprint](https://developer.wordpress.org/playground/blueprints/).                                                                                                                                                                                                           |
| [`wp-env`](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-env/)                | You're developing a plugin or theme and want to test it against different WordPress versions using `.wp-env.json`.                                                                                                                                                                                                                                                               |
| [DDEV](https://docs.ddev.com/en/stable/users/usage/architecture/) or [Lando](https://docs.lando.dev/landofile/) | You work across several frameworks and want to configure each project's services in YAML.                                                                                                                                                                                                                                                                                        |

## How it works

The Node.js CLI reads your [project settings](docs/configuration.md#settings) and uses [Docker Compose](docker-compose.yml) to run a separate stack for each project. Here's what happens when you open `https://demo.localhost` with the default setup.

1. **Portless** handles HTTPS on your computer and forwards the request to **NGINX**. NGINX serves static files such as images, CSS and JavaScript directly from your project.
2. For a WordPress page, NGINX passes the request to **PHP-FPM**. WordPress runs your plugins and theme and reads posts and settings from **MariaDB**.
3. If you [trigger Xdebug](#debug-php), NGINX sends that request to a separate PHP-FPM pool. Ordinary requests use the pool where Xdebug is switched off.

**WP-CLI** and **Composer** use the same PHP build as WordPress. **Mailpit** catches mail sent through PHP so you can inspect it locally. You can also enable **phpMyAdmin** to browse the database.

### What persists when you stop a site

Your WordPress files and uploads live in your project folder. Docker mounts that folder into the containers, so you can edit files with your usual tools. MariaDB stores its data in a named Docker volume by default. You can also [reuse an existing database directory](docs/configuration.md#reuse-an-existing-local-database).

Run `npx cloakwp-local down` to remove the containers and `npx cloakwp-local up` to start the same site again. **The files and database survive a normal `down`.** Adding `--volumes` deletes the database volume.

[Install](#install-cloakwp-local) · [Start an existing site](#start-an-existing-site) · [Create a fresh site](#create-a-fresh-site) · [Configure your project](#change-a-project-default) · [Debug PHP](#debug-php) · [Troubleshoot](#if-something-goes-wrong)

## Install CloakWP Local

CloakWP Local supports classic WordPress, [Bedrock](https://roots.io/bedrock/) and subdirectory multisite.

Start Docker Desktop or a local Docker Engine (25 or newer) with a current Compose plugin. Check that `docker compose version` and `docker info` both work.

Use Node 24 or newer for the default [Portless HTTPS setup](docs/workflows.md#pick-the-url-first). On Node 20 or 22, add `CLOAKWP_PROXY=off` to an existing project's `.env.local` for HTTP, or use `create demo --no-proxy` for a new site. An explicit `proxy` setting in the project takes precedence.

Install the CLI as a development dependency in your project.

```sh
npm install --save-dev @cloakwp/local
npx cloakwp-local --help
```

With a linked workspace dependency, use `pnpm exec cloakwp-local` after installing workspace dependencies. For a direct checkout, call `node /path/to/cloakwp-local/bin/cloakwp-local.js` from your WordPress project.

If you don't have a WordPress project yet, [create a fresh site](#create-a-fresh-site).

### Upgrade an existing installation

If your site is running, bring it down **before** updating the package. Docker mounts configuration files directly from the installed package. A package manager can replace those files during an upgrade, leaving the running containers with stale mounts.

```sh
npx cloakwp-local down
npm install --save-dev @cloakwp/local@latest
npx cloakwp-local up
```

If you already upgraded with the site running, run `down` and then `up` to mount the new files. Leave off `--volumes` to keep your database. Use `reload` for changes to an existing PHP configuration file.

When upgrading from 0.3.1, replace `spinup-local-wp` with `cloakwp-local` in scripts. Use `up` for `start`, `status` for `ps` and `dc` for `compose` or `docker-compose`.

## Start an existing site

Run these commands from the project root. For a site in a subfolder, include the path in each command, as in `npx cloakwp-local --root backend config`.

1. Run `npx cloakwp-local config`. Check **Site**, **Web root**, **Core** and **Database**. [Match the paths and credentials](docs/configuration.md#connect-an-existing-site) to your checkout before starting MariaDB. WordPress should connect to `mysql` and use the local site URL.
2. If the site uses Composer, run `npx cloakwp-local composer install` to install its dependencies, including WordPress core on Bedrock.
3. Check the setup and start the services.

```sh
npx cloakwp-local doctor
npx cloakwp-local up
```

`up` leaves your files and content alone. An empty database still needs [a local import or WordPress installation](docs/configuration.md#load-the-database). Once the database is ready, check the site address with `npx cloakwp-local wp option get home` and open the URL printed by `up`.

Portless forwards HTTPS to NGINX on [127.0.0.1:8080](http://127.0.0.1:8080) by default. The first start may ask you to trust its local certificate authority. For PHP 8.3 and 8.4, [CloakWP Local checks for a prebuilt image](docs/workflows.md#choose-a-php-runtime) and builds locally if the image is unavailable.

[Mailpit](http://127.0.0.1:8025) captures PHP mail on the default ports. Configure SMTP plugins to use `mailhog:1025` inside the stack. Plugins configured with an external mail API or SMTP server can still send real email.

## Create a fresh site

From a directory where the CLI is installed, choose a folder that doesn't exist yet.

```sh
npx cloakwp-local create demo
npx cloakwp-local --root demo status
npx cloakwp-local --root demo wp option get home
```

`create` checks for free ports, saves the chosen ports and a unique project name, generates database credentials and WordPress salts, starts the stack and downloads core into `public/`. [WP-CLI generates an admin password](https://developer.wordpress.org/cli/commands/core/install/). Save it from the terminal and sign in as `admin` at the printed URL. The example opens at `https://demo.localhost`. Choose another name with `create demo --hostname=shop` or use `create demo --no-proxy --port=8085` for HTTP.

The generated `.gitignore` excludes `public/` and the two files containing credentials. If you're building a plugin or theme inside `public/`, make sure you track its source in Git.

To [stop and resume the site](#what-persists-when-you-stop-a-site) from the parent folder, run `npx cloakwp-local --root demo down` and later `npx cloakwp-local --root demo up`.

## Before trying a plugin or database change

With the demo running, pause writes to its database. These commands save a snapshot and test the import in a temporary database. For a project you're already in, omit `--root demo`.

```sh
npx cloakwp-local --root demo snapshot save clean
npx cloakwp-local --root demo snapshot verify clean
```

A snapshot covers the database only. Keep a separate copy of any files you change. To undo database changes, run `npx cloakwp-local --root demo snapshot restore clean --yes`. Local verifies the snapshot, saves a recovery copy of the current tables and checks the restored database. [Review what snapshots cover](docs/workflows.md#save-a-restore-point) before using them on an existing project.

## Move a site between environments

For migrations between local, staging and production, we recommend [wp-teleport](https://github.com/cloak-labs/wp-teleport). It can copy the database and uploads together and update URLs for the destination. [Preview a copy from staging](docs/workflows.md#move-a-site-between-environments) to see what would change on your computer.

## Everyday commands

Run the remaining examples from the site folder (`cd demo` if you created the demo). Place CloakWP Local options before the command. Arguments after it go to the tool you're running.

A coding agent can discover your project commands, check for problems and preview the startup steps with these three commands. Each returns JSON. Use them only in projects you trust. Even a dry run loads the project's JavaScript.

```sh
npx cloakwp-local --json config
npx cloakwp-local --json doctor
npx cloakwp-local --dry-run up
```

Prefix the commands in this table with `npx` or `pnpm exec`.

| Command                                         | What it does                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `cloakwp-local init`                            | Writes an editable config and a sample `health` command. Keeps any config already present.         |
| `cloakwp-local --json config`                   | Prints resolved settings and commands, excluding the process environment and database credentials. |
| `cloakwp-local --json doctor`                   | Checks paths, core files, Compose, the daemon and host ports. Errors set a nonzero exit code.      |
| `cloakwp-local --dry-run up`                    | Shows the command plan without running hooks or subprocesses.                                      |
| `cloakwp-local --config local.ci.mjs config`    | Reads a specific config file instead of discovering one in the project root.                       |
| `cloakwp-local up`                              | Starts services in the background and waits for health checks.                                     |
| `cloakwp-local rebuild`                         | Rebuilds images and recreates running services.                                                    |
| `cloakwp-local status`                          | Lists containers and published ports.                                                              |
| `cloakwp-local logs -f wordpress`               | Follows the PHP logs.                                                                              |
| `cloakwp-local wp plugin list --format=json`    | Runs WP-CLI using the resolved core path.                                                          |
| `cloakwp-local wp-debug option get home`        | Runs one WP-CLI command through Xdebug.                                                            |
| `cloakwp-local php -v` or `cloakwp-local shell` | Runs PHP or opens a shell in the WordPress container.                                              |
| `cloakwp-local composer install`                | Runs a disposable Composer container using the same PHP build.                                     |
| `cloakwp-local proxy up` or `proxy down`        | Registers or releases this site's HTTPS route without restarting the containers.                   |
| `cloakwp-local snapshot list`                   | Lists [database snapshots](#before-trying-a-plugin-or-database-change) for this project.           |
| `cloakwp-local reload`                          | Sends USR2 to the enabled PHP pools for a graceful reload.                                         |
| `cloakwp-local restart`, `stop`, `down`         | Restart, stop or remove containers and networks.                                                   |
| `cloakwp-local dc up -d --remove-orphans`       | Passes a native command to Compose.                                                                |

## Change a project default

For changes that only apply on your computer, put settings like `NGINX_HOST_PORT=8085` in a Git-ignored `.env.local`. An explicit value in the project config wins. See the [settings reference](docs/configuration.md#settings) for defaults and environment variables.

For changes everyone should get, edit the config shown by `npx cloakwp-local config`. If it says `defaults`, run `npx cloakwp-local init` to create `cloakwp.local.mjs`. A site made with `create` already has `cloakwp.local.json`. [Keep its generated settings](docs/configuration.md#switch-from-json-to-javascript) if you switch to JavaScript.

This example gives an existing site the address `https://studio.localhost` and checks that WordPress is installed every time you start it. It also adds a shortcut for listing plugins. If the site is running, [release the old route before changing its address](docs/workflows.md#what-happens-on-startup).

```js
import { defineConfig } from "@cloakwp/local";

export default defineConfig({
  proxy: { hostname: "studio" },
  ports: { http: 8085 },
  features: { debug: true, mail: false },
  commands: {
    up: ({ defaults }, args) => [
      ...defaults.up(args),
      ...defaults.wp(["core", "is-installed"]),
    ],
    plugins: ({ defaults }, args) => defaults.wp(["plugin", "list", ...args]),
  },
});
```

Preview the steps with `npx cloakwp-local --dry-run up`. After startup, try `npx cloakwp-local plugins --status=active`.

See [how to apply changes](docs/configuration.md#apply-your-changes), [add services](docs/configuration.md#extend-the-stack), [replace Portless](docs/workflows.md#replace-portless) or [run commands from Node](docs/configuration.md#use-the-library-without-a-terminal).

## Debug PHP

Xdebug is [enabled by default](#change-a-project-default). [In our tests](https://github.com/cloak-labs/cloakwp-local/pull/2), ordinary WordPress requests took about 40% less time with Xdebug in a separate PHP pool than with it enabled on every request.

### Step through a request

Start listening for Xdebug in your editor, set a breakpoint and add `?XDEBUG_SESSION=editor` to the page URL. Only that request will pause. Use `&` instead of `?` if the URL already has a query string.

<details>
<summary>Set up VS Code for the first time</summary>

Install [PHP Debug](https://github.com/xdebug/vscode-php-debug), open the WordPress project folder and save this as `.vscode/launch.json`. If you already have that file, add the entry to your existing `configurations` array.

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Listen for CloakWP Local",
      "type": "php",
      "request": "launch",
      "port": 9003,
      "pathMappings": { "/var/www/html": "${workspaceFolder}" }
    }
  ]
}
```

Select **Listen for CloakWP Local** in **Run and Debug** and press **F5**. If you opened the parent of the demo folder, use `${workspaceFolder}/demo` in the mapping. Other editors use the same port and map `/var/www/html` to the directory set by `wordpress`.

</details>

To catch a bug when you save a post, add `&XDEBUG_SESSION_START=editor` to the end of the post editor URL. Now Xdebug can pause on the background request that saves the post. Visit the home page with `?XDEBUG_SESSION_STOP=1` to [end the session](https://xdebug.org/docs/step_debug).

For WP-CLI, try `npx cloakwp-local wp-debug option get home`. This runs just that command with the debugger.

### Profile a slow page

Run a single GET against a running project with debugging enabled. If you just upgraded Local, [recreate the containers](#upgrade-an-existing-installation) so the debug pool uses the new profile filenames.

```sh
npx cloakwp-local --json profile /wp-json/wp/v2/pages/42
npx cloakwp-local --json profile /wp-json/wp/v2/pages/42 --focus apply_filters --limit 12
```

Use a site path, including a multisite prefix or query string as needed. Local sends the configured host over loopback and triggers only the profiler. It rejects redirects and discards the response body. The CLI uses anonymous requests. Use a trusted development database and a read-only route.

Read `topSelf` to find where PHP spent time inside functions. `topCalls` shows the caller's file and line, including time spent in the callee's children. Inclusive times overlap and recursion can push the sum above the request total. `localSelf`, `localCalls` and `localMemory` narrow the rankings to mounted packages, themes, mu-plugins and classic WordPress plugins outside vendor directories. Paths are relative to the Local project. Use `--filter TEXT` to match a file or function, `--focus TEXT` for callers and callees, and `--limit N` to set each list's size (default 8, maximum 50).

`peakUsedBytes` is peak PHP memory in use. `positiveSelfBytes` adds positive per-call changes, ignoring releases. It can exceed the peak. A high value alone doesn't prove a leak. Profile times include Xdebug overhead. Verify any speedup on the ordinary PHP pool.

Local reads [the filename Xdebug returns](https://xdebug.org/docs/profiler), checks that the capture is complete, and removes that file after reading it. It accepts Xdebug 3 time and memory profiles up to 512 MiB expanded, plain or gzip. If the request ends before the filename arrives, Local cannot identify a file to remove. For a manual capture in a viewer, visit the URL with `?XDEBUG_PROFILE=1` and copy the path from the `X-Xdebug-Profile-Filename` response header before running `down`.

### Inspect one breakpoint

Choose an executable line inside a mounted file. Replace the file, line and variable below with values from your checkout.

```sh
npx cloakwp-local --json probe /wp-json/wp/v2/pages/42 \
  --break public/app/themes/example/functions.php:42 --watch '$postId'
npx cloakwp-local --json probe /wp-json/wp/v2/pages/42 \
  --break public/app/themes/example/functions.php:42 --count-by '$block["name"]' --max-hits 64
```

Local listens before issuing the GET and matches one random session key. It returns the first stack (up to eight frames) and the hit count. `--watch` reads one named scalar per hit and `--count-by` groups equal values. Choose one. A missed breakpoint returns zero hits. When `limitReached` is true the count is a lower bound. The default is one hit, or 32 for grouping. The maximum is 256.

The probe reads simple variables, properties and array keys through DBGp. It never evaluates PHP or writes variables. It rejects common secret names, superglobals, whole objects, arrays and values over 160 bytes. A scalar can still contain private data. Choose non-sensitive values and keep output out of logs.

The listener defaults to `127.0.0.1:9003`. If the port is busy, stop your IDE listener before trying again. On Linux, Docker may need a reachable bridge address. Only use `--listen` on an isolated private interface. `--port` selects the listener and must match the debug pool's client port. Neither setting reconfigures PHP. DBGp has no authentication. Keep the listener away from untrusted networks.

Both commands return JSON with `schemaVersion: 1`, cap the HTTP response at 32 MiB and accept `--timeout MS` (default 30000, maximum 120000). The Node API supports `local.run("profile", ["/"])` with the usual command hooks. An adapter can call `local.diagnose("profile", ["/"], { headers, validate, signal })` directly to pass credentials in memory and validate the HTTP body. The same API accepts `"probe"`.

### Step through one request with an agent

Use the optional MCP server when the next breakpoint depends on what the agent sees while PHP is paused. For a known line or a count, use `probe`.

```sh
npm install --save-dev @modelcontextprotocol/sdk@^1.32.2 zod@^4.6.7
npx cloakwp-local xdebug-mcp --print-config
npx cloakwp-local xdebug-mcp --print-config=codex
```

The commands print a JSON entry or a Codex TOML section for your current checkout. Choose one and add it to your trusted project's MCP settings. Nothing registers automatically. See [interactive debugging](docs/xdebug-mcp.md) for the tools, a walkthrough and the limits on what the agent can read.

## If something goes wrong

Run these in the site folder. For the demo, either enter `demo` or use `--root demo` before each command.

```sh
npx cloakwp-local config
npx cloakwp-local doctor
npx cloakwp-local status
npx cloakwp-local logs --tail=50 nginx wordpress mysql
```

- **Wrong site or empty database.** Check the Compose project, database directory and web root in `config` before importing anything. A different project name can select a new volume. Check [which database the site uses](docs/configuration.md#reuse-an-existing-local-database) before changing any settings.
- **Database connection error.** Check that `mysql` is healthy and [compare the credentials](docs/configuration.md#connect-an-existing-site). Changing a password in `.env.local` won't change it in an existing database.
- **Port in use.** `doctor` names the port. Change that service's [host port](docs/configuration.md#share-defaults-across-sites), then run `up`. If you're using HTTP directly, update the WordPress URL too.
- **HTTPS fails or redirects to another site.** Check the **Site** line in `config` against `wp option get home`. If `doctor` reports a Portless conflict, [choose a free hostname](docs/workflows.md#what-happens-on-startup). Once the conflict is fixed, use `npx cloakwp-local proxy up` to retry registration for a running site.
- **A breakpoint never fires.** Check that `status` shows `wordpress-debug`. If your project disabled it, set [`features.debug` to `true`](#change-a-project-default) and run `up`. Check the [editor mapping](#step-through-a-request) and put the trigger in the URL, even on a POST request.
- **Uploads or CLI files have the wrong owner.** Check the owner of the affected host directory. On Linux, use `user` for CLI writes and grant the PHP worker write access only where needed.
- **A fresh installation stopped halfway.** Enter the new folder and run `doctor` and `up`. Run `wp core download` if core is missing. If `wp core is-installed` reports an uninstalled site, run `wp core install --url=SITE_URL --title=Local --admin_user=admin --admin_email=admin@example.test --skip-email` replacing `SITE_URL` with the URL from `config`. Prefix these commands with `cloakwp-local`.
- **PHP still shows the old version.** Check `npx cloakwp-local php -v` and the image in `config`. [Apply the change](docs/configuration.md#apply-your-changes) according to whether you use a prebuilt image or build your own.
