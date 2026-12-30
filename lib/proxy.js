const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");

function stateDirectory({ root, project }, env) {
  const id = createHash("sha256")
    .update(root)
    .update("\0")
    .update(project)
    .digest("hex")
    .slice(0, 24);
  return path.resolve(
    root,
    env.CLOAKWP_STATE_DIR || path.join(os.homedir(), ".cloakwp-local"),
    id,
  );
}

function defaultHostname(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .slice(0, 63)
      .replace(/^-+|-+$/g, "") || "wp"
  );
}

function resolveProxy(
  { config, env, root, shell = env },
  { name, bind, ports },
) {
  const proxy =
    config.proxy ??
    (config.compose?.files || env.CLOAKWP_PROXY === "off" ? false : {});
  if (proxy === false)
    return {
      proxy: false,
      url:
        "http://" +
        (bind === "0.0.0.0" ? "127.0.0.1" : bind) +
        ":" +
        ports.http,
    };
  const provider = proxy.provider;
  const dir = path.resolve(
    root,
    shell.PORTLESS_STATE_DIR || path.join(os.homedir(), ".portless"),
  );
  if (
    proxy.trust !== undefined &&
    (typeof proxy.trust !== "boolean" || provider)
  )
    throw Error("proxy.trust must be a boolean for Portless.");
  const defaultDomain = env.LOCAL_DOMAIN?.endsWith(".localhost")
    ? env.LOCAL_DOMAIN
    : defaultHostname(name);
  let hostname = proxy.hostname ?? env.CLOAKWP_HOSTNAME ?? defaultDomain;
  if (
    typeof hostname !== "string" ||
    !hostname ||
    hostname.length > 253 ||
    hostname
      .split(".")
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw Error(
      "proxy.hostname must be a lowercase DNS name without a protocol or port.",
    );
  if (!provider) {
    if (!["127.0.0.1", "0.0.0.0"].includes(bind))
      throw Error(
        "Portless needs a loopback upstream. Set bind to 127.0.0.1 or use a custom provider.",
      );
    if (!hostname.includes(".")) hostname += ".localhost";
    if (!hostname.endsWith(".localhost"))
      throw Error(
        "Use a .localhost name with Portless or set proxy.provider for a custom domain.",
      );
  }
  let port = proxy.port;
  if (port === undefined && !provider) {
    const file = path.join(dir, "proxy.port");
    port = Number(
      env.PORTLESS_PORT ||
        (fs.existsSync(file) && fs.readFileSync(file, "utf8").trim()) ||
        443,
    );
  }
  port ??= 443;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port === ports.http
  )
    throw Error("Choose a valid proxy.port different from the HTTP port.");
  return {
    proxy: {
      provider: provider?.name ?? "portless",
      hostname,
      port,
      ...(!provider && { trust: proxy.trust ?? true }),
    },
    url: "https://" + hostname + (port === 443 ? "" : ":" + port),
    portlessDirectory: dir,
  };
}

function proxyController(source, model, engine) {
  const { info: settings } = model;
  if (!settings.proxy) return;
  const adapter = source.config.proxy?.provider;
  const context = {
    settings,
    hostname: settings.proxy.hostname,
    port: settings.ports.http,
    url: settings.url,
    execute: (step) => engine.execute(step),
  };
  return async (action) => {
    if (adapter) return adapter[action]?.(context);
    if (
      action === "down" &&
      !fs.existsSync(path.join(settings.stateDirectory, "portless.json"))
    )
      return;
    if (Number(process.versions.node.split(".")[0]) < 24)
      throw Error(
        "Portless needs Node 24 or newer. Use proxy: false or supply proxy.provider on older versions.",
      );
    const { portless } = await import("./portless.mjs");
    const start = (step) =>
      engine.execute(step, {
        extraEnv: {
          PORTLESS_STATE_DIR: model.portlessDirectory,
          PORTLESS_LAN: "0",
          PORTLESS_HTTPS: "1",
          PORTLESS_TLD: "localhost",
        },
      });
    return portless(action, context, model.portlessDirectory, start);
  };
}

module.exports = {
  stateDirectory,
  defaultHostname,
  resolveProxy,
  proxyController,
};
