const { spawn } = require("node:child_process");
const { constants } = require("node:os");

function runProcess({ argv, cwd, env, stdio, onOutput }) {
  const [program, ...args] = argv;
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: onOutput ? ["ignore", "pipe", "ignore"] : stdio,
      shell: false,
    });
    if (onOutput) child.stdout.setEncoding("utf8").on("data", onOutput);
    const forward = new Map();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const handler = () => child.kill(signal);
      forward.set(signal, handler);
      process.on(signal, handler);
    }
    child.once("error", reject);
    child.once("close", (code, signal) => {
      for (const [name, handler] of forward) process.off(name, handler);
      resolve(code ?? (signal ? 128 + constants.signals[signal] : 1));
    });
  });
}

async function findCompose(run) {
  for (const argv of [["docker", "compose"], ["docker-compose"]]) {
    try {
      if ((await run([...argv, "version"], "ignore")) === 0) return argv;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw Error(
    "Docker Compose is unavailable. Install the Docker Compose plugin or set compose.command.",
  );
}

function executor(options, stack) {
  const { config, root, shell } = options;
  const runner = options.runner ?? config.runner ?? runProcess;
  function invoke(argv, stdio = "inherit", env = stack.runtime, onOutput) {
    return runner(
      { argv, cwd: root, env: { ...env }, stdio, onOutput },
      runProcess,
    );
  }
  let resolved;
  async function binary() {
    if (!resolved)
      resolved = config.compose?.command ?? (await findCompose(invoke));
    return resolved;
  }
  async function execute(
    step,
    { stdio, onOutput, withImage = false, extraEnv } = {},
  ) {
    const code = step.exec
      ? await invoke(step.exec, stdio, { ...shell, ...extraEnv })
      : await invoke(
          [
            ...(await binary()),
            ...(withImage ? stack.imagePrefix : stack.prefix),
            ...step.compose,
          ],
          stdio,
          stack.runtime,
          onOutput,
        );
    if (code !== 0) {
      const exitCode =
        Number.isInteger(code) && code > 0 && code < 256 ? code : 1;
      const label = step.exec
        ? step.exec[0]
        : "Compose " + (step.compose[0] ?? "");
      throw Object.assign(
        Error(label + " exited with code " + exitCode + "."),
        { exitCode },
      );
    }
  }
  return { binary, execute };
}

module.exports = { executor, runProcess };
