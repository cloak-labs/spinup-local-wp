const { parseArgs } = require("node:util");
const { isIPv4 } = require("node:net");
const http = require("node:http");
const { probe, variable } = require("./probe");
const { capture } = require("./profile");
const { breakpoint } = require("./paths");

function listenAddress(values) {
  const listen = values.listen ?? "127.0.0.1";
  if (
    !isIPv4(listen) ||
    !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(listen)
  )
    throw Error("Use loopback or a private Docker bridge IP for --listen.");
  return listen;
}

function sitePath(path) {
  if (!/^\/(?!\/)/.test(path) || /[\\#\s\x00-\x1f]/.test(path))
    throw Error("Use a single site path starting with /.");
  const url = new URL(path, "http://localhost");
  for (const key of url.searchParams.keys()) {
    if (
      /^xdebug/i.test(key.trim()) ||
      /password|passwd|secret|token|nonce|api[_-]?key/i.test(key)
    )
      throw Error("Remove credentials and Xdebug triggers from the URL.");
  }
  if (url.pathname.startsWith("//")) throw Error("Use a local site path.");
  return url.pathname + url.search;
}

function options(settings, kind, args) {
  if (!settings.bundled || !settings.features.debug)
    throw Error(
      "Diagnostics require the bundled stack with features.debug enabled.",
    );
  if (!["127.0.0.1", "0.0.0.0"].includes(settings.bind))
    throw Error("Diagnostics require a loopback HTTP port.");
  const flags =
    kind === "xdebug-mcp"
      ? ["archive", "listen", "port"]
      : kind === "profile"
        ? ["limit", "filter", "focus"]
        : ["break", "watch", "count-by", "max-hits", "listen", "port"];
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      [...flags, "timeout"].map((k) => [k, { type: "string" }]),
    ),
  });
  function number(name, def, max) {
    const n = Number(values[name] ?? def);
    if (!Number.isInteger(n) || n < 1 || n > max)
      throw Error("--" + name + " must be between 1 and " + max + ".");
    return n;
  }
  if (kind === "xdebug-mcp") {
    if (positionals.length)
      throw Error("Set the request path with the debug_request tool.");
    return {
      timeout: number("timeout", 90000, 120000),
      port: number("port", 9003, 65535),
      listen: listenAddress(values),
      archive: values.archive
        ? require("node:path").resolve(settings.root, values.archive)
        : undefined,
    };
  }
  if (positionals.length !== 1)
    throw Error("Use a single site path starting with /.");
  const base = {
    path: sitePath(positionals[0]),
    timeout: number("timeout", 30000, 120000),
  };
  if (kind === "profile")
    return {
      ...base,
      limit: number("limit", 8, 50),
      filter: values.filter,
      focus: values.focus,
    };
  if (kind !== "probe") throw Error("Use profile or probe.");
  const listen = listenAddress(values);
  if (values.watch !== undefined && values["count-by"] !== undefined)
    throw Error("Choose --watch or --count-by.");
  return {
    ...base,
    listen,
    port: number("port", 9003, 65535),
    target: breakpoint(settings, values.break),
    watch: values.watch !== undefined ? variable(values.watch) : undefined,
    countBy:
      values["count-by"] !== undefined
        ? variable(values["count-by"])
        : undefined,
    maxHits: number("max-hits", values["count-by"] ? 32 : 1, 256),
  };
}

function get(
  settings,
  path,
  trigger,
  headers,
  signal,
  { onHeader, collectBody = true } = {},
) {
  const url = new URL(settings.url);
  const allowed = [
    "cookie",
    "authorization",
    "x-wp-nonce",
    "user-agent",
    "cache-control",
    "pragma",
  ];
  const extra = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!allowed.includes(key.toLowerCase()))
      throw Error("Unsupported diagnostic header.");
    extra[key.toLowerCase()] = value;
  }
  if (/(?:^|;)\s*xdebug/i.test(extra.cookie ?? ""))
    throw Error("Remove Xdebug cookies from the session.");
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port: settings.ports.http,
        path,
        signal,
        headers: {
          ...extra,
          host: url.host,
          "x-forwarded-proto": url.protocol.slice(0, -1),
          "accept-encoding": "identity",
          cookie: [extra.cookie, trigger].filter(Boolean).join("; "),
        },
      },
      (res) => {
        onHeader?.(res.headers["x-xdebug-profile-filename"]);
        const chunks = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 32 * 1024 * 1024)
            res.destroy(Error("Diagnostic response exceeds 32 MiB."));
          else if (collectBody) chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            bytes,
            totalMs: Math.round((performance.now() - start) * 100) / 100,
            ...(collectBody && { body: Buffer.concat(chunks) }),
          }),
        );
      },
    );
    req.on("error", reject);
  });
}

function diagnostics(settings, engine) {
  return async function diagnose(
    kind,
    args,
    { headers = {}, validate, signal } = {},
  ) {
    const opts = options(settings, kind, args);
    const controller = new AbortController();
    const cancel = () => controller.abort(Error("Diagnostic interrupted."));
    const timer = setTimeout(
      () => controller.abort(Error("Diagnostic timed out.")),
      opts.timeout,
    );
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"];
    for (const key of signals) process.once(key, cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    let filename, response;
    const request = async (trigger) => {
      const { body, ...http } = await get(
        settings,
        opts.path,
        trigger,
        headers,
        controller.signal,
        {
          onHeader(name) {
            filename = name;
          },
        },
      );
      response = { ...http, body, headers: {} };
      return http;
    };
    try {
      signal?.throwIfAborted();
      let result;
      if (kind === "profile") {
        let http;
        try {
          http = await request("XDEBUG_PROFILE=1; XDEBUG_IGNORE=1");
        } finally {
          if (filename)
            result = await capture(engine, settings, filename, {
              ...opts,
              signal: controller.signal,
            });
        }
        if (result) result.http = http;
      } else result = await probe(settings, opts, request, controller.signal);
      controller.signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300)
        throw Error(
          "Diagnostic GET returned HTTP " +
            response.status +
            ". Redirects are not followed.",
        );
      if (!result)
        throw Error(
          "No Xdebug profile. Check the PHP route and wordpress-debug service.",
        );
      if (validate) await validate(response);
      controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      throw controller.signal.reason ?? error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      for (const key of signals) process.off(key, cancel);
    }
  };
}
module.exports = { options, diagnostics, get, sitePath };
