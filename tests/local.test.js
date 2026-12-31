const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createLocal, createSite, defineConfig } = require("..");

function folder(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(tmpdir(), "cloakwp local-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function cli(root, args) {
  return spawnSync(
    process.execPath,
    [path.join(__dirname, "../bin/cloakwp-local.js"), ...args],
    {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      encoding: "utf8",
    },
  );
}
function write(root, name, content = "") {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test("project discovery, dotenv precedence, async config and secret boundaries", async (t) => {
  const root = folder(t);
  write(
    root,
    ".env",
    "DB_PASSWORD=secret1\nAPP_NAME=base\nMULTISITE=true\nNGINX_HOST_PORT=8123",
  );
  write(
    root,
    ".env.local",
    "DB_PASSWORD=secret2\nNGINX_HOST_PORT=8124\nPATH=/invalid",
  );
  write(root, "site/web/wp/wp-settings.php");
  write(
    root,
    "cloakwp.local.mjs",
    `export default async ({env}) => ({
    wordpress:"site", ports:{http:Number(env.NGINX_HOST_PORT)+1}, compose:{command:["example","compose"]}
  })`,
  );
  const env = {
    DB_PASSWORD: "secret3",
    PATH: "/shell",
    APP_NAME: "shell",
    NGINX_HOST_PORT: "8122",
  };
  const before = { ...process.env };
  const calls = [];
  const local = await createLocal({
    root,
    env,
    runner: (call) => {
      calls.push(call);
      return 0;
    },
  });
  assert.equal(local.settings.name, "shell");
  assert.equal(local.settings.ports.http, 8125);
  assert.equal(local.settings.documentRoot, "web");
  assert.equal(local.settings.corePath, "wp");
  assert.equal(local.settings.multisite, true);
  assert.equal(local.settings.wordpress, path.join(root, "site"));
  await local.run("wp", ["core", "version"]);
  assert.ok(calls[0].argv.includes("--path=/var/www/html/web/wp"));
  assert.equal(calls[0].env.DB_PASSWORD, "secret2");
  assert.equal(calls[0].env.PATH, "/shell");
  assert.equal(env.DB_PASSWORD, "secret3");
  assert.deepEqual({ ...process.env }, before);
  assert.doesNotMatch(JSON.stringify(local), /secret/);
  for (const args of [["--json", "config"], ["config"], ["--dry-run", "up"]]) {
    const result = cli(root, args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /secret/);
  }
});

test("defaults distinguish projects with the same folder name and detect classic WordPress", async (t) => {
  const names = new Set();
  for (const i of [0, 1]) {
    const root = path.join(folder(t), "same name");
    write(root, "wp-settings.php");
    const { settings: s } = await createLocal({ root, env: {} });
    assert.equal(s.documentRoot, ".");
    assert.equal(s.corePath, ".");
    assert.equal(s.name, s.project);
    assert.equal(s.ports.database, false);
    assert.equal(s.bind, "127.0.0.1");
    assert.equal(s.database.directory, undefined);
    assert.equal(s.database.image, "mariadb:10.11");
    assert.equal(s.packages, undefined);
    assert.equal(s.crosswind, undefined);
    assert.match(s.name, /^same-name-/);
    names.add(s.name);
  }
  assert.equal(names.size, 2);
});

test("volume variables resolve from the installed package and preserve the database", async (t) => {
  const root = folder(t);
  const site = path.join(root, "site");
  write(site, "public/index.php");
  write(site, "data/db/ibdata1");
  write(site, "data/db/mysql_upgrade_info", "10.7.8-MariaDB");
  const relative = path.relative(path.resolve(__dirname, ".."), site);
  const env = {
    APP_NAME: "sample",
    VOLUME_WORDPRESS_PATH: relative,
    COMPOSE_PROJECT_NAME: "team-network",
    VOLUME_LOCAL_PACKAGES_PATH: relative,
  };
  const { settings: s } = await createLocal({ root, env });
  assert.equal(s.wordpress, site);
  assert.equal(s.packages, site);
  assert.equal(s.ports.database, 3306);
  assert.equal(s.project, "team-network");
  assert.equal(s.database.directory, path.join(site, "data/db"));
  assert.equal(s.database.image, "mariadb:10.7");
  write(site, "data/db/mysql_upgrade_info", "11.4.0");
  await assert.rejects(createLocal({ root, env }), /database.image/);
  const explicit = await createLocal({
    root,
    env,
    config: { database: { image: "mariadb:11.4" } },
  });
  assert.equal(explicit.settings.database.image, "mariadb:11.4");
  write(root, "sitedata/db/ibdata1");
  await assert.rejects(createLocal({ root, env }), /database.directory/);
});

test("configuration fails early on ambiguity, typos and invalid interpolation", async (t) => {
  const root = folder(t);
  write(root, "cloakwp.local.json", '{"name":"explicit"}');
  write(root, "cloakwp.local.cjs", 'module.exports={name:"wrong"};');
  await assert.rejects(createLocal({ root }), /Multiple/);
  const project = await createLocal({ root, config: "cloakwp.local.json" });
  assert.equal(project.settings.name, "explicit");
  for (const [config, problem] of [
    [{ prts: {} }, /prts/],
    [{ ports: { htp: 8081 } }, /ports.htp/],
    [{ ports: { http: "8080:90" } }, /ports.http/],
    [{ ports: { http: 65536 } }, /ports.http/],
    [{ ports: { http: 8025 } }, /different host port/],
    [{ name: "Bad Name" }, /APP_NAME/],
    [{ documentRoot: "../private" }, /documentRoot/],
    [{ corePath: "a; return 200" }, /corePath/],
    [{ features: { debug: "sometimes" } }, /features.debug/],
    [{ compose: { command: "docker compose" } }, /compose.command/],
    [{ compose: { files: [] } }, /compose.files/],
    [{ commands: { up: "bad" } }, /commands.up/],
  ])
    await assert.rejects(createLocal({ root, config, env: {} }), problem);
});

test("compose replacement, command decoration, lifecycle order and a custom runner", async (t) => {
  const root = folder(t);
  write(root, "stack/own.yml");
  write(root, "extra.yml");
  const events = [];
  const config = defineConfig({
    compose: {
      files: ["stack/own.yml"],
      overrides: ["extra.yml"],
      command: ["podman", "compose"],
      profiles: ["cache"],
    },
    commands: {
      up: async ({ defaults, exec, compose }, args) => [
        exec("preflight", "two words"),
        ...defaults.up(args),
        compose("exec", "app", "verify"),
      ],
      greet: ({ exec }, args) => [exec("hello", ...args)],
    },
    hooks: {
      before: ({ command }) => events.push("before " + command),
      after: () => events.push("after"),
      error: () => events.push("error"),
    },
    runner: ({ argv, cwd }) => {
      assert.equal(cwd, root);
      events.push(argv);
      return 0;
    },
  });
  const local = await createLocal({ root, platform: "linux", env: {}, config });
  assert.deepEqual(local.settings.profiles, ["cache"]);
  assert.equal((await local.plan("up")).length, 3);
  assert.deepEqual(events, []);
  await local.run("up", ["--wait-timeout", "30"]);
  const prefix = [
    "podman",
    "compose",
    "--project-directory",
    root,
    "-f",
    path.join(root, "stack/own.yml"),
    "-f",
    path.join(root, "extra.yml"),
  ];
  assert.deepEqual(events, [
    "before up",
    ["preflight", "two words"],
    [...prefix, "up", "-d", "--wait", "--wait-timeout", "30"],
    [...prefix, "exec", "app", "verify"],
    "after",
  ]);
  await local.run("greet", ["--name", "$word"]);
  assert.deepEqual(events.at(-2), ["hello", "--name", "$word"]);
  await assert.rejects(local.plan("constructor"), /Unknown command/);
});

test("discovery falls back only for the version probe and never retries failed commands", async (t) => {
  const calls = [];
  const errors = [];
  const local = await createLocal({
    root: folder(t),
    env: {},
    config: {
      commands: { test: ({ compose }) => [compose("up"), compose("down")] },
      hooks: {
        after: () => assert.fail("after called"),
        error: ({ error }) => errors.push(error.exitCode),
      },
    },
    runner: ({ argv }) => {
      calls.push(argv);
      if (argv[0] === "docker") return 1;
      if (argv.at(-1) === "version") return 0;
      return 19;
    },
  });
  await assert.rejects(local.run("test"), { exitCode: 19 });
  assert.deepEqual(errors, [19]);
  assert.deepEqual(calls[0], ["docker", "compose", "version"]);
  assert.deepEqual(calls[1], ["docker-compose", "version"]);
  assert.equal(calls[2][0], "docker-compose");
  assert.equal(calls.length, 3);
});

test("doctor reports missing mounts and engine, up leaves no unexpected directories", async (t) => {
  const root = folder(t);
  const local = await createLocal({
    root,
    env: {},
    config: { wordpress: "absent", proxy: false },
    runner: () => {
      throw Object.assign(Error("unavailable"), { code: "ENOENT" });
    },
  });
  await assert.rejects(local.run("up"), /Missing directory/);
  const report = await local.doctor();
  assert.deepEqual(
    report.filter((c) => c.status === "error").map((c) => c.name),
    ["Project paths", "Web root", "Compose"],
  );
  assert.deepEqual(fs.readdirSync(root), []);
});

test("tool wrappers respect TTY, debugging and UID preferences", async (t) => {
  const options = {
    root: folder(t),
    env: {},
    interactive: false,
    config: { user: "501:20", features: { debug: false } },
  };
  const local = await createLocal(options);
  assert.deepEqual((await local.plan("composer", ["install"])).at(-1).compose, [
    "run",
    "--rm",
    "-T",
    "--user",
    "501:20",
    "-e",
    "HOME=/tmp",
    "composer",
    "install",
  ]);
  assert.deepEqual((await local.plan("reload"))[0].compose, [
    "kill",
    "-s",
    "USR2",
    "wordpress",
  ]);
  await assert.rejects(local.plan("wp-debug"), /features.debug/);
  const tty = await createLocal({ ...options, interactive: true, config: {} });
  const debug = (await tty.plan("wp-debug", ["core", "version"]))[0].compose;
  assert.ok(debug.includes("wordpress-debug"));
  assert.ok(!debug.includes("-T"));
});

test("dc forwards argv verbatim, including help, leading zeros and separators", (t) => {
  const root = folder(t);
  write(
    root,
    "echo.cjs",
    "console.log(JSON.stringify(process.argv.slice(2)));process.exitCode=23;",
  );
  write(
    root,
    "cloakwp.local.json",
    JSON.stringify({ compose: { command: [process.execPath, "echo.cjs"] } }),
  );
  const tail = [
    "exec",
    "-T",
    "wordpress",
    "--help",
    "-p",
    "007",
    "0x10",
    "--version",
    "",
    "--",
    "a b",
    ";exit 1",
  ];
  const result = cli(root, ["dc", ...tail]);
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).slice(-tail.length), tail);
  assert.equal(cli(root, ["--bad", "up"]).status, 1);
  assert.equal(cli(root, ["--help"]).status, 0);
});

