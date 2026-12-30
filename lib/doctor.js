const { checkPorts } = require("./ports");
const fs = require("node:fs");
const path = require("node:path");

function checkPath(file, directory) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!(directory ? stat?.isDirectory() : stat?.isFile())) {
    throw Error("Missing " + (directory ? "directory" : "file") + " " + file);
  }
}

function checkMounts(info) {
  if (info.bundled) {
    for (const dir of [info.wordpress, info.packages, info.crosswind]) {
      if (dir) checkPath(dir, true);
    }
  }
  for (const file of info.files) checkPath(file, false);
}

async function diagnose(info, executor, platform, proxy) {
  const checks = [];
  async function check(name, fn) {
    try {
      const message = await fn();
      checks.push({ name, status: "ok", message });
      return true;
    } catch (error) {
      checks.push({ name, status: "error", message: error.message });
      return false;
    }
  }
  const warn = (name, message) =>
    checks.push({ name, status: "warning", message });
  await check("Project paths", () => {
    checkMounts(info);
    return info.root;
  });
  if (info.bundled) {
    const web = path.join(info.wordpress, info.documentRoot);
    await check("Web root", () => {
      checkPath(web, true);
      return web;
    });
    if (platform === "linux") {
      for (const dir of new Set([info.wordpress, web])) {
        const permissions = fs.statSync(dir, { throwIfNoEntry: false })?.mode;
        if (permissions !== undefined && !(permissions & 0o011)) {
          warn(
            "Bind permissions",
            "Only the owner can traverse " +
              dir +
              ". Check access for the nginx and PHP users if requests return 403 or 404.",
          );
        }
      }
    }
    if (!fs.existsSync(path.join(web, info.corePath, "wp-settings.php"))) {
      warn(
        "WordPress",
        "Core is missing. Install dependencies or check documentRoot and corePath.",
      );
    }
    if (info.bind !== "127.0.0.1")
      warn(
        "Network",
        "Host ports will bind to " +
          info.bind +
          ". Review access to development services.",
      );
    if (info.database.image === "mariadb:10.7")
      warn(
        "MariaDB",
        "Keeping the existing 10.7 data format. Plan a logical export and import before upgrading.",
      );
  }
  if (proxy)
    await check("HTTPS (" + info.proxy.provider + ")", () => proxy("check"));
  const available = await check("Compose", async () =>
    (await executor.binary()).join(" "),
  );
  if (available) {
    let output = "";
    for (const [name, args, hint] of [
      [
        "Compose model",
        ["config", "--quiet"],
        "Check your Compose files and variables with dc config --quiet.",
      ],
      [
        "Docker daemon",
        ["ps", "--format", "json"],
        "Start Docker and check your Docker context.",
      ],
    ]) {
      const ok = await check(name, async () => {
        try {
          await executor.execute(
            { compose: args },
            {
              stdio: "ignore",
              onOutput:
                args[0] === "ps"
                  ? (chunk) => {
                      output += chunk;
                    }
                  : undefined,
            },
          );
        } catch (error) {
          throw Error(error.message + " " + hint);
        }
      });
      if (!ok) return checks;
    }
    if (info.bundled)
      await check("Host ports", () => checkPorts(info, output.trim()));
  }
  return checks;
}

module.exports = { checkMounts, diagnose };
