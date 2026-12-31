# HTTPS, PHP images, snapshots and migrations

## Pick the URL first

On Node 24 or newer, `cloakwp-local create demo` installs WordPress with `https://demo.localhost` as its home and site URL. It chooses an available HTTP port on the loopback interface for Nginx. `create demo --hostname=shop --port=8090` uses `https://shop.localhost` with port 8090 behind the proxy.

For an existing checkout, start with `cloakwp-local config`. Without an explicit hostname, Local uses a `.localhost` value from `LOCAL_DOMAIN` or derives the hostname from the project name. The generated project name includes a path hash so two worktrees can run side by side. Choose distinct upstream HTTP, mail and admin ports for concurrent checkouts. Set the WordPress home and site URLs yourself if they differ. Local leaves existing domains, multisite mappings and serialized settings alone.

```js
// cloakwp.local.mjs
export default {
  proxy: { hostname: "shop" },
  ports: { http: 8090 },
};
```

### What happens on startup

1. Local checks the [Portless](https://github.com/vercel-labs/portless) route table and HTTPS listener. A route to another port or process stops startup. A static alias already pointing to this port stays under its existing owner's control.
2. After the services start, Local starts Portless if needed and registers the hostname. It uses the running proxy's port or defaults to 443. Set `proxy.port` to choose a different TLS port, such as 8443. Include that port in the WordPress URL. The first start may prompt for permission to bind a privileged port or trust the local certificate authority. Set `proxy.trust: false` to skip the trust installation on startup. In that case clients must trust the CA separately. This option leaves existing trust settings alone.
3. The proxy sends HTTP to Nginx. Nginx translates `X-Forwarded-Proto: https` to FastCGI `HTTPS=on` so [WordPress detects TLS](https://developer.wordpress.org/advanced-administration/security/https/). Keep the upstream on loopback. Any client that can reach the upstream directly can supply that header.
4. Full-stack `stop` and `down` release the static route if Local recorded ownership and the hostname, state directory and port still match. Local leaves the shared proxy and CA running. `restart` and `rebuild` reattach the route. Targeted operations like `stop mysql` and raw `dc` calls leave routing alone.

Run `cloakwp-local proxy down` **before** editing the hostname or HTTP port. After editing, use `cloakwp-local up` to apply port changes and register the route. If only the hostname changed, `cloakwp-local proxy up` is enough. If another project owns the alias, choose a different `proxy.hostname`. Keep the Compose project name so the site keeps its database volume.

Avoid forcing a shared alias. Portless identifies static routes by hostname and port, so it cannot distinguish a manually recreated identical alias.

For HTTP only, set `proxy: false` or use `create demo --no-proxy`. This works on Node 20 and when optional npm dependencies are omitted. `CLOAKWP_PROXY=off` sets the default when the project hasn't selected a proxy. A replacement stack supplied with `compose.files` opts in by setting `proxy` explicitly.

### Replace Portless

A provider owns registration and teardown. Local calls its methods only during execution. `doctor` can call the optional read-only `check`. Provider methods may be asynchronous and receive the public settings, hostname, canonical URL, upstream HTTP port and an executor that respects the project's runner.

```js
// cloakwp.local.mjs
import { defineConfig } from "@cloakwp/local";

export default defineConfig({
  proxy: {
    hostname: "shop.example.test",
    provider: {
      name: "team-router",
      up: ({ execute, hostname, port }) =>
        execute({
          exec: ["node", "scripts/route.mjs", "add", hostname, String(port)],
        }),
      down: ({ execute, hostname }) =>
        execute({ exec: ["node", "scripts/route.mjs", "remove", hostname] }),
      check: ({ url }) => `Managed by scripts/route.mjs at ${url}`,
    },
  },
});
```

Supply your own `scripts/route.mjs` or call your router's API directly. The provider manages DNS, certificate trust and forwarding for its domain. Make both methods safe to repeat. A thrown error runs the project's error hook. A failed route registration leaves the running services available for inspection. Fix the issue and retry `proxy up`.

## Choose a PHP runtime

`phpVersion` defaults to `"8.4"`. The following policies apply to the bundled stack.

| `phpImage`             | Behavior                                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"auto"`               | For PHP 8.3 and 8.4, `up` and `composer` look for the matching image locally, then try a pull. If neither succeeds, Compose builds the bundled Dockerfile. Other PHP versions use the Dockerfile directly. |
| `"build"`              | Always use the bundled build definition. Use this while developing the Dockerfile or applying custom build arguments.                                                                                      |
| An image tag or digest | Use this exact selection for PHP, the debugger and Composer. Pull errors surface directly. The image must provide compatible PHP-FPM, extensions, Composer and WP-CLI.                                     |

```js
export default {
  phpVersion: "8.3",
  phpImage: "registry.example.test/team/wp-php:8.3",
};
```

The automatic reference is `ghcr.io/cloak-labs/cloakwp-local-php:<package-version>-php<php-version>`. Docker selects the architecture from the [multi-platform image](https://docs.docker.com/build/building/multi-platform/). The Compose image overlay removes the build definition before applying project overrides. `rebuild` explicitly rebuilds from source in automatic mode. Set `phpImage: "build"` to keep using those source builds on future starts. A custom image has no source build, so use `up --force-recreate` to recreate those containers.

`dc` passes through to Compose without the automatic lookup or pull. To see the image overlay in `dc config`, set an explicit image reference. `--dry-run up` displays the candidate image without contacting a registry. An image never contains your site, credentials or database.

### Release procedure

A matching `v<package-version>` Git tag runs the [image workflow](https://github.com/cloak-labs/cloakwp-local/blob/main/.github/workflows/php-images.yml). It builds PHP 8.3 and 8.4 on separate [native Linux runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), checks the interpreter, MySQL extension, Imagick, WP-CLI and Composer, then assembles both manifest lists. Pull requests build and test changes to the runtime without uploading images.

For the first release, check [GHCR package visibility](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) and test an anonymous pull of both tags before publishing the npm package. Use a new package version for refreshed PHP base layers or extensions. Consumers who require immutable selection can set `phpImage` to an approved digest.

## Save a restore point

Start the bundled MariaDB service and pause writers, scheduled jobs and schema migrations. Keep the site quiet through verification and restore. Allow space for the file, the temporary import, the verification export and a recovery copy. A snapshot covers the entire application database, including every site and plugin table in a multisite network. Back up uploads, plugins, themes and other files separately.

```sh
cloakwp-local snapshot save before-plugin
cloakwp-local snapshot list
cloakwp-local snapshot verify before-plugin
# Try a plugin change, then undo the database changes if needed.
cloakwp-local snapshot restore before-plugin --yes
```

The command prints the name of the automatic `before-…` snapshot when it replaces a nonempty database. Restore that name with the same command to undo the restore. Use `--json` before `snapshot` for structured results. `--dry-run snapshot restore before-plugin` shows the plan and leaves the database alone. The programmatic equivalents are `local.run("snapshot", ["save", "before-plugin"])` and `local.run("snapshot", ["restore", "before-plugin", "--yes"])`.

### What verification covers

- **Save** streams a [single-transaction logical dump](https://mariadb.com/docs/server/clients-and-utilities/backup-restore-and-import-clients/mariadb-dump) directly to a private file. Local records the project, database, table inventory, byte count and SHA-256 in a manifest, then publishes the directory with a rename. Choose a new name for each save.
- **Verify** checks the file and project identity, imports into a temporary schema with a separate user limited to that schema, checks the tables with `mariadb-check`, then exports them again. The new dump must match the original digest. A database version change or different row ordering can fail this strict comparison. A matching checksum alone cannot authorize an untrusted dump.
- **Restore** runs verification first. Local saves the previous database, then uses [one MariaDB table rename](https://mariadb.com/docs/server/reference/sql-statements/data-definition/rename-table) to switch the full set of tables. This removes tables created since the snapshot. It rechecks the live inventory and table integrity before discarding the old tables. A failed check reverses the swap. If the outcome is uncertain, inspect the reported recovery schema and the safety snapshot before retrying.

Local uses a socket inside the project's `mysql` service and checks the running database name. It requires MariaDB 10.7 or later, ordinary InnoDB tables and the local root credentials set on that service. Use a separate migration or backup tool for remote databases, other engines, unusual table names, views, routines, events, triggers and foreign keys. A custom workflow can replace `commands.snapshot` like any other command. When overriding Compose files, keep the bundled `mysql` service local and dedicated to this project.

### Where the files go

Snapshots live under `~/.cloakwp-local/<project-id>/snapshots` by default. `cloakwp-local --json config` reports `settings.stateDirectory`. The identifier derives from the real project path and Compose project name. Use `CLOAKWP_STATE_DIR` for a different private parent outside the document root. Changing the parent, moving the project or renaming the Compose project changes where Local looks for snapshots and proxy ownership.

SQL files contain private, unencrypted data. Use only trusted local snapshots. Keep them out of Git. Local keeps them across `down --volumes` and never prunes them automatically. To remove a snapshot, confirm the project and delete only its named folder. If an interrupted process leaves a `.busy` directory, first check that no operation is running and inspect any temporary MariaDB schemas before removing the empty lock directory.

## Move a site between environments

Use a [snapshot](#save-a-restore-point) to undo changes in the same local database. To refresh your local site with content from staging, use [wp-teleport](https://github.com/cloak-labs/wp-teleport). You'll need SSH access to staging and WP-CLI on the server.

Install the separate `teleport` CLI with Go 1.25 or newer. Make sure Go's binary directory is on your `PATH` and check [wp-teleport's requirements](https://github.com/cloak-labs/wp-teleport#install) for the file transfer tools.

```sh
go install github.com/cloak-labs/wp-teleport/cmd/teleport@latest
```

With the local site running, find its WordPress container name.

```sh
npx cloakwp-local dc ps --format '{{.Name}}' wordpress
```

Put that name in `teleport.yml` in the project root. Replace `shop-wordpress` below, then set the SSH host and WordPress path for staging. The local path is the directory inside the container where WP-CLI can find WordPress. Sites created with `cloakwp-local create` use `/var/www/html/public`.

```yaml
environments:
  local:
    docker: shop-wordpress
    path: /var/www/html/public
  staging:
    ssh: staging
    path: ~/public_html
    protected: true
```

Check the local address and preview the transfer. The first environment in `diff` is the source.

```sh
teleport wp local -- option get home
teleport diff staging local
```

The preview lists the tables, URL replacements and files that would change. Back up any local work you want to keep, including uploads. When you're ready to replace local content, `teleport pull staging --verify` copies the database and uploads and checks the result. [Teleport's rollback](https://github.com/cloak-labs/wp-teleport#commands) restores database tables only.

### Large media libraries

If your team already stores uploads in Cloudflare R2 or S3-compatible storage, [CloakWP Media Offload](https://github.com/cloak-labs/cloakwp-media-offload#use-multiple-environments) can save you from copying the whole library to each developer's computer. Give each environment its own write prefix. Once you've checked that existing images load locally, preview a database-only transfer with `teleport diff staging local --db`.