test("the package exposes one CLI and only registered command names", async (t) => {
  assert.deepEqual(Object.keys(require("../package.json").bin), [
    "cloakwp-local",
  ]);
  const root = folder(t);
  const local = await createLocal({ root, env: {} });
  for (const name of ["start", "ps", "compose", "docker-compose"]) {
    assert.ok(!local.commands.includes(name));
    await assert.rejects(local.plan(name), /Unknown command/);
  }
  const custom = await createLocal({
    root,
    env: {},
    config: { commands: { start: ({ defaults }) => defaults.status() } },
  });
  assert.deepEqual(await custom.plan("start"), [{ compose: ["ps"] }]);
});

test("init protects existing files, dry runs skip processes and hooks", (t) => {
  const root = folder(t);
  assert.equal(cli(root, ["--dry-run", "init"]).status, 0);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(cli(root, ["init"]).status, 0);
  assert.equal(cli(root, ["init"]).status, 1);
  assert.equal(cli(root, ["--dry-run", "health"]).status, 0);
  write(
    root,
    "cloakwp.local.mjs",
    `export default {runner:()=>{throw Error("spawned")}, hooks:{before:()=>{throw Error("hook")}}}`,
  );
  assert.equal(cli(root, ["--dry-run", "up"]).status, 0);
  assert.match(cli(root, ["up"]).stderr, /hook/);
});

