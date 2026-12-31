const assert = require("node:assert/strict");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createLocal, createSite } = require("..");

test(
  "install, use and restart a fresh WordPress site",
  {
    skip:
      process.env.CLOAKWP_TEST_INSTALL !== "1" &&
      "Set CLOAKWP_TEST_INSTALL=1 to build images and download WordPress",
    timeout: 600000,
  },
  async (t) => {
    const parent = fs.mkdtempSync(path.join(tmpdir(), "cloakwp-create-"));
    const root = path.join(parent, "example");
    t.after(async () => {
      if (fs.existsSync(path.join(root, "cloakwp.local.json"))) {
        const local = await createLocal({ root });
        await local.run("down", [
          "--volumes",
          "--rmi",
          "local",
          "--timeout",
          "2",
        ]);
      }
      fs.rmSync(parent, { recursive: true, force: true });
    });
    const { url } = await createSite(root, {
      proxy: false,
      // WP-CLI prints the random admin password during installation.
      runner: (call, run) =>
        run(
          call.argv.includes("install") ? { ...call, stdio: "ignore" } : call,
        ),
    });
    const env = {
      ...process.env,
      CLOAKWP_STATE_DIR: path.join(parent, "private"),
    };
    const local = await createLocal({ root, env });
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(url + "/wp-login.php")).status, 200);
    assert.deepEqual(
      (await local.doctor()).filter((c) => c.status === "error"),
      [],
    );
    await local.run("composer", ["--version"]);
    await local.run("php", [
      "-r",
      'exit(mail("test@example.test", "test delivery", "hello", "From: site@example.test") ? 0 : 1);',
    ]);
    const messages = await (
      await fetch(
        "http://127.0.0.1:" + local.settings.ports.mail + "/api/v1/messages",
      )
    ).json();
    assert.ok(
      messages.messages.some((item) => item.Subject === "test delivery"),
    );
    const snap = (...args) => local.run("snapshot", args);
    const query = (sql) => local.run("wp", ["db", "query", sql]);
    const expectTitle = (title) =>
      local.run("wp", [
        "eval",
        'exit(get_option("blogname")===' + JSON.stringify(title) + " ? 0 : 1);",
      ]);
    const saved = await snap("save", "baseline");
    const folder = path.join(
      local.settings.stateDirectory,
      "snapshots",
      "baseline",
    );
    const dump = path.join(folder, "data.sql");
    const meta = path.join(folder, "snapshot.json");
    const original = fs.readFileSync(dump);
    assert.ok(saved.tables.includes("wp_options"));
    assert.equal(fs.statSync(dump).mode & 0o077, 0);
    assert.equal((await snap("list")).length, 1);
    await assert.rejects(snap("save", "baseline"), /already exists/);
    assert.equal((await snap("verify", "baseline")).verified, true);
    await local.run("wp", ["option", "update", "blogname", "after"]);
    await query("CREATE TABLE extra_table (n INT) ENGINE=InnoDB");
    await assert.rejects(snap("restore", "baseline"), /--yes/);
    fs.appendFileSync(dump, "THIS IS NOT SQL;\n");
    await assert.rejects(snap("restore", "baseline", "--yes"), /checksum/);
    // A matching checksum alone is insufficient. Force the trial import to fail.
    const { digest } = require("../lib/snapshots");
    fs.writeFileSync(
      meta,
      JSON.stringify({
        ...saved,
        bytes: fs.statSync(dump).size,
        sha256: await digest(dump),
      }),
    );
    await assert.rejects(
      snap("restore", "baseline", "--yes"),
      /Trial import failed/,
    );
    await expectTitle("after");
    fs.writeFileSync(dump, original);
    fs.writeFileSync(meta, JSON.stringify(saved));
    // Exercise reversal after the live swap, before dropping the previous tables.
    const failCheck = await createLocal({
      root,
      env,
      runner: (call, next) => {
        if (
          call.argv.at(-1) === "wordpress" &&
          call.argv.some((v) => v.includes("mariadb-check"))
        )
          return 1;
        return next(call);
      },
    });
    await assert.rejects(
      failCheck.run("snapshot", ["restore", "baseline", "--yes"]),
      /Reinstated/,
    );
    await expectTitle("after");
    const { backup } = await snap("restore", "baseline", "--yes");
    assert.match(backup, /^before-/);
    await expectTitle("Local WordPress");
    await query("CREATE TABLE extra_table (n INT) ENGINE=InnoDB");
    await snap("restore", backup, "--yes");
    await expectTitle("after");
    await query("SELECT * FROM extra_table");
    await query("CREATE VIEW unsupported AS SELECT n FROM extra_table");
    await assert.rejects(snap("save", "unsupported"), /views/);
    await query("DROP VIEW unsupported");

    // Two moves per table produce a single RENAME over 128 KiB, too large
    // to pass as one argument to a Linux process in the database container.
    const network = Array.from(
      { length: 512 },
      (_, i) => "site_" + i + "_" + "x".repeat(48),
    );
    await query(
      network
        .map(
          (name) =>
            "CREATE TABLE " + name + " (id INT PRIMARY KEY) ENGINE=InnoDB;",
        )
        .join("\n"),
    );
    await snap("save", "network");
    await query("DROP TABLE " + network[0] + ", " + network.at(-1));
    await snap("restore", "network", "--yes");
    await query(
      "SELECT * FROM " + network[0] + " JOIN " + network.at(-1) + " USING (id)",
    );
    await local.run("down", ["--timeout", "2"]);
    await local.run("up", ["--no-build"]);
    await local.run("wp", ["core", "is-installed"]);
  },
);
