const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { defaultHostname, resolveProxy } = require("./proxy");
const { availablePort } = require("./ports");

function wpConfig(password) {
  const keys = [
    "AUTH_KEY",
    "SECURE_AUTH_KEY",
    "LOGGED_IN_KEY",
    "NONCE_KEY",
    "AUTH_SALT",
    "SECURE_AUTH_SALT",
    "LOGGED_IN_SALT",
    "NONCE_SALT",
  ];
  return `<?php
// Local development only. WordPress loads this file from above public/.
define('DB_NAME', 'wordpress');
define('DB_USER', 'wordpress');
define('DB_PASSWORD', '${password}');
define('DB_HOST', 'mysql');
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
define('WP_ENVIRONMENT_TYPE', 'local');
$table_prefix = 'wp_';
${keys.map((key) => "define('" + key + "', '" + randomBytes(48).toString("hex") + "');").join("\n")}

if (!defined('ABSPATH')) {
    define('ABSPATH', __DIR__ . '/public/');
}
require_once ABSPATH . 'wp-settings.php';
`;
}

async function createSite(
  root,
  {
    port,
    runner,
    hostname,
    proxy = hostname !== undefined || process.env.CLOAKWP_PROXY !== "off",
  } = {},
) {
  if (fs.existsSync(root))
    throw Error("Choose a new directory. Nothing was changed at " + root + ".");
  if (
    port !== undefined &&
    (!Number.isInteger(port) || port < 1 || port > 65535)
  )
    throw Error("Choose an HTTP port from 1 to 65535.");
  const used = new Set();
  const ports = {
    http: await availablePort(port ?? 8080, used, port !== undefined),
    mail: await availablePort(8025, used),
    smtp: await availablePort(1025, used),
  };
  const name = "wp-" + randomBytes(6).toString("hex");
  if (typeof proxy !== "boolean" || (!proxy && hostname !== undefined))
    throw Error("Use either a hostname or proxy: false.");
  const config = {
    proxy: proxy
      ? {
          hostname:
            hostname ??
            process.env.CLOAKWP_HOSTNAME ??
            defaultHostname(path.basename(root)),
        }
      : false,
    name,
    wordpress: ".",
    documentRoot: "public",
    corePath: ".",
    multisite: false,
    bind: "127.0.0.1",
    ports: { ...ports, database: false },
    features: { mail: true, admin: false },
    compose: { project: name },
    ...(process.platform === "linux"
      ? { user: process.getuid() + ":" + process.getgid() }
      : {}),
  };
  const { url } = resolveProxy({ config, env: process.env, root }, config);
  fs.mkdirSync(root);
  const write = (file, data, mode) =>
    fs.writeFileSync(path.join(root, file), data, { flag: "wx", mode });
  fs.mkdirSync(path.join(root, "public"));
  write(".gitignore", "/.env.local\n/wp-config.php\n/public/\n");
  const password = randomBytes(32).toString("hex");
  write(
    ".env.local",
    [
      "DB_HOST=mysql",
      "DB_NAME=wordpress",
      "DB_USER=wordpress",
      "DB_PASSWORD=" + password,
      "DB_ROOT_PASSWORD=" + randomBytes(32).toString("hex"),
      "",
    ].join("\n"),
    0o600,
  );
  write("wp-config.php", wpConfig(password));
  write("cloakwp.local.json", JSON.stringify(config, null, 2) + "\n");
  const { createLocal } = require("./index");
  const local = await createLocal({ root, runner });
  try {
    await local.run("up");
    await local.run("wp", ["core", "download"]);
    await local.run("wp", [
      "core",
      "install",
      "--url=" + url,
      "--title=Local WordPress",
      "--admin_user=admin",
      "--admin_email=admin@example.test",
      "--skip-email",
    ]);
    return { root, url };
  } catch (error) {
    error.message +=
      " Project files remain at " +
      root +
      ". Run cloakwp-local doctor there and resume setup from the README.";
    throw error;
  }
}
module.exports = { createSite };