test("create provisions a fresh private setup and never overwrites a project", async (t) => {
  const root = path.join(folder(t), "new");
  const calls = [];
  const result = await createSite(root, {
    proxy: false,
    runner: ({ argv }) => {
      calls.push(argv);
      return 0;
    },
  });
  assert.match(result.url, /^http:\/\/127.0.0.1:/);
  assert.equal(calls.at(-1).includes("install"), true);
  assert.equal(calls.at(-2).includes("download"), true);
  const file = path.join(root, ".env.local");
  const credentials = fs.readFileSync(file, "utf8");
  assert.match(credentials, /DB_ROOT_PASSWORD=[a-f0-9]{64}/);
  if (process.platform !== "win32")
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(calls), /[a-f0-9]{64}/);
  await assert.rejects(createSite(root), /new directory/);
  assert.equal(fs.readFileSync(file, "utf8"), credentials);
});

test("doctor distinguishes its running services from a conflicting host port", async (t) => {
  const root = path.join(folder(t), "site");
  write(root, "public/wp/wp-settings.php");
  const server = require("node:net").createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const http = server.address().port;
  let ps = "";
  const local = await createLocal({
    root,
    env: {},
    config: { proxy: false, ports: { http }, features: { mail: false } },
    runner: ({ onOutput }) => {
      onOutput?.(ps);
      return 0;
    },
  });
  const conflict = (await local.doctor()).find(
    (check) => check.name === "Host ports",
  );
  assert.equal(conflict.status, "error");
  assert.match(conflict.message, /ports.http/);
  const row = { Publishers: [{ PublishedPort: http }] };
  for (ps of [
    JSON.stringify([row]),
    JSON.stringify(row) + "\n" + JSON.stringify({}),
  ]) {
    assert.ok((await local.doctor()).every((item) => item.status === "ok"));
  }
});

