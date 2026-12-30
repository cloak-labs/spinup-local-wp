const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { createLocal, createSite } = require("..");

function fixture(t) {
  const parent = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "cloak-tests-")),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "site");
  fs.mkdirSync(root);
  const env = {
    CLOAKWP_STATE_DIR: path.join(parent, "state"),
    PORTLESS_STATE_DIR: path.join(parent, "proxy"),
  };
  return { root, env };
}

test("Portless is the default, with explicit HTTP and custom stack escape hatches", async (t) => {
  const opts = fixture(t);
  const local = await createLocal({ ...opts, config: { name: "my_site" } });
  assert.equal(local.settings.url, "https://my-site.localhost");
  assert.equal(local.settings.proxy.provider, "portless");
  if (Number(process.versions.node.split(".")[0]) < 24) {
    await assert.rejects(local.run("proxy", ["up"]), /Node 24/);
    assert.ok(
      (await local.doctor()).some(
        (check) =>
          check.name === "HTTPS (portless)" && check.status === "error",
      ),
    );
  }
  assert.deepEqual((await local.plan("up")).at(-1), { proxy: "up" });
  assert.deepEqual(await local.plan("stop", ["wordpress"]), [
    { compose: ["stop", "wordpress"] },
  ]);
  assert.deepEqual(await local.plan("dc", ["up"]), [{ compose: ["up"] }]);
  assert.equal(
    (await createLocal({ ...opts, config: { proxy: false } })).settings.url,
    "http://127.0.0.1:8080",
  );
  assert.equal(
    (
      await createLocal({
        ...opts,
        config: { compose: { files: ["own.yml"] } },
      })
    ).settings.proxy,
    false,
  );
  await assert.rejects(
    createLocal({ ...opts, config: { proxy: { hostname: "my.other.test" } } }),
    /localhost/,
  );
  await assert.rejects(
    createLocal({ ...opts, config: { proxy: { provider: {} } } }),
    /up and down/,
  );
  await assert.rejects(
    createSite(path.join(opts.root, "bad"), { hostname: "https://bad" }),
    /DNS name/,
  );
  assert.equal(fs.existsSync(path.join(opts.root, "bad")), false);
});

test("custom provider replaces Portless, uses the runner, and leaves plans free of side effects", async (t) => {
  const opts = fixture(t);
  const calls = [];
  const local = await createLocal({
    ...opts,
    config: {
      phpImage: "build",
      compose: { command: ["compose"] },
      proxy: {
        hostname: "my.site.test",
        port: 8443,
        provider: {
          name: "team",
          async up({ execute, port, hostname, url }) {
            assert.equal(url, "https://my.site.test:8443");
            await execute({ exec: ["route", hostname, String(port)] });
          },
          down({ hostname }) {
            calls.push(["release", hostname]);
          },
          check() {
            return "ready";
          },
        },
      },
    },
    runner: ({ argv }) => {
      calls.push(argv);
      return 0;
    },
  });
  await local.plan("up");
  assert.deepEqual(calls, []);
  await local.run("up");
  assert.ok(calls[0].includes("up"));
  assert.deepEqual(calls[1], ["route", "my.site.test", "8080"]);
  await local.run("down", ["--timeout", "2"]);
  assert.deepEqual(calls[3], ["release", "my.site.test"]);
  assert.ok((await local.doctor()).some((c) => c.message === "ready"));
});

