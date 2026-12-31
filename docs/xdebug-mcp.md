# Step through a local GET with MCP

An agent can stop at a PHP line, look at a caller, then decide where to step in the same request. Each pause occupies a debug worker. Use [profile or probe](../README.md#profile-a-slow-page) for timings or repeated observations.

## Enable it for one project

Start your bundled Local stack with `features.debug` enabled. Use a trusted checkout and a development database. The agent can send anonymous GETs to any path on this local site, including multisite paths. Some GET handlers change data. Pick read-only routes.

Run these commands in a project that has `@cloakwp/local` installed locally. The MCP packages are optional peers.

```sh
npm install --save-dev @modelcontextprotocol/sdk@^1.32.2 zod@^4.6.7
npx cloakwp-local xdebug-mcp --print-config
```

Copy the printed server entry into the project's MCP settings. For Codex, use `--print-config=codex` instead and add the section to the project's `.codex/config.toml`. Keep the machine-specific paths out of version control. Regenerate the entry after moving the checkout, changing Node installations or upgrading Local. Remove the entry to disable it.

The client launches `cloakwp-local xdebug-mcp` over stdio. Keep project config files quiet on stdout. Local skips command hooks for this entry point. Starting it and listing tools require no running containers or downloads.

## Walk through a request

Read the source first. Replace the example path, file, line and variable with ones from your project. File paths start at the Local project root, including for mounted packages.

1. Call `debug_request` with `{"path":"/wp-json/wp/v2/pages/42","at":"public/app/themes/example/functions.php:42"}`. A pause returns the mapped file, line, breakpoint ID and remaining milliseconds. A missed breakpoint returns `complete` with the HTTP result. Local never follows redirects or retries the GET.
2. Call `debug_stack` with `{}` to see up to 12 frames. Read a scalar with `debug_variable` and `{"name":"$postId","depth":0}`. Depth zero is the current frame. Simple property paths and literal array indexes work too. An array or object returns only its type and size.
3. To follow a new lead, call `debug_add_breakpoint` with `{"at":"public/app/plugins/example/plugin.php:85"}`. Use `debug_remove_breakpoint` with `{"id":1}` and the actual returned ID to skip a repeating line.
4. Call `debug_continue` with `{"command":"step_into"}`. Other commands are `step_over`, `step_out` and `run`. Each resumes the same GET.
5. As soon as you have the answer, call `debug_detach` with `{}` if still paused. PHP can finish. The result contains the status, byte count and elapsed time including pauses. Check performance separately on ordinary PHP.

The server handles one request at a time. It closes the connection on cancellation, disconnect or timeout. The overall GET limit is 90 seconds by default. Use `--timeout MS` up to 120000. A shorter PHP, proxy or MCP client deadline can end a session earlier. The HTTP response limit is 32 MiB.

## What runs and what the agent can see

On the first `debug_request`, Local checks that the running debug service, code mounts and nginx port match the project. It downloads the Linux amd64 or arm64 archive for [dbgp-client 0.2.0](https://github.com/php-debugger/dbgp-client/releases/tag/0.2.0) from GitHub into Local's per-project state directory. It checks the pinned SHA-256 digest on every use and before extraction. For offline use, pass `--archive FILE` with an unmodified release archive when printing the config. The file must be readable by the container's `www-data` user.

Local runs `dbgp mcp -no-eval` inside a disposable container based on the existing debug PHP image. The helper has no external network, published ports or project mounts. The only bind mount is the read-only release archive. Local forwards the matching Xdebug connection and exposes only the seven tools above. The [upstream debugger](https://github.com/php-debugger/dbgp-client#security) has broader access even with evaluation disabled. Local omits source reads, arbitrary evaluation, writes, bulk variable dumps and HTTP bodies. It blocks superglobals, common secret names and scalars over 160 bytes. A short scalar can still contain private data. Inspect only known non-sensitive values and treat returned strings as untrusted data.

The temporary listener defaults to `127.0.0.1:9003`. If an IDE owns the port, use it at a different time. On Linux, you may need `--listen` with an isolated Docker bridge IP reachable by PHP. `--port` must match the debug pool's configured client port. Include these flags when printing the config. Do not expose DBGp on an untrusted interface. The random key matches one request and provides no authentication.

## Test the integration

Use the bundled PHP image to run the disposable Docker fixture. Set `CLOAKWP_TEST_DBGP` to a matching archive path in place of `1` to run offline.

```sh
docker build -t cloakwp-local-test .
CLOAKWP_TEST_IMAGE=cloakwp-local-test CLOAKWP_TEST_DBGP=1 npm test
```
