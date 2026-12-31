#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const yargs = require("yargs/yargs");
const { createLocal, createSite } = require("..");
const { discover } = require("../lib/config");
const { version } = require("../package.json");

const help = `CloakWP Local ${version}

Usage
  cloakwp-local [options] <command> [arguments...]

Set up
  create DIR        Install WordPress [--hostname=demo | --no-proxy] [--port=8081]
  init              Write a starter config without replacing existing files
  config            Show resolved paths, features and ports without credentials
  doctor            Check mounts, WordPress, Compose and the Docker daemon

Run
  up                Start services in the background and wait for health checks
  rebuild           Rebuild images and recreate services
  status            Show containers and published ports
  logs              Read service logs (try logs -f wordpress)
  reload            Gracefully reload PHP workers
  restart | stop    Restart or stop services
  down              Remove containers and networks, keeping data by default

Tools
  xdebug-mcp        Optional stdio debugger. Show setup with --print-config[=codex]
                    Accepts --archive FILE --timeout MS --listen IP --port N.
  profile /PATH     Rank PHP time and memory [--focus NAME] [--filter TEXT] [--limit N]
  probe /PATH       --break FILE:LINE [--watch VAR | --count-by VAR] [--max-hits N]
                    Optional --listen IP --port N. Both commands accept --timeout MS.
  wp | wp-debug     Run WP-CLI on the ordinary or Xdebug pool
  php | shell       Run PHP or open a shell in the WordPress container
  composer          Run Composer in a disposable PHP container
  proxy up|down     Register or release this site's HTTPS route
  snapshot save NAME       Save a private database snapshot
  snapshot list            Show snapshots for this project
  snapshot verify NAME     Test a restore in a temporary database
  snapshot restore NAME --yes   Verify, back up and replace the database
  dc                Forward raw arguments to Compose

Options before the command
  --root DIR        Use a different project directory
  --config FILE     Load a config relative to the project directory
  --dry-run         Show planned steps without running hooks or processes
  --json            Machine-readable config, doctor, snapshot or diagnostic output
  --help, -h        Show help
  --version, -v     Show the installed version

Run cloakwp-local config to list project commands. Flags after the command
belong to the invoked tool, including --help.`;

function parse(argv) {
  return yargs(argv)
    .exitProcess(false)
    .help(false)
    .version(false)
    .fail((message, error) => {
      throw error ?? Error(message);
    })
    .parserConfiguration({
      "halt-at-non-option": true,
      "parse-positional-numbers": false,
      "parse-numbers": false,
      "camel-case-expansion": false,
      "boolean-negation": false,
    })
    .strictOptions()
    .option("root", { type: "string", requiresArg: true })
    .option("config", { type: "string", requiresArg: true })
    .option("json", { type: "boolean" })
    .option("dry-run", { type: "boolean" })
    .option("version", { alias: "v", type: "boolean" })
    .option("help", { alias: "h", type: "boolean" })
    .parseSync();
}

function init(root, dry) {
  const existing = discover(root);
  if (existing) throw Error("Keeping existing " + existing + ".");
  const file = path.resolve(root, "cloakwp.local.mjs");
  if (dry) return console.log("Would create " + file);
  fs.writeFileSync(
    file,
    `/** @satisfies {import("@cloakwp/local").LocalConfig} */
export default {
  // Paths are relative to this project. Uncomment only what you want to change.
  // wordpress: ".",
  // documentRoot: "web",
  // ports: { http: 8081 },
  // proxy: { hostname: "my-site" },
  // phpImage: "auto",
  // features: { debug: true, mail: true, admin: true },
  // compose: { overrides: ["compose.local.yml"] },
  commands: {
    health: ({ defaults }) => defaults.wp(["core", "is-installed"]),
  },
};
`,
    { flag: "wx" },
  );
  console.log(
    "Created " + file + ". Run cloakwp-local doctor to check the project.",
  );
}

function printConfig({ settings: s, commands }) {
  console.log("Project   " + s.name + " (Compose project " + s.project + ")");
  console.log("Config    " + (s.file ?? "defaults"));
  console.log("Root      " + s.root);
  console.log(
    "Site      " + s.url + (s.proxy ? " (" + s.proxy.provider + ")" : ""),
  );
  if (s.bundled) {
    console.log("Web root  " + path.join(s.wordpress, s.documentRoot));
    console.log(
      "Core      " + path.join(s.wordpress, s.documentRoot, s.corePath),
    );
    console.log(
      "PHP       " +
        s.phpVersion +
        (s.features.debug ? " with Xdebug on demand" : ""),
    );
    console.log(
      "Database  " +
        s.database.image +
        " (" +
        (s.database.directory ?? "project volume") +
        ")",
    );
    console.log("PHP image " + (s.phpImage.reference ?? "local build"));
    console.log("HTTP      http://" + s.bind + ":" + s.ports.http);
    if (s.ports.database)
      console.log("Database  " + s.bind + ":" + s.ports.database);
    if (s.features.mail)
      console.log(
        "Mail      http://" +
          s.bind +
          ":" +
          s.ports.mail +
          " (SMTP " +
          s.ports.smtp +
          ")",
      );
    if (s.features.admin)
      console.log("DB admin  http://" + s.bind + ":" + s.ports.admin);
  }
  console.log("Files     " + s.files.join("\n          "));
  console.log("Commands  " + commands.join(", "));
}