test(
  "managed aliases never take over an existing Portless route",
  {
    skip:
      Number(process.versions.node.split(".")[0]) < 24 ||
      process.platform === "win32",
  },
  async (t) => {
    const opts = fixture(t);
    const dir = opts.env.PORTLESS_STATE_DIR;
    const { RouteStore } = await import("portless");
    const store = new RouteStore(dir);
    store.ensureDir();
    const key = path.join(dir, "key.pem"),
      cert = path.join(dir, "ca.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    const server = https.createServer(
      { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
      (_, res) => {
        res.setHeader("x-portless", "1");
        res.end();
      },
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const local = await createLocal({
      ...opts,
      config: { proxy: { hostname: "demo", port: server.address().port } },
      runner: () => {
        throw Error("unexpected command");
      },
    });
    const host = "demo.localhost";
    const route = () => store.loadRoutes().find((r) => r.hostname === host);
    const run = (action) => local.run("proxy", [action]);
    store.addRoute(host, 6100, 0);
    await assert.rejects(run("up"), /already routed/);
    assert.equal(route().port, 6100);
    store.addRoute(host, 8080, 0);
    await run("up");
    await run("down");
    assert.equal(route().port, 8080);
    store.removeRoute(host, 0);
    await run("up");
    await run("up");
    assert.equal(route().port, 8080);
    await run("down");
    assert.equal(route(), undefined);
    await run("up");
    store.addRoute(host, 7200, 0);
    await run("down");
    assert.equal(route().port, 7200);
  },
);

test("image selection uses the cache, pulls once on miss, falls back and respects user overrides", async (t) => {
  const opts = fixture(t);
  const config = {
    proxy: false,
    phpVersion: "8.3",
    compose: { command: ["compose"], overrides: ["extra.yml"] },
  };
  fs.writeFileSync(path.join(opts.root, "extra.yml"), "services: {}");
  const calls = [];
  let code = 0;
  const runner = ({ argv }) => {
    calls.push(argv);
    return argv[0] === "docker" ? code : 0;
  };
  const local = await createLocal({ ...opts, config, runner });
  const { reference } = local.settings.phpImage;
  assert.match(reference, /ghcr.io\/cloak-labs\/cloakwp-local-php:.*-php8\.3$/);
  await local.run("up");
  assert.deepEqual(calls[0], ["docker", "image", "inspect", reference]);
  assert.ok(calls[1].findIndex((v) => v.endsWith("image.yml")) >= 0);
  assert.ok(
    calls[1].findIndex((v) => v.endsWith("extra.yml")) >
      calls[1].findIndex((v) => v.endsWith("image.yml")),
  );
  code = 1;
  await local.run("composer", ["install"]);
  assert.deepEqual(calls[3], ["docker", "pull", reference]);
  assert.equal(
    calls[4].some((v) => v.endsWith("image.yml")),
    false,
  );
  const own = await createLocal({
    ...opts,
    config: { ...config, phpImage: "registry.example:5000/dev/wp:mine" },
    runner,
  });
  await own.run("up");
  assert.ok(calls[5].some((v) => v.endsWith("image.yml")));
  await assert.rejects(own.plan("rebuild"), /custom PHP image/);
  calls.length = 0;
  await local.run("up", ["--pull", "never"]);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["docker", "compose"],
  );
  code = 130;
  await assert.rejects(local.run("up"), /code 130/);
  assert.equal(calls.length, 3);
  assert.equal(
    (await createLocal({ ...opts, config: { phpVersion: "8.5" } })).settings
      .phpImage.mode,
    "build",
  );
});

test("snapshot safeguards reject traversal, remote databases and accidental replacement before execution", async (t) => {
  const opts = fixture(t);
  const runner = () => {
    throw Error("unexpected call");
  };
  const local = await createLocal({ ...opts, runner });
  assert.deepEqual(await local.run("snapshot", ["list"]), []);
  for (const args of [
    ["save", "../bad"],
    ["save", "a", "--yes"],
    ["restore", "a", "--force"],
    ["delete", "b"],
  ])
    await assert.rejects(local.plan("snapshot", args), /Use snapshot/);
  await assert.rejects(local.run("snapshot", ["restore", "a"]), /--yes/);
  const exposed = await createLocal({
    ...opts,
    runner,
    config: { environment: { CLOAKWP_STATE_DIR: "public/data" } },
  });
  await assert.rejects(exposed.run("snapshot", ["save", "a"]), /document root/);
  const remote = await createLocal({
    ...opts,
    runner,
    config: { environment: { DB_HOST: "remote.test" } },
  });
  await assert.rejects(
    remote.run("snapshot", ["save", "a"]),
    /local application database/,
  );
  const own = await createLocal({
    ...opts,
    runner,
    config: { compose: { files: ["custom.yml"] } },
  });
  await assert.rejects(
    own.plan("snapshot", ["save", "a"]),
    /Override commands.snapshot/,
  );
});
