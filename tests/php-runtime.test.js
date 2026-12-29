const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { copyFileSync, mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: sleep } = require("node:timers/promises");

function stack(t, linux = false) {
  const root = mkdtempSync(path.join(tmpdir(), "spinup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "public"));
  copyFileSync(
    path.join(__dirname, "fixtures/index.php"),
    path.join(root, "public/index.php"),
  );
  const name = path.basename(root).toLowerCase();
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    APP_NAME: name,
    LOCAL_DOMAIN: "localhost",
    DB_NAME: "unused",
    DB_USER: "unused",
    DB_PASSWORD: "unused",
    DB_ROOT_PASSWORD: "unused",
    VOLUME_WORDPRESS_PATH: root + "/",
    VOLUME_LOCAL_PACKAGES_PATH: root,
    VOLUME_CROSSWIND_PATH: root,
    NGINX_HOST_PORT: "127.0.0.1:",
    SPINUP_TEST_IMAGE: process.env.SPINUP_TEST_IMAGE,
  };
  const files = ["docker-compose.yml"];
  if (linux) files.push("docker-compose.linux.yml");
  if (env.SPINUP_TEST_IMAGE) files.push("tests/fixtures/compose.yml");
  return (...args) =>
    execFileSync(
      "docker-compose",
      ["-p", name, ...files.flatMap((f) => ["-f", f]), ...args],
      {
        cwd: path.join(__dirname, ".."),
        env,
        encoding: "utf8",
        timeout: 30000,
      },
    ).trim();
}

for (const linux of [false, true]) {
  test(`both PHP services share code and networking (${linux ? "Linux" : "Desktop"})`, (t) => {
    const compose = stack(t, linux);
    const { services } = JSON.parse(compose("config", "--format", "json"));
    const normal = services.wordpress;
    const debug = services["wordpress-debug"];
    assert.deepEqual(debug.build, normal.build);
    for (const mount of normal.volumes)
      assert.deepEqual(
        debug.volumes.find((v) => v.target === mount.target),
        mount,
      );
    assert.ok(services.nginx.depends_on.wordpress);
    assert.ok(services.nginx.depends_on["wordpress-debug"]);
    assert.deepEqual(debug.extra_hosts, normal.extra_hosts);
    if (linux) assert.match(JSON.stringify(debug.extra_hosts), /host-gateway/);
    else assert.equal(debug.extra_hosts, undefined);
  });
}

test(
  "nginx routes only Xdebug triggers to PHP with JIT disabled",
  {
    skip:
      !process.env.SPINUP_TEST_IMAGE &&
      "Set SPINUP_TEST_IMAGE to a local Spinup PHP image",
  },
  async (t) => {
    const compose = stack(t, process.platform === "linux");
    t.after(() => compose("down", "--timeout", "2"));
    compose(
      "up",
      "-d",
      "--no-build",
      "--no-deps",
      "wordpress",
      "wordpress-debug",
      "nginx",
    );
    const host = compose("port", "nginx", "80");
    const normal = { modes: [], jit: "tracing", checksFiles: true };
    const debug = {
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
    await check("/site/wp-json/?q=XDEBUG_TRIGGER", normal);
    await check("/?other_XDEBUG_SESSION=1", normal);
    await check("/?XDEBUG_IGNORE=1", normal);
    await check("/?XDEBUG_TRIGGER=1", debug);
    await check("/?id=5&XDEBUG_SESSION_START=editor", debug);
    await check("/?XDEBUG_SESSION_STOP=1", debug);
    await check("/?XDEBUG_PROFILE=1", debug);
    await check("/site/wp-json/", debug, {
      method: "POST",
      headers: { cookie: "lang=en; XDEBUG_SESSION=editor" },
    });
    await check("/", normal);
    compose("stop", "--timeout", "2", "wordpress-debug");
    await check("/", normal);
  },
);
