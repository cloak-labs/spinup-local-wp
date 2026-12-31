# Why CloakWP Local works this way

The original wrapper had one feature worth keeping intact. Developers could pass a Compose command through the package and use the same tools they already knew. The redesign keeps that route open and moves project decisions out of the executable.

## What the audit found

| Observation                                                                                                                   | Impact                                                                                                                             | Change                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The only command spawned `docker-compose`. The handler owned argument parsing, environment changes and process exit.          | A project needed its own scripts for WP-CLI, debugging and lifecycle operations. A library caller couldn't reuse the logic safely. | Both executables call a Node library. It separates command planning and process execution.                                                                                     |
| Paths started at the package installation directory. The database path used string concatenation.                             | Package managers could change which directory was mounted. A missing slash could send the database to a sibling directory.         | New settings resolve from the project, old variables keep their historical base, and an ambiguous old database path stops setup.                                               |
| Nginx assumed `public/wp`. Two advertised variables for plugins and themes never reached Compose.                             | Stock Bedrock and classic WordPress needed manual repairs.                                                                         | Web and core roots resolve separately. Native Compose files describe extra mounts, with a working example in the guide.                                                        |
| Compose inferred its project from the same package directory for different sites. Container names defaulted to `new-website`. | One site's commands could target another site's services.                                                                          | Explicit project identity, a deterministic checkout fallback, and unique saved names for new sandboxes.                                                                        |
| Fixed host ports bound on all interfaces. Every service started with the site, including the Composer CLI.                    | Parallel projects collided and development tools could be reachable from the network.                                              | Loopback defaults, configurable ports, an internal database for new projects, and optional services via [Compose profiles](https://docs.docker.com/compose/how-tos/profiles/). |
| Compose mounted `config/mariadb.cnf` but the actual file is `mariadb.conf`.                                                   | A directory could appear at the missing source path and the database ignored the intended settings.                                | The tracked file mounts read-only at a `.cnf` target. A disposable 10.7 instance reported the configured 32 MiB redo log.                                                      |
| The Composer service used a separate image with its own PHP version and extensions.                                           | Dependency checks could disagree with the web runtime.                                                                             | PHP-FPM, WP-CLI and Composer build from the same Dockerfile and PHP version argument.                                                                                          |
| Logging defaulted to `none`. The old CI referenced PHP 7 and a missing `src/` directory.                                      | Diagnosing startup failures and verifying changes took manual work.                                                                | Docker's local log driver, worker output, readiness checks, executable tests and an installed-package smoke check.                                                             |

## Which decisions belong to the project?

**Project files.** Separate `wordpress`, `documentRoot` and `corePath` explain three different paths. That distinction matters when a project keeps Composer files outside the public directory or installs WordPress core in a subdirectory. The CLI passes those decisions to both Nginx and WP-CLI. An explicit web root accepts simple directories and rejects parent traversal or Nginx syntax.

**Services.** Keep Compose as the service definition format. A second JavaScript schema for every volume, health check and network option would lag behind Docker. Use config fields for common choices, merge a project YAML file for individual services, or replace the file list entirely. Package resources use absolute paths so project overrides retain their own working directory. The CLI passes file paths to Docker, leaving standard input available for shells and piped commands.

**Workflow.** A command returns an ordered list of Compose or host process calls. The original builders remain available under `defaults` even when a project overrides a command. This lets an extension insert a check after `up` without recursion. Hooks observe a complete command, while the runner controls each external call. A developer can implement an entire command without Docker. The [wp-env lifecycle scripts](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-env/) illustrate the value of hooks. Here a developer can replace the main operation as well.

**Failure handling.** The CLI can try two executable names during a read-only version probe. Retrying a failed install, import or teardown through a second executable could repeat a partial mutation. Once execution begins the first failure stops the plan. The default runner passes an argument array to Node without shell interpolation. The CLI alone sets its exit status.

**Database ownership.** A project volume keeps new data out of the source tree. Existing bind mounts stay in place. An unrecognized data format needs an explicit image selection. A fresh site gets new local passwords and salts and an isolated public directory. Existing checkouts retain their own configuration, install process and content. There is no automatic database reset.

**Runtime.** Ordinary requests use the optimized PHP pool introduced in [the separate runtime change](https://github.com/cloak-labs/cloakwp-local/pull/2). Nginx routes Xdebug triggers to an optional service. The health check inspects the listening socket so an idle debugger can release its workers. The mail service retains its existing DNS name. A prebuilt Mailpit binary supplies the sendmail client, removing a Go toolchain build from the Dockerfile.

## Why change the npm name now?

`@cloakwp/local` matches the CLI, documentation and Node API. The published `@cloakwp/spinup-local-wp` stays available at its existing version. Both command names ship in the new package, so switching the dependency and rewriting project scripts can happen separately. The repository now lives at [cloak-labs/cloakwp-local](https://github.com/cloak-labs/cloakwp-local). Existing checkouts can update their Git remote and keep the same directory so relative mounts still resolve.

## Where control changes hands

**HTTPS.** A developer can choose a hostname, provide a router or turn proxy management off. The provider receives the upstream HTTP port and canonical URL. Local owns the timing of startup, teardown and plan inspection. The built-in Portless adapter owns alias registration, HTTPS checks and its ownership record. With a custom provider selected, Local never loads Portless. Existing site URLs remain a WordPress decision.

**First startup.** PHP extensions take time to compile. One published image per PHP and package version serves both FPM pools and Composer on AMD64 and ARM64. Project configuration stays bind-mounted. Automatic selection uses a cached image or tries to pull it, with a source build available before release and during registry outages. An explicitly selected image never silently falls back to a different PHP runtime.

**Snapshot recovery.** An export can complete even when its SQL will fail to import. The restore workflow tests the import, compares the re-export, and retains the old tables until the replacement passes checks. This costs extra disk space. It also makes an invalid dump or unsupported schema a failure that developers can investigate with the existing database intact. A whole-database snapshot preserves multisite tables and serialized URLs as stored. For cross-domain migrations use a separate migration workflow.

[See the runtime, extension and recovery guide](workflows.md) for usage, supported schemas and release details.

## Reproduce the checks

```sh
npm install
npm run format:check
npm test
docker build -t cloakwp-local-test .
SPINUP_TEST_IMAGE=cloakwp-local-test CLOAKWP_TEST_INSTALL=1 npm test
npm pack --dry-run
```

The default tests include Compose model checks when the plugin is available. The image flag runs PHP and Nginx fixtures, including multisite rewrites and debugger isolation. The install flag downloads WordPress, verifies the login page and mail delivery, and checks that WordPress survives a down/up cycle. It exercises successful restores, corrupt dumps, rejected SQL, a forced post-swap failure and recovering the previous database. Tests create their own projects and remove the temporary volumes. Use a local Docker context.
