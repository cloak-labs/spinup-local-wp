const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isIPv4 } = require("node:net");
const { published } = require("./ports");
const dotenv = require("dotenv");

const assets = path.resolve(__dirname, "..");
const configFiles = ["mjs", "cjs", "js", "json"].map(
  (ext) => "cloakwp.local." + ext,
);

function readEnv(file) {
  try {
    return dotenv.parse(fs.readFileSync(file));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function discover(root) {
  const found = configFiles.filter((file) =>
    fs.existsSync(path.join(root, file)),
  );
  if (found.length > 1)
    throw Error(
      "Multiple CloakWP Local configs found. Select one with --config.",
    );
  return found[0];
}

async function load(options) {
  const root = fs.realpathSync(options.root ?? process.cwd());
  if (!fs.statSync(root).isDirectory())
    throw Error("--root must be a directory.");
  const platform = options.platform ?? process.platform;
  const shell = options.env ?? process.env;
  // Retain Spinup's .env.local precedence without changing the caller's environment.
  const env = {
    ...readEnv(path.join(root, ".env")),
    ...shell,
    ...readEnv(path.join(root, ".env.local")),
  };
  let input = options.config ?? discover(root);
  let file;
  if (typeof input === "string") {
    file = path.resolve(root, input);
    if (file.endsWith(".json")) {
      const raw = fs.readFileSync(file, "utf8");
      try {
        input = JSON.parse(raw);
      } catch {
        throw Error("Invalid JSON in " + file + ".");
      }
    } else {
      input = (await import(pathToFileURL(file).href)).default;
    }
    if (input == null)
      throw Error("The config must export a default object or factory.");
  }
  if (typeof input === "function")
    input = await input({ root, env: { ...env }, platform });
  const config = input === undefined && !file ? {} : input;
  validate(config);
  return {
    root,
    platform,
    env: { ...env, ...config.environment },
    shell,
    config,
    file,
  };
}

function keys(object, allowed, label = "") {
  if (!object || typeof object !== "object" || Array.isArray(object)) {
    throw Error((label || "Config") + " must be an object.");
  }
  for (const key of Object.keys(object)) {
    if (allowed && !allowed.includes(key))
      throw Error("Unknown setting " + label + key);
  }
}

function stringList(value, name, allowEmpty = false) {
  if (
    !Array.isArray(value) ||
    (!allowEmpty && !value.length) ||
    value.some((v) => typeof v !== "string" || !v.trim())
  ) {
    throw Error(name + " must be an array of non-empty strings.");
  }
  return value;
}

function validate(config) {
  keys(config, [
    "name",
    "wordpress",
    "documentRoot",
    "corePath",
    "multisite",
    "bind",
    "ports",
    "features",
    "packages",
    "crosswind",
    "database",
    "phpVersion",
    "phpImage",
    "proxy",
    "user",
    "compose",
    "commands",
    "hooks",
    "runner",
    "environment",
  ]);
  keys(
    config.ports ?? {},
    ["http", "database", "mail", "smtp", "admin"],
    "ports.",
  );
  if (config.proxy !== undefined && config.proxy !== false) {
    keys(config.proxy, ["provider", "hostname", "port", "trust"], "proxy.");
    const adapter = config.proxy.provider;
    if (adapter !== undefined) {
      keys(adapter, ["name", "up", "down", "check"], "proxy.provider.");
      if (
        typeof adapter.name !== "string" ||
        !adapter.name.trim() ||
        typeof adapter.up !== "function" ||
        typeof adapter.down !== "function" ||
        (adapter.check !== undefined && typeof adapter.check !== "function")
      )
        throw Error(
          "proxy.provider requires a name, up and down functions and an optional check function.",
        );
    }
  }
  keys(config.features ?? {}, ["debug", "mail", "admin"], "features.");
  keys(config.database ?? {}, ["image", "directory"], "database.");
  keys(
    config.compose ?? {},
    ["command", "files", "overrides", "project", "profiles"],
    "compose.",
  );
  keys(config.hooks ?? {}, ["before", "after", "error"], "hooks.");
  for (const [key, value] of Object.entries({
    wordpress: config.wordpress,
    packages: config.packages,
    crosswind: config.crosswind,
    "database.directory": config.database?.directory,
    "database.image": config.database?.image,
  })) {
    if (
      value === undefined ||
      (value === false &&
        ["packages", "crosswind", "database.directory"].includes(key))
    )
      continue;
    if (typeof value !== "string" || !value.trim())
      throw Error(key + " must be a non-empty string.");
  }
  for (const [name, value] of Object.entries(config.compose ?? {})) {
    if (name !== "project")
      stringList(
        value,
        "compose." + name,
        ["overrides", "profiles"].includes(name),
      );
  }
  for (const group of ["commands", "hooks", "environment"]) {
    if (!Object.hasOwn(config, group)) continue;
    const entries = config[group];
    keys(entries, null, group);
    for (const [name, fn] of Object.entries(entries)) {
      if (group === "environment") {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof fn !== "string")
          throw Error(
            "environment requires string values and valid variable names.",
          );
      } else if (typeof fn !== "function")
        throw Error(group + "." + name + " must be a function.");
    }
  }
  if (config.runner !== undefined && typeof config.runner !== "function")
    throw Error("runner must be a function.");
}

function flag(value, name) {
  if ([true, "true", "1", 1].includes(value)) return true;
  if ([false, "false", "0", 0].includes(value)) return false;
  throw Error(name + " must be true or false.");
}

function port(value, name) {
  if (
    !/^\d+$/.test(value) ||
    !Number.isInteger(+value) ||
    +value < 1 ||
    +value > 65535
  ) {
    throw Error("ports." + name + " must be a port from 1 to 65535.");
  }
  return +value;
}

function identifier(value, key) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(value)) {
    throw Error(
      key +
        " must start with a lowercase letter or digit and contain only lowercase letters, numbers, underscores and hyphens.",
    );
  }
  return value;
}

