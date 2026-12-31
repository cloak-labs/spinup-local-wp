const path = require("node:path");
const { options: diagnosticOptions } = require("./xdebug");
const { snapshotPlan } = require("./snapshots");

function compose(...args) {
  return { compose: args };
}
function exec(...args) {
  return { exec: args };
}

function commands(settings, custom, interactive) {
  const php = "wordpress";
  const debug = "wordpress-debug";
  const terminal = interactive ? [] : ["-T"];
  if (settings.user) terminal.push("--user", settings.user, "-e", "HOME=/tmp");
  const forward =
    (...prefix) =>
    (args = []) => [compose(...prefix, ...args)];
  const inPhp = (...prefix) => forward("exec", ...terminal, php, ...prefix);
  const core = path.posix.join(
    "/var/www/html",
    settings.documentRoot,
    settings.corePath,
  );
  const wp = ["wp", "--allow-root", "--path=" + core];
  const image =
    settings.phpImage?.mode === "auto"
      ? [{ image: settings.phpImage.reference }]
      : [];
  function proxy(action, args) {
    // Targeted operations on one service leave the site's route alone.
    const whole =
      !args.length ||
      args.every(
        (arg, i) =>
          arg.startsWith("-") ||
          ["--timeout", "-t", "--wait-timeout", "--rmi", "--pull"].includes(
            args[i - 1],
          ),
      );
    return settings.proxy && whole ? [{ proxy: action }] : [];
  }
  const defaults = {
    profile: (args = []) => [{ profile: args }],
    probe: (args = []) => [{ probe: args }],
    snapshot: (args = []) => snapshotPlan(settings, args),
    proxy: (args = []) => {
      if (!settings.proxy) throw Error("The proxy is disabled.");
      if (args.length !== 1 || !["up", "down"].includes(args[0]))
        throw Error("Use proxy up or proxy down.");
      return [{ proxy: args[0] }];
    },
    up: (args = []) => {
      const offline =
        args.includes("--pull=never") ||
        args.some(
          (value, index) => value === "never" && args[index - 1] === "--pull",
        );
      const prepare = offline
        ? image.map((step) => ({ ...step, pull: false }))
        : image;
      return [
        ...(args.includes("--build") ? [] : prepare),
        compose("up", "-d", "--wait", ...args),
        ...proxy("up", args),
      ];
    },
    rebuild: (args = []) => {
      if (settings.phpImage?.mode === "custom")
        throw Error(
          "A custom PHP image has no local build. Use up --force-recreate or set phpImage to build.",
        );
      return [
        // Composer has a separate tools profile, so up --build would skip it.
        ...(settings.bundled && !args.length
          ? [compose("build", "composer")]
          : []),
        compose("up", "-d", "--wait", "--build", "--force-recreate", ...args),
        ...proxy("up", args),
      ];
    },
    stop: (args = []) => [compose("stop", ...args), ...proxy("down", args)],
    restart: (args = []) => [compose("restart", ...args), ...proxy("up", args)],
    // Include optional services even if a developer disabled them after starting.
    down: (args = []) => [
      compose(...(settings.bundled ? ["--profile", "*"] : []), "down", ...args),
      ...proxy("down", args),
    ],
    status: forward("ps"),
    logs: forward("logs"),
    reload: forward(
      "kill",
      "-s",
      "USR2",
      php,
      ...(settings.features.debug ? [debug] : []),
    ),
    wp: inPhp(...wp),
    "wp-debug": (args = []) => {
      if (!settings.features.debug)
        throw Error("Enable features.debug before running wp-debug.");
      return [
        compose(
          "exec",
          ...terminal,
          "-e",
          "XDEBUG_MODE=debug",
          "-e",
          "XDEBUG_SESSION=1",
          debug,
          ...wp,
          ...args,
        ),
      ];
    },
    shell: inPhp("sh"),
    php: inPhp("php"),
    composer: (args = []) => [
      ...image,
      compose("run", "--rm", ...terminal, "composer", ...args),
    ],
    dc: forward(),
  };
  const context = { settings, defaults, compose, exec };
  const handlers = new Map(Object.entries(defaults));
  for (const [name, handler] of Object.entries(custom ?? {})) {
    if (
      ["config", "doctor", "init", "create", "help", "xdebug-mcp"].includes(
        name,
      )
    )
      throw Error(name + " is reserved by the CLI.");
    handlers.set(name, (args) => handler(context, args));
  }

  async function plan(name, args = []) {
    if (!handlers.has(name))
      throw Error("Unknown command '" + name + "'. Run cloakwp-local --help.");
    const steps = await handlers.get(name)(args);
    if (!Array.isArray(steps))
      throw Error(name + " must return an array of steps.");
    for (const step of steps) {
      if (
        step?.image &&
        step.image === image[0]?.image &&
        (step.pull === undefined || step.pull === false) &&
        Object.keys(step).every((k) => k === "image" || k === "pull")
      )
        continue;
      if (step && Object.keys(step).length === 1) {
        if (settings.proxy && ["up", "down"].includes(step.proxy)) continue;
        if (Array.isArray(step.profile) || Array.isArray(step.probe)) {
          const key = step.profile ? "profile" : "probe";
          diagnosticOptions(settings, key, step[key]);
          continue;
        }
        if (Array.isArray(step.snapshot)) {
          snapshotPlan(settings, step.snapshot);
          continue;
        }
      }
      const argv = step?.compose ?? step?.exec;
      if (
        !step ||
        Object.keys(step).length !== 1 ||
        !!step?.compose === !!step?.exec ||
        !Array.isArray(argv) ||
        (step.exec && !argv[0]) ||
        argv.some((arg) => typeof arg !== "string")
      ) {
        throw Error(
          "Invalid step in " +
            name +
            ". Use compose(...args) or exec(program, ...args).",
        );
      }
    }
    return steps;
  }
  return { plan, names: [...handlers.keys()] };
}

module.exports = { commands };
