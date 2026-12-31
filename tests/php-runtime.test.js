const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: sleep } = require("node:timers/promises");

const { createServer } = require("node:net");
const { createLocal } = require("..");
const image = process.env.CLOAKWP_TEST_IMAGE;
const docker =
  spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

async function port() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const number = server.address().port;
      server.close(() => resolve(number));
    });
  });
}

async function stack(t, linux = false, overrides = {}, debugPort) {
  // mkdtemp creates a private directory (0700). Linux bind mounts preserve
  // that mode, so give nginx and PHP a traversable project below it.
  const parent = mkdtempSync(path.join(tmpdir(), "cloakwp-local-"));
  const root = path.join(parent, "site");
  let started = false;
  t.after(async () => {
    try {
      if (started)
        await local.run("dc", ["down", "--volumes", "--timeout", "2"]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
  const web = path.join(root, overrides.documentRoot ?? "public");
  const core = path.join(web, overrides.documentRoot === "." ? "." : "wp");
  mkdirSync(path.join(core, "wp-admin"), { recursive: true });
  const fixture = path.join(__dirname, "fixtures/index.php");
  copyFileSync(fixture, path.join(web, "index.php"));
  copyFileSync(fixture, path.join(core, "wp-admin/index.php"));
  const scripts = path.join(core, "wp-includes/js/dist/vendor");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(path.join(scripts, "react.min.js"), "window.React = {};");
  writeFileSync(path.join(scripts, "private.json"), "private");
  mkdirSync(path.join(web, "vendor"));
  writeFileSync(path.join(web, "vendor/private.js"), "private");
  writeFileSync(path.join(web, ".env"), "private");
  writeFileSync(path.join(web, "auth.json"), "private");
  const config = {
    name: path.basename(parent).toLowerCase(),
    packages: ".",
    crosswind: ".",
    multisite: true,
    ports: { http: await port() },
    features: { mail: false },
    compose: {
      command: ["docker", "compose"],
      overrides: image ? [path.join(__dirname, "fixtures/compose.yml")] : [],
    },
    ...overrides,
  };
  if (debugPort) {
    const file = path.join(parent, "debug-port.json");
    writeFileSync(
      file,
      JSON.stringify({
        services: {
          "wordpress-debug": {
            environment: {
              XDEBUG_CLIENT_HOST: "",
              XDEBUG_CLIENT_PORT: String(debugPort),
            },
          },
        },
      }),
    );
    config.compose.overrides.push(file);
    writeFileSync(
      path.join(root, "cloakwp.local.json"),
      JSON.stringify(config),
    );
  }
  let output;
  const local = await createLocal({
    root,
    platform: linux ? "linux" : "darwin",
    config,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CLOAKWP_TEST_IMAGE: image,
    },
    runner(call, next) {
      if (Array.isArray(call.stdio)) return next(call);
      const { argv, env, cwd } = call;
      output = execFileSync(argv[0], argv.slice(1), {
        cwd,
        env,
        encoding: "utf8",
        timeout: 60000,
      }).trim();
      return 0;
    },
  });
  const compose = async (...args) => {
    if (args[0] === "up") started = true;
    await local.run("dc", args);
    return output;
  };
  compose.local = local;
  return compose;
}

async function checkEditorAssets(host, core) {
  const base = "http://" + host;
  const scripts = "/wp-includes/js/dist/vendor";
  for (const prefix of [core, "/site"]) {
    const url = base + prefix + scripts + "/react.min.js?ver=18.3.1.1";
    const response = await fetch(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get("content-type"), /javascript/);
    assert.equal(await response.text(), "window.React = {};");
  }
  for (const file of [
    "/vendor/private.js",
    "/site" + scripts + "/private.json",
    "/site" + scripts + "/missing.js",
  ]) {
    assert.equal((await fetch(base + file)).status, 404, file);
  }
}

for (const linux of [false, true]) {
  test(
    `both PHP services share code and networking (${linux ? "Linux" : "Desktop"})`,
    { skip: !docker && "Docker Compose is required" },
    async (t) => {
      const compose = await stack(t, linux);
      const { services } = JSON.parse(
        await compose("config", "--format", "json"),
      );
      const normal = services.wordpress;
      const debug = services["wordpress-debug"];
      assert.deepEqual(debug.build, normal.build);
      for (const mount of normal.volumes)
        assert.deepEqual(
          debug.volumes.find((v) => v.target === mount.target),
          mount,
        );
      assert.ok(services.nginx.depends_on.wordpress);
      assert.equal(services.nginx.depends_on["wordpress-debug"], undefined);
      assert.equal(
        services.wordpress.depends_on.mysql.condition,
        "service_healthy",
      );
      assert.equal(
        services.nginx.depends_on.wordpress.condition,
        "service_healthy",
      );
      assert.equal(services.mysql.ports, undefined);
      assert.equal(services.nginx.ports[0].host_ip, "127.0.0.1");
      assert.equal(services.composer, undefined);
      assert.equal(services.mailhog, undefined);
      assert.equal(services.phpmyadmin, undefined);
      assert.equal(
        services.mysql.volumes.find((v) => v.target === "/var/lib/mysql").type,
        "volume",
      );
      assert.ok(
        services.mysql.volumes.some((v) =>
          v.source?.endsWith("config/mariadb.conf"),
        ),
      );
      assert.ok(normal.volumes.some((v) => v.target === "/var/www/crosswind"));
      assert.ok(
        normal.volumes.some((v) => v.target === "/var/www/local-packages"),
      );
      assert.deepEqual(debug.extra_hosts, normal.extra_hosts);
      if (linux)
        assert.match(JSON.stringify(debug.extra_hosts), /host-gateway/);
      else assert.equal(debug.extra_hosts, undefined);
    },
  );
}

test(
  "nginx routes only Xdebug triggers to PHP with JIT disabled",
  {
    skip:
      !process.env.CLOAKWP_TEST_IMAGE &&
      "Set CLOAKWP_TEST_IMAGE to a local CloakWP PHP image",
  },
  async (t) => {
    const compose = await stack(t, process.platform === "linux", {
      documentRoot: "web",
    });
    await compose(
      "up",
      "-d",
      "--no-build",
      "--no-deps",
      "wordpress",
      "wordpress-debug",
      "nginx",
    );
    const host = await compose("port", "nginx", "80");
    const normal = {
      https: false,
      modes: [],
      jit: "tracing",
      checksFiles: true,
    };
    const debug = {
      https: false,
      modes: ["debug", "profile"],
      jit: "disable",
      checksFiles: true,
    };
    async function check(path, expected, options) {
      const response = await fetch("http://" + host + path, options);
      assert.equal(response.status, 200, path);
      assert.deepEqual(await response.json(), expected, path);
    }
    // Compose can return before both nginx and PHP-FPM accept connections.
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        const response = await fetch("http://" + host, {
          signal: AbortSignal.timeout(1000),
        });
        await response.text();
        if (response.ok) break;
      } catch {
        // Connection refused during startup. The assertion below reports a persistent failure.
      }
      await sleep(100);
    }
    await check("/", normal);
    await check("/site/wp-admin/", normal);
    await checkEditorAssets(host, "/wp");
    const redirect = await fetch("http://" + host + "/site/wp-admin", {
      redirect: "manual",
    });
    assert.equal(redirect.headers.get("location"), "/site/wp-admin/");
    for (const file of [".env", "auth.json"]) {
      assert.equal((await fetch("http://" + host + "/" + file)).status, 404);
    }
    await check(
      "/",
      { ...normal, https: true },
      { headers: { "X-Forwarded-Proto": "https" } },
    );
    await check("/site/wp-json/?q=XDEBUG_TRIGGER", normal);
    await check("/?other_XDEBUG_SESSION=1", normal);
    await check("/?XDEBUG_IGNORE=1", normal);
    const before = await compose(
      "exec",
      "-T",
      "wordpress-debug",
      "sh",
      "-c",
      "ls /tmp/cachegrind* 2>/dev/null || true",
    );
    const [short, long] = await Promise.all(
      [2, 5].map((n) =>
        compose.local.run("profile", ["/?depth=" + n, "--focus", "allocate"]),
      ),
    );
    for (const [result, calls] of [
      [short, 3],
      [long, 6],
    ]) {
      assert.equal(result.http.status, 200);
      assert.equal(result.focus.functions[0].calls, calls);
      assert.equal(result.focus.functions[0].file, "web/index.php");
      assert.ok(
        result.topMemory.some(
          (row) =>
            row.name === "php::str_repeat" &&
            row.positiveSelfBytes >= calls * 4096,
        ),
      );
    }
    assert.equal(
      await compose(
        "exec",
        "-T",
        "wordpress-debug",
        "sh",
        "-c",
        "ls /tmp/cachegrind* 2>/dev/null || true",
      ),
      before,
    );
    await check("/?XDEBUG_TRIGGER=1", debug);
    await check("/?id=5&XDEBUG_SESSION_START=editor", debug);
    await check("/?XDEBUG_SESSION_STOP=1", debug);
    await check("/?XDEBUG_PROFILE=1", debug);
    await check("/site/wp-json/", debug, {
      method: "POST",
      headers: { cookie: "lang=en; XDEBUG_SESSION=editor" },
    });
    await check("/", normal);
    await compose("stop", "--timeout", "2", "wordpress-debug");
    await check("/", normal);
  },
);

test(
  "a minimal stack omits tools and keeps triggered requests on ordinary PHP",
  { skip: !docker && "Docker Compose is required" },
  async (t) => {
    const compose = await stack(t, false, {
      documentRoot: ".",
      features: { debug: false, mail: false },
    });
    const { services } = JSON.parse(
      await compose("config", "--format", "json"),
    );
    assert.deepEqual(Object.keys(services).sort(), [
      "mysql",
      "nginx",
      "wordpress",
    ]);
    assert.equal(services.nginx.environment.DEBUG_UPSTREAM, "wordpress:9000");
    assert.equal(services.nginx.environment.DOCUMENT_ROOT_SUFFIX, "");
    if (!image) return;
    await compose(
      "up",
      "-d",
      "--wait",
      "--no-build",
      "--no-deps",
      "wordpress",
      "nginx",
    );
    const host = await compose("port", "nginx", "80");
    const response = await fetch("http://" + host + "/?XDEBUG_SESSION=editor");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).modes, []);
    await checkEditorAssets(host, "");
  },
);