function defaultName(root) {
  const slug = path
    .basename(root)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return (
    (slug || "wp") +
    "-" +
    createHash("sha256").update(root).digest("hex").slice(0, 8)
  );
}

function webPath(value, label) {
  if (
    typeof value !== "string" ||
    !/^(?:\.|[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)$/.test(value)
  ) {
    throw Error(
      label + " must be . or a relative path of simple directory names.",
    );
  }
  return value;
}

function detectRoot(wordpress) {
  const has = (dir, file) => fs.existsSync(path.join(wordpress, dir, file));
  for (const dir of ["public", "web", "."]) {
    if (
      has(dir, "wp-settings.php") ||
      has(dir, "wp/wp-settings.php") ||
      (dir !== "." && (has(dir, "index.php") || has(dir, "wp-config.php")))
    )
      return dir;
  }
  return fs.existsSync(path.join(wordpress, "web")) ? "web" : "public";
}

function resolveProject({ root, file, config, env }) {
  const name = identifier(
    config.name ?? (env.APP_NAME || defaultName(root)),
    "name (APP_NAME)",
  );
  const project = identifier(
    config.compose?.project ?? (env.COMPOSE_PROJECT_NAME || name),
    "compose.project",
  );
  const legacy = !!env.VOLUME_WORDPRESS_PATH;
  // Only the old VOLUME_* variables are relative to the installed package.
  function mount(value, oldPath, fallback) {
    if (value === false) return undefined;
    if (value !== undefined) return path.resolve(root, value);
    if (oldPath) return path.resolve(assets, oldPath);
    if (fallback && fs.existsSync(fallback)) return fallback;
  }
  const wordpress = mount(config.wordpress, env.VOLUME_WORDPRESS_PATH) ?? root;
  const packages = mount(
    config.packages,
    env.VOLUME_LOCAL_PACKAGES_PATH,
    path.join(wordpress, "packages"),
  );
  const crosswind = mount(
    config.crosswind,
    env.VOLUME_CROSSWIND_PATH,
    legacy && path.resolve(assets, "../../crosswind"),
  );
  const documentRoot = webPath(
    config.documentRoot ?? detectRoot(wordpress),
    "documentRoot",
  );
  const flat = fs.existsSync(
    path.join(wordpress, documentRoot, "wp-settings.php"),
  );
  const corePath = webPath(
    config.corePath ?? (flat || documentRoot === "." ? "." : "wp"),
    "corePath",
  );
  const multisite = flag(
    config.multisite ?? (env.MULTISITE || false),
    "multisite",
  );
  const user = config.user;
  if (
    user !== undefined &&
    (typeof user !== "string" ||
      !/^[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)?$/.test(user))
  )
    throw Error("user must be a container username or uid:gid.");
  const phpVersion = config.phpVersion ?? (env.CLOAKWP_PHP_VERSION || "8.4");
  if (typeof phpVersion !== "string" || !/^8\.\d+$/.test(phpVersion))
    throw Error("phpVersion must be a string such as '8.4'.");
  const bind = config.bind ?? (env.CLOAKWP_BIND || "127.0.0.1");
  if (!isIPv4(bind)) throw Error("bind must be an IPv4 address.");
  const features = {
    debug: flag(
      config.features?.debug ?? (env.CLOAKWP_DEBUG || true),
      "features.debug",
    ),
    mail: flag(
      config.features?.mail ?? (env.CLOAKWP_MAIL || true),
      "features.mail",
    ),
    admin: flag(
      config.features?.admin ?? (env.CLOAKWP_ADMIN || legacy),
      "features.admin",
    ),
  };
  const dbPort =
    config.ports?.database ?? (env.MYSQL_HOST_PORT || (legacy ? 3306 : false));
  const ports = {
    http: port(
      config.ports?.http ?? (env.NGINX_HOST_PORT || (legacy ? 80 : 8080)),
      "http",
    ),
    database:
      dbPort === false || dbPort === "false" ? false : port(dbPort, "database"),
    mail: port(config.ports?.mail ?? (env.MAIL_HOST_PORT || 8025), "mail"),
    smtp: port(config.ports?.smtp ?? (env.SMTP_HOST_PORT || 1025), "smtp"),
    admin: port(
      config.ports?.admin ?? (env.PHPMYADMIN_HOST_PORT || 8082),
      "admin",
    ),
  };
  const active = Object.values(published({ ports, features }));
  if (new Set(active).size !== active.length)
    throw Error("Each published service needs a different host port.");
  return {
    root,
    file,
    name,
    project,
    wordpress,
    packages,
    crosswind,
    documentRoot,
    corePath,
    multisite,
    phpVersion,
    user,
    bind,
    ports,
    features,
  };
}

module.exports = { assets, discover, load, resolveProject };
