const { createServer, createConnection } = require("node:net");

function published({ ports, features }) {
  return Object.fromEntries(
    Object.entries({
      http: ports.http,
      database: ports.database,
      mail: features.mail && ports.mail,
      smtp: features.mail && ports.smtp,
      admin: features.admin && ports.admin,
    }).filter(([, value]) => value),
  );
}

// On macOS, a loopback bind may succeed even when Docker Desktop already
// publishes this port on the wildcard address. Check for a listener first.
async function free(port, host) {
  if (host === "127.0.0.1") {
    const occupied = await new Promise((resolve) => {
      const socket = createConnection({ host, port });
      const finish = (value) => {
        socket.destroy();
        resolve(value);
      };
      socket.once("connect", () => finish(true));
      socket.once("error", (error) => finish(error.code !== "ECONNREFUSED"));
      socket.setTimeout(500, () => finish(true));
    });
    if (occupied) return false;
  }
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES")
        resolve(false);
      else reject(error);
    });
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

// Save ports once in a new project so WordPress keeps the same home URL.
async function availablePort(start, used, fixed = false) {
  for (let port = start; port <= Math.min(65535, start + 99); port++) {
    if (used.has(port)) continue;
    if (await free(port, "127.0.0.1")) {
      used.add(port);
      return port;
    }
    if (fixed) break;
  }
  throw Error("No available port starting at " + start + ".");
}

async function checkPorts(info, output) {
  // Compose has emitted both JSON arrays and a stream of JSON objects.
  const rows = output.trim().startsWith("[")
    ? JSON.parse(output)
    : output
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
  const owned = new Set(
    rows
      .flatMap((row) => row.Publishers ?? [])
      .map((entry) => Number(entry.PublishedPort)),
  );
  const conflicts = [];
  for (const [key, port] of Object.entries(published(info))) {
    if (!owned.has(port) && !(await free(port, info.bind)))
      conflicts.push("ports." + key + " (" + port + ")");
  }
  if (conflicts.length)
    throw Error(
      "Unavailable host ports: " +
        conflicts.join(", ") +
        ". Check other stacks or change your config.",
    );
}

module.exports = { published, availablePort, checkPorts };