test(
  "stdio MCP pauses real PHP, restricts reads and releases the disposable debugger",
  {
    skip:
      !image || !process.env.CLOAKWP_TEST_DBGP
        ? "Set CLOAKWP_TEST_IMAGE and CLOAKWP_TEST_DBGP=1 or the path to a pinned archive"
        : false,
    timeout: 120000,
  },
  async (t) => {
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const {
      StdioClientTransport,
    } = require("@modelcontextprotocol/sdk/client/stdio.js");
    const linux = process.platform === "linux",
      debugPort = await port();
    const compose = await stack(t, linux, {}, debugPort);
    await compose(
      "up",
      "-d",
      "--wait",
      "--no-build",
      "--no-deps",
      "wordpress",
      "wordpress-debug",
      "nginx",
    );
    const settings = compose.local.settings;
    const { root, ports } = settings;
    // A second checkout can use the same project name. Reject its routes
    // and mounts before a debugger is launched or a GET could be sent.
    const { runtime } = require("../lib/xdebug/mcp/runtime");
    const signal = new AbortController().signal;
    await assert.rejects(
      runtime({ ...settings, ports: { http: 0 } }, {}, signal),
      /HTTP port/,
    );
    await assert.rejects(
      runtime({ ...settings, wordpress: path.dirname(root) }, {}, signal),
      /mounted/,
    );
    const listen = linux
      ? await compose(
          "exec",
          "-T",
          "wordpress-debug",
          "php",
          "-n",
          "-r",
          'echo gethostbyname("host.docker.internal");',
        )
      : "127.0.0.1";
    const archive = process.env.CLOAKWP_TEST_DBGP;
    async function connect(timeout) {
      const client = new Client({ name: "fixture", version: "1" });
      t.after(() => client.close());
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            path.resolve(__dirname, "../bin/cloakwp-local.js"),
            "--root",
            root,
            "xdebug-mcp",
            "--listen",
            listen,
            "--port",
            String(debugPort),
            "--timeout",
            String(timeout),
            ...(archive === "1" ? [] : ["--archive", path.resolve(archive)]),
          ],
          env: { CLOAKWP_STATE_DIR: path.dirname(root) },
        }),
      );
      const tool = async (name, args = {}, error) => {
        const result = await client.callTool({
          name: "debug_" + name,
          arguments: args,
        });
        if (error) assert.match(result.content[0].text, error);
        else assert.ok(!result.isError, result.content[0].text);
        return result.structuredContent;
      };
      return { client, tool };
    }
    const start = { path: "/?depth=2", at: "public/index.php:4" };
    const { client, tool } = await connect(30000);
    const paused = await tool("request", start);
    assert.equal(paused.status, "paused");
    assert.equal(paused.line, 4);
    assert.equal((await tool("stack")).frames[0].file, "public/index.php");
    assert.deepEqual(await tool("variable", { name: "$depth" }), {
      type: "int",
      value: "2",
    });
    await tool("variable", { name: "$_ENV" }, /sensitive/);
    await tool("request", start, /Detach/);
    // Ordinary requests keep using normal PHP while the debug worker waits.
    const ordinary = await fetch("http://127.0.0.1:" + ports.http + "/");
    assert.deepEqual((await ordinary.json()).modes, []);
    await tool("remove_breakpoint", { id: paused.breakpoint.id });
    assert.equal((await tool("continue", { command: "step_over" })).line, 5);
    await tool("variable", { name: "$chunk" }, /160 bytes/);
    const bp = await tool("add_breakpoint", { at: start.at });
    await tool("continue", { command: "step_into" });
    assert.equal((await tool("variable", { name: "$depth" })).value, "1");
    await tool("remove_breakpoint", { id: bp.id });
    await tool("continue", { command: "step_out" });
    const done = await tool("detach");
    assert.equal(done.http.status, 200);
    assert.deepEqual(Object.keys(done.http).sort(), [
      "bytes",
      "status",
      "totalMs",
    ]);
    const miss = await tool("request", {
      ...start,
      at: "public/wp/wp-admin/index.php:4",
    });
    assert.equal(miss.status, "complete");
    assert.equal(miss.http.status, 200);
    await tool("request", start);
    await client.close();
    const short = await connect(1800);
    assert.equal((await short.tool("request", start)).status, "paused");
    await sleep(2100);
    await short.tool("stack", {}, /No paused/);
    await short.client.close();
  },
);
