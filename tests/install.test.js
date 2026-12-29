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
      // WP-CLI prints the random admin password during installation.
      runner: (call, run) =>
        run(
          call.argv.includes("install") ? { ...call, stdio: "ignore" } : call,
        ),
    });
    const local = await createLocal({ root });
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
    await local.run("down", ["--timeout", "2"]);
    await local.run("up", ["--no-build"]);
    await local.run("wp", ["core", "is-installed"]);
  },
);
