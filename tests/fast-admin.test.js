const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");

function compose(site = "") {
  return spawnSync(
    process.execPath,
    ["bin/spinup-local-wp.js", "dc", "config", "--format", "json"],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SPINUP_FAST_ADMIN: site,
      },
    },
  );
}

function services(site) {
  const result = compose(site);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services;
}

test("the default stack uses the original PHP service", () => {
  const stack = services();
  assert.equal(stack["wordpress-fast"], undefined);
  assert.equal(stack.nginx.environment.PHP_BACKEND, "wordpress:9000");
  assert.equal(stack.wordpress.environment?.XDEBUG_MODE, undefined);
});

test("the optional pool shares the site and isolates Xdebug settings", () => {
  const stack = services("test-site");
  const fast = stack["wordpress-fast"];
  assert.equal(fast.environment.XDEBUG_MODE, "off");
  assert.equal(stack.wordpress.environment?.XDEBUG_MODE, undefined);
  assert.deepEqual(fast.build, stack.wordpress.build);
  for (const mount of stack.wordpress.volumes) {
    assert.deepEqual(
      fast.volumes.find((v) => v.target === mount.target),
      mount,
    );
  }
  assert.equal(stack.nginx.environment.SPINUP_FAST_ADMIN, "test-site");
  assert.ok(stack.nginx.depends_on.wordpress);
  assert.ok(stack.nginx.depends_on["wordpress-fast"]);
});

test("paths and regex patterns cannot enter the nginx template", () => {
  for (const value of ["test/site", ".*", "test;"]) {
    const result = compose(value);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /single lowercase site slug/);
  }
});
