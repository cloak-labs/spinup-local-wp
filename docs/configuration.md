# Configure a project

Run from the directory containing the project settings. `--root DIR` selects a different directory. `--config FILE` selects a file relative to that root. For example, use `cloakwp-local --root backend --config local.ci.mjs --dry-run up`.

The CLI checks the root for one `cloakwp.local.mjs`, `.cjs`, `.js` or `.json` file. Choose an explicit file if you keep several. JSON works for settings. JavaScript can export an object or a function that returns an object, including an async function. Node applies the project's module rules to `.js`.

**Load only trusted projects.** A JavaScript config and its command builders run as your user, including during inspection and dry runs. Put side effects in steps or hooks. Dry runs show the actual arguments of each planned step. Keep secrets out of arguments and avoid sharing the output of raw `dc config`, which expands Compose variables.

## Upgrade from Spinup Local WP

Existing installs can keep using `@cloakwp/spinup-local-wp` at their current version. To upgrade, replace that dependency with `@cloakwp/local` and update any package imports. Avoid installing both together because they provide the same `spinup-local-wp` executable. The new package also ships `cloakwp-local` and accepts `dc` and `docker-compose`. Follow these steps before starting an existing checkout with the new version.

1. Record the current Compose project with `docker compose ls --all`, the container prefix, the published ports and the database source. With the old CLI, use `spinup-local-wp dc ps`. Back up the local database. Confirm the application uses the local database before running any export.
2. Earlier versions let Compose use the package directory as the project name, often `spinup-local-wp`. New versions default to the app name, or a path-based name if unset. **To manage existing containers**, set `COMPOSE_PROJECT_NAME` to the recorded name in `.env.local` or set `compose.project` in the config. Keep `APP_NAME` for the container prefix. Alternatively, use the old CLI to run `dc down` before switching names. [Docker describes how project names isolate stacks](https://docs.docker.com/compose/how-tos/project-name/).
3. Review `cloakwp-local config` and `doctor`. Existing `VOLUME_WORDPRESS_PATH`, `VOLUME_LOCAL_PACKAGES_PATH` and `VOLUME_CROSSWIND_PATH` stay relative to the installed package. Config paths take priority and resolve from the project. Migrate all paths before moving the package. Earlier plugin and theme path variables had no corresponding mounts. Use a Compose override for those directories.
4. Verify the database source. An existing `data/db` under the WordPress directory stays a bind mount. The CLI reads the existing `mysql_upgrade_info` for MariaDB 10.7 or 10.11 when it sees `ibdata1`. An unknown marker requires an explicit matching `database.image`. If the former path lacked a trailing slash, check for a sibling such as `wpdata/db`. Set `database.directory` to that exact location if it holds your data.
5. Set `proxy.hostname` to the existing Portless name, supply your own [proxy provider](workflows.md#replace-portless) or use `proxy: false` for a separately managed route. Keep the site's existing canonical URLs. Run `cloakwp-local up`, then `cloakwp-local status` and `cloakwp-local wp core version`. Check the home URL and a familiar page. Keep the backup until the content is verified.

To move a 10.7 project to a fresh engine, export the **application database** from the old stack, stop it and restore the export into a separate empty database. Keep the original bind directory intact. Changing an image tag alone can cause MariaDB to open files written by a different version. This CLI performs no database upgrade.

### Example for a monorepo

This example assumes the config sits in the WordPress folder. Replace the project name and container prefix with the actual values from the existing stack.

```js
export default {
  name: "studio",
  proxy: { hostname: "studio" },
  compose: { project: "spinup-local-wp" },
  wordpress: ".",
  packages: "../packages/composer",
  crosswind: "../packages/crosswind",
  documentRoot: "public",
  corePath: "wp",
  multisite: true,
  ports: { http: 8080, database: 3306 },
  features: { debug: true, mail: true, admin: true },
};
```

Portless forwards `https://studio.localhost` to port 8080. Nginx sends relative redirects for the trailing slash on multisite admin URLs. Configure the canonical home URL and trusted proxy behavior in WordPress as usual.

## Settings

The usual priority, highest first, is explicit config fields, `config.environment`, `.env.local`, the calling shell, `.env`, then defaults. The factory sees the merged environment before config fields apply. It receives a copy. The CLI does not write to `process.env`.

| Field                                               | Environment variable                                       | Default or meaning                                                                                                                                                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                              | `APP_NAME`                                                 | Folder name plus a hash of its absolute path. Use a stable, unique lowercase name to move a project.                                                                                                                                            |
| `compose.project`                                   | `COMPOSE_PROJECT_NAME`                                     | Defaults to `name`. This also determines the named database volume.                                                                                                                                                                             |
| `wordpress`                                         | `VOLUME_WORDPRESS_PATH`                                    | Project root, mounted at `/var/www/html`.                                                                                                                                                                                                       |
| `documentRoot`                                      |                                                            | Relative to `wordpress`. Detects `public`, [Bedrock's web](https://roots.io/bedrock/docs/folder-structure/) or `.` for classic WordPress. Falls back to `public`.                                                                               |
| `corePath`                                          |                                                            | Relative to the web root. Usually `wp` on Bedrock and `.` on classic sites. Use simple directory names.                                                                                                                                         |
| `packages`, `crosswind`                             | `VOLUME_LOCAL_PACKAGES_PATH`, `VOLUME_CROSSWIND_PATH`      | Optional directories mounted at `/var/www/local-packages` and `/var/www/crosswind`. Detects an existing `packages` directory in the WordPress folder. Legacy setups also check the original Crosswind location. Use `false` to disable a mount. |
| `multisite`                                         | `MULTISITE`                                                | Enables Nginx subdirectory rewrites. WordPress network setup remains separate.                                                                                                                                                                  |
| `proxy`, `proxy.hostname`                           | `CLOAKWP_PROXY`, `CLOAKWP_HOSTNAME`                        | [Portless](workflows.md#pick-the-url-first) by default. Set `proxy: false` or `CLOAKWP_PROXY=off` to disable it.                                                                                                                                |
| `proxy.provider`, `proxy.port`, `proxy.trust`       |                                                            | Custom HTTPS lifecycle, TLS port or Portless CA trust preference.                                                                                                                                                                               |
| `phpImage`                                          | `CLOAKWP_PHP_IMAGE`                                        | [Automatic image selection](workflows.md#choose-a-php-runtime), `"build"` or an image reference.                                                                                                                                                |
|                                                     | `CLOAKWP_STATE_DIR`                                        | Private parent for route ownership and [verified snapshots](workflows.md#save-a-restore-point).                                                                                                                                                 |
| `phpVersion`                                        | `CLOAKWP_PHP_VERSION`                                      | `"8.4"`. Also tested with the 8.3 image build. Other tags need a matching PHP FPM Bookworm base and compatible extensions.                                                                                                                      |
| `user`                                              |                                                            | Container user or `uid:gid` for CLI commands. Defaults to the image user. `create` records the host UID and GID on Linux.                                                                                                                       |
| `bind`                                              | `CLOAKWP_BIND`                                             | `127.0.0.1`. An IPv4 address applies to all published ports. [Docker's port publishing guidance](https://docs.docker.com/engine/network/port-publishing/) covers exposure on other interfaces and older engines.                                |
| `ports.http`                                        | `NGINX_HOST_PORT`                                          | 8080. Set both the port and the application's home URL when using direct HTTP.                                                                                                                                                                  |
| `ports.database`                                    | `MYSQL_HOST_PORT`                                          | `false` keeps MariaDB on the project network. A port number publishes it on the host.                                                                                                                                                           |
| `ports.mail`, `ports.smtp`, `ports.admin`           | `MAIL_HOST_PORT`, `SMTP_HOST_PORT`, `PHPMYADMIN_HOST_PORT` | 8025, 1025 and 8082 when the associated services are enabled.                                                                                                                                                                                   |
| `features.debug`, `features.mail`, `features.admin` | `CLOAKWP_DEBUG`, `CLOAKWP_MAIL`, `CLOAKWP_ADMIN`           | Debugger and Mailpit on, phpMyAdmin off. Run `down` and `up` when removing a service.                                                                                                                                                           |
| `database.image`                                    | `CLOAKWP_DB_IMAGE`                                         | `mariadb:10.11` for fresh data. The built-in service expects MariaDB's entrypoint, settings and health check.                                                                                                                                   |
| `database.directory`                                |                                                            | A host directory relative to the project. Defaults to an existing `data/db` under WordPress, otherwise a managed volume. `false` explicitly selects the volume.                                                                                 |
| `compose.command`                                   |                                                            | Executable and arguments, for example `["docker", "compose"]`. The automatic probe falls back to `docker-compose` if the plugin is unavailable.                                                                                                 |
| `compose.files`                                     |                                                            | Ordered list replacing all package files, including Linux and optional mounts.                                                                                                                                                                  |
| `compose.overrides`                                 |                                                            | Project files to append in order.                                                                                                                                                                                                               |
| `compose.profiles`                                  | `COMPOSE_PROFILES`                                         | Additional profiles. The bundled stack reserves `admin`, `debug`, `mail` and `tools`.                                                                                                                                                           |
| `environment`                                       |                                                            | String values for the Compose process. Pass project-specific variables to your overrides here.                                                                                                                                                  |

With the legacy `VOLUME_WORDPRESS_PATH` variable set, HTTP defaults to 80, the database port to 3306 and phpMyAdmin to enabled. These ports still bind to loopback. Explicit settings win. WordPress connects to the service at `mysql:3306` regardless of its host port.

MariaDB initializes from `DB_NAME`, `DB_USER`, `DB_PASSWORD` and `DB_ROOT_PASSWORD`. For compatibility with existing local scripts the first three default to `wordpress` and the root password to `db_root_password`. Set unique values before first startup. `create` generates both passwords. Changing these values later does not rotate an existing database user's password. For an existing site, configure WordPress itself to read its credentials. The CLI does not inject them into PHP or edit the site's config.

## Extend the stack

Add services and mounts using normal Compose syntax. The CLI sets [the Compose project directory](https://docs.docker.com/reference/cli/docker/compose/) to your project root and resolves package assets separately. Use a relative path such as `./my-plugin` in your override. The Docker CLI merges files in order.

```js
// cloakwp.local.mjs
export default ({ env }) => ({
  compose: { overrides: ["compose.local.yml"] },
  environment: { CACHE_TAG: env.CACHE_TAG ?? "7-alpine" },
});
```

```yaml
# compose.local.yml
services:
  redis:
    image: redis:${CACHE_TAG}
  wordpress: &plugin
    volumes:
      - ./my-plugin:/var/www/html/web/app/plugins/my-plugin
  wordpress-debug: *plugin
```

Use the actual content directory for the site. Configure the application to use `redis` if needed. To supply an entire stack, use `compose: { files: ["compose.yml"] }`. Commands that assume the built-in service names can be replaced independently.

## Build or replace commands

A command receives the resolved settings, the original built-in builders and two step constructors. The second argument is the remaining argument array. Return an array of steps, or a promise for one. `compose` uses the configured stack. `exec` invokes a host program with the caller's environment and project directory. Neither runs a shell implicitly.

```js
import { defineConfig } from "@cloakwp/local";

export default defineConfig({
  compose: { files: ["compose.yml"] },
  commands: {
    // A custom stack uses a service named app and provides its own wp binary.
    wp: ({ compose }, args) => [compose("exec", "-T", "app", "wp", ...args)],
    up: ({ defaults, exec }, args) => [
      exec("node", "scripts/prepare.mjs"),
      ...defaults.up(args),
    ],
    verify: ({ exec }) => [exec("node", "scripts/test.mjs")],
  },
  hooks: {
    before: ({ command }) => {
      console.error("Starting", command);
    },
    after: ({ command }) => {
      console.error("Finished", command);
    },
    error: ({ command, error }) => {
      console.error(command, error);
    },
  },
});
```

The planner validates the whole step list before execution. `before` runs once, then the steps run in order. The first failure stops execution. `after` runs on success. `error` receives failures from planning, hooks or execution. These functions can be async. Aliases such as `start` resolve to the replacement for `up`. Setup and inspection commands (`init`, `create`, `config`, `doctor`, `help`) are reserved by the CLI.

## Use the library without a terminal

```js
import { createLocal } from "@cloakwp/local";

const local = await createLocal({
  root: "./backend",
  interactive: false,
  runner: async (call, next) => {
    const start = Date.now();
    const code = await next(call);
    console.error(call.argv[0], code, Date.now() - start, "ms");
    return code;
  },
});

const steps = await local.plan("wp", ["core", "version"]);
const checks = await local.doctor();
if (checks.every((check) => check.status !== "error")) {
  await local.run("wp", ["core", "version"]);
}
```

Pass `config` as a path, object or factory to bypass file discovery. Pass `env` to replace the inherited shell environment. A runner set on `createLocal` takes precedence over one in project config. It receives argv, cwd, environment, stream preferences and the default runner. Return a numeric exit code. Forward stdout to `call.onOutput` when supplied, so diagnostics and snapshots can read results. Pass `call.stdio` through unchanged. Snapshots use file descriptors to stream SQL. Avoid logging the full invocation. The environment can contain credentials.

`local.run` rejects on execution errors. The CLI preserves nonzero child exit codes and forwards termination signals. `createSite(newDirectory, { hostname, port, proxy, runner })` starts a new local installation. See [the TypeScript declarations](../lib/index.d.ts) for the complete API.