async function main() {
  const flags = parse(process.argv.slice(2));
  const [command, ...args] = flags._;
  if (flags.version) return console.log(version);
  if (flags.help || !command || command === "help") return console.log(help);
  if (["config", "init", "doctor"].includes(command) && args.length)
    throw Error("Place CloakWP Local options before " + command + ".");
  const dry = flags["dry-run"];
  if (command === "create") {
    const options = {};
    const usage =
      "Usage: cloakwp-local create DIR [--port=8081] [--hostname=demo | --no-proxy]";
    if (flags.config || !args[0] || args[0].startsWith("-")) throw Error(usage);
    for (const flag of args.slice(1)) {
      if (/^--port=\d+$/.test(flag) && options.port === undefined)
        options.port = Number(flag.slice(7));
      else if (
        flag === "--no-proxy" &&
        options.proxy === undefined &&
        !options.hostname
      )
        options.proxy = false;
      else if (
        flag.startsWith("--hostname=") &&
        options.proxy !== false &&
        options.hostname === undefined
      )
        options.hostname = flag.slice(11);
      else throw Error(usage);
    }
    const target = path.resolve(flags.root ?? ".", args[0]);
    if (dry)
      return console.log(
        "Would create a WordPress project in " +
          target +
          ", start Docker services, download core and install WordPress.",
      );
    const { url } = await createSite(target, options);
    return console.log(
      "Sign in as admin at " +
        url +
        "/wp-admin/ with the generated password above.",
    );
  }
  if (command === "init") {
    if (flags.config)
      throw Error("init writes cloakwp.local.mjs. Omit --config.");
    return init(flags.root ?? process.cwd(), dry);
  }
  const local = await createLocal({ root: flags.root, config: flags.config });
  const json = (data) => console.log(JSON.stringify(data, null, 2));
  if (command === "xdebug-mcp") {
    const print = args.find(
      (arg) => arg === "--print-config" || arg === "--print-config=codex",
    );
    const params = args.filter((arg) => arg !== print);
    const options = require("../lib/xdebug").options(
      local.settings,
      command,
      params,
    );
    if (print) {
      const argv = [__filename, "--root", local.settings.root];
      if (flags.config) argv.push("--config", local.settings.file);
      argv.push(command, ...params);
      if (print === "--print-config=codex") {
        return console.log(
          [
            "[mcp_servers.cloakwp-xdebug]",
            "command = " + JSON.stringify(process.execPath),
            "args = " + JSON.stringify(argv),
            "tool_timeout_sec = 180",
          ].join("\n"),
        );
      }
      return json({
        mcpServers: {
          "cloakwp-xdebug": { command: process.execPath, args: argv },
        },
      });
    }
    if (dry) return json({ command, options });
    return require("../lib/xdebug/mcp").serve(local.settings, options);
  }
  if (command === "config")
    return flags.json ? json(local) : printConfig(local);
  if (command === "doctor") {
    if (dry)
      throw Error(
        "doctor needs to run Compose checks. Use config to inspect settings offline.",
      );
    const checks = await local.doctor();
    if (flags.json) json(checks);
    else
      for (const item of checks)
        console.log(
          "[" + item.status + "] " + item.name + " " + (item.message ?? ""),
        );
    if (checks.some((check) => check.status === "error")) process.exitCode = 1;
    return;
  }
  if (dry)
    return json({
      settings: local.settings,
      steps: await local.plan(command, args),
    });
  const result = await local.run(command, args);
  if (result !== undefined) {
    if (flags.json || result.kind) return json(result);
    if (Array.isArray(result)) {
      if (!result.length) console.log("No snapshots saved for this project.");
      for (const entry of result)
        console.log(
          entry.name +
            "  " +
            entry.created +
            "  " +
            entry.tables.length +
            " tables  " +
            entry.bytes +
            " bytes",
        );
    } else if (result.restored)
      console.log(
        "Verified and restored " +
          result.restored +
          "." +
          (result.backup
            ? " Previous database saved as " + result.backup + "."
            : ""),
      );
    else if (result.verified)
      console.log("Verified " + result.name + " in a temporary database.");
    else
      console.log(
        "Saved " +
          result.name +
          " (" +
          result.tables.length +
          " tables) in " +
          path.join(local.settings.stateDirectory, "snapshots", result.name),
      );
  }
  if (
    ["up", "rebuild", "restart"].includes(command) &&
    local.settings.bundled &&
    !args.length
  )
    console.log("Site      " + local.settings.url);
}

main().catch((error) => {
  console.error("CloakWP Local: " + error.message);
  process.exitCode = error.exitCode ?? 1;
});
