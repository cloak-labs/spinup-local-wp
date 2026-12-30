import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

function probe(dir, port) {
  return new Promise((resolve) => {
    const ca = path.join(dir, "ca.pem");
    const req = https.request(
      {
        hostname: "127.0.0.1",
        port,
        servername: "localhost",
        method: "HEAD",
        ca: fs.existsSync(ca) ? fs.readFileSync(ca) : undefined,
        timeout: 1200,
        agent: false,
      },
      (res) => {
        res.resume();
        resolve(res.headers["x-portless"] === "1" ? "ready" : "occupied");
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", (err) =>
      resolve(err.code === "ECONNREFUSED" ? "idle" : "occupied"),
    );
    req.end();
  });
}

export async function portless(
  action,
  { settings, hostname, port, url },
  dir,
  start,
) {
  const marker = path.join(settings.stateDirectory, "portless.json");
  const { RouteStore } = await import("portless").catch((error) => {
    throw Error("Install optional dependency portless or set proxy: false.", {
      cause: error,
    });
  });
  const store = new RouteStore(dir);
  const lookup = () =>
    store.loadRoutes().find((route) => route.hostname === hostname);
  const matches = (route) => route?.pid === 0 && route.port === port;
  const identity = JSON.stringify({ dir, hostname, port });
  const existing = lookup();
  if (action === "down") {
    if (fs.readFileSync(marker, "utf8") !== identity) return;
    if (matches(existing) && !existing.tailscaleUrl && !existing.ngrokUrl)
      store.removeRoute(hostname, 0);
    fs.unlinkSync(marker);
    return;
  }
  if (existing && !matches(existing))
    throw Error(
      hostname + " is already routed by Portless. Pick another proxy.hostname.",
    );
  const tlsPort = settings.proxy.port;
  let status = await probe(dir, tlsPort);
  if (status === "occupied")
    throw Error(
      "Cannot verify Portless HTTPS on port " +
        tlsPort +
        ". Check the proxy and its certificate.",
    );
  if (action === "check")
    return url + (status === "idle" ? " (Portless will start on up)" : "");
  if (status === "idle") {
    const cli = fileURLToPath(
      new URL("./cli.js", import.meta.resolve("portless")),
    );
    await start({
      exec: [
        process.execPath,
        cli,
        "proxy",
        "start",
        "--https",
        "-p",
        String(tlsPort),
        ...(settings.proxy.trust ? [] : ["--skip-trust"]),
      ],
    });
    for (let i = 0; i < 20 && status !== "ready"; i++) {
      await delay(150);
      status = await probe(dir, tlsPort);
    }
    if (status !== "ready")
      throw Error(
        "Portless HTTPS is unavailable. Check portless proxy status and portless trust.",
      );
  }
  // Portless treats all static aliases as PID zero. Never force a route or
  // claim a user's existing alias, even when its upstream matches ours.
  const current = lookup();
  if (matches(current)) return;
  if (current) throw Error(hostname + " is already routed by Portless.");
  fs.mkdirSync(settings.stateDirectory, { recursive: true, mode: 0o700 });
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") !== identity)
    throw Error(
      "This project owns another route. Run proxy down with the original settings before changing hosts.",
    );
  store.addRoute(hostname, port, 0, false);
  try {
    fs.writeFileSync(marker, identity, { mode: 0o600 });
  } catch (error) {
    if (matches(lookup())) store.removeRoute(hostname, 0);
    throw error;
  }
}
