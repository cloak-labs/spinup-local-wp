# Why CloakWP Local works this way

The CLI and the [Node API](configuration.md#use-the-library-without-a-terminal) use the same command planner. A project can inspect the steps before running them, replace individual commands or pass arguments directly to Docker Compose with `cloakwp-local dc`.

## Which decisions belong to the project?

**Project files.** Separate `wordpress`, `documentRoot` and `corePath` explain three different paths. That distinction matters when a project keeps Composer files outside the public directory or installs WordPress core in a subdirectory. The CLI passes those decisions to both Nginx and WP-CLI. An explicit web root accepts simple directories and rejects parent traversal or Nginx syntax.

**Services.** Keep Compose as the service definition format. A second JavaScript schema for every volume, health check and network option would lag behind Docker. Use config fields for common choices, merge a project YAML file for individual services, or replace the file list entirely. Package resources use absolute paths so project overrides retain their own working directory. The CLI passes file paths to Docker, leaving standard input available for shells and piped commands.

**Workflow.** A command returns an ordered list of Compose or host process calls. The original builders remain available under `defaults` even when a project overrides a command. This lets an extension insert a check after `up` without recursion. Hooks observe a complete command, while the runner controls each external call. A developer can implement an entire command without Docker. The [wp-env lifecycle scripts](https://developer.wordpress.org/block-editor/reference-guides/packages/packages-env/) illustrate the value of hooks. Here a developer can replace the main operation as well.

**Failure handling.** The CLI can try two executable names during a read-only version probe. Retrying a failed install, import or teardown through a second executable could repeat a partial mutation. Once execution begins the first failure stops the plan. The default runner passes an argument array to Node without shell interpolation. The CLI alone sets its exit status.

**Database ownership.** A project volume keeps new data out of the source tree. Existing bind mounts stay in place. An unrecognized data format needs an explicit image selection. A fresh site gets new local passwords and salts and an isolated public directory. Existing checkouts retain their own configuration, install process and content. There is no automatic database reset.

**Runtime.** Ordinary requests use the optimized PHP pool introduced in [the separate runtime change](https://github.com/cloak-labs/cloakwp-local/pull/2). Nginx routes Xdebug triggers to an optional service. The health check inspects the listening socket so an idle debugger can release its workers. The mail service retains its existing DNS name. A prebuilt Mailpit binary supplies the sendmail client, removing a Go toolchain build from the Dockerfile.

## Where control changes hands

**HTTPS.** A developer can choose a hostname, provide a router or turn proxy management off. The provider receives the upstream HTTP port and canonical URL. Local owns the timing of startup, teardown and plan inspection. The built-in Portless adapter owns alias registration, HTTPS checks and its ownership record. With a custom provider selected, Local never loads Portless. Existing site URLs remain a WordPress decision.

**First startup.** PHP extensions take time to compile. One published image per PHP and package version serves both FPM pools and Composer on AMD64 and ARM64. Project configuration stays bind-mounted. Automatic selection uses a cached image or tries to pull it, with a source build available before release and during registry outages. An explicitly selected image never silently falls back to a different PHP runtime.

**Snapshot recovery.** An export can complete even when its SQL will fail to import. The restore workflow tests the import, compares the re-export, and retains the old tables until the replacement passes checks. This costs extra disk space. It also makes an invalid dump or unsupported schema a failure that developers can investigate with the existing database intact. A whole-database snapshot preserves multisite tables and serialized URLs as stored. For a copy between environments, [use a migration tool](workflows.md#move-a-site-between-environments).

[See the runtime, extension and recovery guide](workflows.md) for usage, supported schemas and release details.

## Reproduce the checks

```sh
npm install
npm run format:check
npm test
docker build -t cloakwp-local-test .
CLOAKWP_TEST_IMAGE=cloakwp-local-test CLOAKWP_TEST_INSTALL=1 npm test
npm pack --dry-run
```

The default tests include Compose model checks when the plugin is available. The image flag runs PHP and Nginx fixtures, including multisite rewrites and debugger isolation. The install flag downloads WordPress, verifies the login page and mail delivery, and checks that WordPress survives a down/up cycle. It exercises successful restores, corrupt dumps, rejected SQL, a forced post-swap failure and recovering the previous database. Tests create their own projects and remove the temporary volumes. Use a local Docker context.
