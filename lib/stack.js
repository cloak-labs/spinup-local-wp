const fs = require("node:fs");
const path = require("node:path");
const { resolveProxy, stateDirectory } = require("./proxy");
const { phpImage } = require("./images");
const { assets, resolveProject } = require("./config");

function database(options, wordpress) {
  const { config, env } = options;
  const existing = path.join(wordpress, "data/db");
  const requested = config.database?.directory;
  const directory =
    requested === false
      ? undefined
      : requested !== undefined
        ? path.resolve(options.root, requested)
        : fs.existsSync(existing)
          ? existing
          : undefined;
  let image = config.database?.image ?? env.CLOAKWP_DB_IMAGE;
  // Older releases concatenated "data/db" onto the volume value.
  if (
    requested === undefined &&
    config.wordpress === undefined &&
    env.VOLUME_WORDPRESS_PATH
  ) {
    const previous = path.resolve(
      assets,
      env.VOLUME_WORDPRESS_PATH + "data/db",
    );
    if (
      previous !== existing &&
      fs.existsSync(path.join(previous, "ibdata1"))
    ) {
      throw Error(
        "Found an older database at " +
          previous +
          ". Set database.directory explicitly before continuing.",
      );
    }
  }
  if (!image && directory && fs.existsSync(path.join(directory, "ibdata1"))) {
    const marker = path.join(directory, "mysql_upgrade_info");
    const version =
      fs.existsSync(marker) &&
      fs.readFileSync(marker, "utf8").match(/^(10\.(?:7|11))\./);
    if (!version)
      throw Error(
        "Cannot identify the existing database. Set database.image to its current MariaDB image.",
      );
    image = "mariadb:" + version[1];
  }
  return { directory, image: image || "mariadb:10.11" };
}

function stack(options) {
  const { root, config, platform, env, shell } = options;
  const settings = resolveProject(options);
  const {
    wordpress,
    name,
    project,
    packages,
    crosswind,
    documentRoot,
    corePath,
    multisite,
    phpVersion,
    bind,
    ports,
    features,
  } = settings;
  const compose = config.compose ?? {};
  const bundled = !compose.files;
  const { proxy, url, portlessDirectory } = resolveProxy(options, settings);
  const image = phpImage(config, env, phpVersion);
  const imageFile = path.join(assets, "compose/image.yml");
  const db = bundled ? database(options, wordpress) : {};
  const base = compose.files ?? [
    path.join(assets, "docker-compose.yml"),
    ...(platform === "linux"
      ? [path.join(assets, "docker-compose.linux.yml")]
      : []),
    ...[
      packages && "packages",
      crosswind && "crosswind",
      ports.database && "database-port",
    ]
      .filter(Boolean)
      .map((file) => path.join(assets, "compose", file + ".yml")),
  ];
  const overrides = (compose.overrides ?? []).map((file) =>
    path.resolve(root, file),
  );
  const files = [
    ...base.map((file) => path.resolve(root, file)),
    ...(image?.mode === "custom" ? [imageFile] : []),
    ...overrides,
  ];
  const prefix = (paths) => [
    "--project-directory",
    root,
    ...paths.flatMap((file) => ["-f", file]),
  ];
  const profiles = [
    ...(bundled ? Object.keys(features).filter((key) => features[key]) : []),
    ...(compose.profiles ??
      env.COMPOSE_PROFILES?.split(",").filter(Boolean) ??
      []),
  ];
  // Only public settings go to config, hooks and dry runs. Compose receives credentials separately.
  const info = {
    ...settings,
    url,
    proxy,
    phpImage: image,
    stateDirectory: stateDirectory(settings, env),
    bundled,
    database: db,
    files,
    profiles: [...new Set(profiles)],
  };
  const runtime = {
    ...shell,
    ...config.environment,
    ...(bundled && {
      CLOAKWP_ASSETS: assets,
      CLOAKWP_PHP_IMAGE: image?.reference,
      CLOAKWP_BIND: bind,
      CLOAKWP_PHP_VERSION: phpVersion,
      CLOAKWP_DB_IMAGE: db.image,
      CLOAKWP_DB_SOURCE: db.directory ?? "database",
      CLOAKWP_DOCUMENT_ROOT: documentRoot === "." ? "" : "/" + documentRoot,
      CLOAKWP_CORE_PATH: corePath === "." ? "" : "/" + corePath,
      CLOAKWP_DEBUG_UPSTREAM: features.debug
        ? "wordpress-debug:9000"
        : "wordpress:9000",
      LOCAL_DOMAIN: env.LOCAL_DOMAIN || "localhost",
      MULTISITE: multisite ? "1" : "0",
      DB_ROOT_PASSWORD: env.DB_ROOT_PASSWORD || "db_root_password",
      DB_NAME: env.DB_NAME || "wordpress",
      DB_USER: env.DB_USER || "wordpress",
      DB_PASSWORD: env.DB_PASSWORD || "wordpress",
      DB_TABLE_PREFIX: env.DB_TABLE_PREFIX || "wp_",
      DB_HOST: env.DB_HOST || "mysql",
      NGINX_HOST_PORT: String(ports.http),
      MYSQL_HOST_PORT: String(ports.database),
      MAIL_HOST_PORT: String(ports.mail),
      SMTP_HOST_PORT: String(ports.smtp),
      PHPMYADMIN_HOST_PORT: String(ports.admin),
      VOLUME_WORDPRESS_PATH: wordpress,
      VOLUME_LOCAL_PACKAGES_PATH: packages,
      VOLUME_CROSSWIND_PATH: crosswind,
      ...Object.fromEntries(
        Object.entries(env).filter(([k]) => /^DOCKER_LOGGING_DRIVER_/.test(k)),
      ),
    }),
    APP_NAME: name,
    COMPOSE_PROJECT_NAME: project,
    COMPOSE_PROFILES: info.profiles.join(","),
  };
  return {
    info,
    runtime,
    portlessDirectory,
    prefix: prefix(files),
    imagePrefix:
      image?.mode === "auto"
        ? prefix([...base, imageFile, ...overrides])
        : undefined,
  };
}

module.exports = { stack };