test("rebuild includes the one-off Composer image and down handles disabled profiles", async (t) => {
  const local = await createLocal({ root: folder(t), env: {} });
  assert.deepEqual(await local.plan("rebuild"), [
    { compose: ["build", "composer"] },
    { compose: ["up", "-d", "--wait", "--build", "--force-recreate"] },
    { proxy: "up" },
  ]);
  assert.deepEqual(await local.plan("down"), [
    { compose: ["--profile", "*", "down"] },
    { proxy: "down" },
  ]);
});

test("host commands can run with no Docker installation and validate every step first", async (t) => {
  const root = folder(t);
  const local = await createLocal({
    root,
    env: {},
    config: {
      commands: {
        plain: ({ exec }) => [exec(process.execPath, "-e", "process.exit(0)")],
        partial: ({ exec }) => [
          exec(
            process.execPath,
            "-e",
            "require('fs').writeFileSync('started','')",
          ),
          { compose: [42] },
        ],
      },
    },
  });
  await local.run("plain");
  await assert.rejects(local.run("partial"), /Invalid step/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test(
  "doctor flags private Linux mounts without changing their permissions",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = folder(t);
    write(root, "public/wp/wp-settings.php");
    const local = await createLocal({
      root,
      platform: "linux",
      env: {},
      config: { features: { mail: false } },
      runner: () => 0,
    });
    const checks = await local.doctor();
    assert.equal(
      checks.find((item) => item.name === "Bind permissions").status,
      "warning",
    );
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);
  },
);
