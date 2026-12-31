const { load } = require("./config");
const { stack } = require("./stack");
const { commands } = require("./commands");
const { executor, runProcess } = require("./process");
const { proxyController } = require("./proxy");
const { prepareImage } = require("./images");
const { diagnostics } = require("./xdebug");
const { snapshots } = require("./snapshots");
const { checkMounts, diagnose } = require("./doctor");

async function createLocal(options = {}) {
  const source = await load(options);
  const model = stack(source);
  const { config } = source;
  const settings = model.info;
  const interactive =
    options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const { names, plan } = commands(settings, config.commands, interactive);
  const engine = executor({ ...source, runner: options.runner }, model);

  const proxy = proxyController(source, model, engine);
  const diagnoseRequest = diagnostics(settings, engine);
  const snapshot = snapshots(model, engine);

  async function run(command, args = []) {
    const event = { settings, command, args };
    try {
      const steps = await plan(command, args);
      await config.hooks?.before?.(event);
      if (
        steps.some(
          (step) =>
            step.compose &&
            ["up", "run", "create", "start"].includes(step.compose[0]),
        )
      ) {
        checkMounts(settings);
      }
      if (steps.some((step) => step.proxy === "up") && !config.proxy?.provider)
        await proxy("check");
      let withImage = false;
      let result;
      for (const step of steps) {
        if (step.proxy) await proxy(step.proxy);
        else if (step.image) {
          withImage = await prepareImage(engine, step);
          if (!withImage)
            process.stderr.write(
              "PHP image unavailable. Building locally from the bundled Dockerfile.\n",
            );
        } else if (step.profile)
          result = await diagnoseRequest("profile", step.profile);
        else if (step.probe)
          result = await diagnoseRequest("probe", step.probe);
        else if (step.snapshot) result = await snapshot(...step.snapshot);
        else await engine.execute(step, { withImage });
      }
      await config.hooks?.after?.(event);
      return result;
    } catch (error) {
      try {
        await config.hooks?.error?.({ ...event, error });
      } catch (hookError) {
        throw Object.assign(
          new AggregateError(
            [error, hookError],
            error.message + " Error hook failed: " + hookError.message,
          ),
          { exitCode: error.exitCode },
        );
      }
      throw error;
    }
  }
  return {
    settings,
    commands: names,
    diagnose: diagnoseRequest,
    plan,
    run,
    doctor: () => diagnose(settings, engine, source.platform, proxy),
  };
}

exports.createLocal = createLocal;
exports.defineConfig = (config) => config;
exports.runProcess = runProcess;
exports.createSite = require("./create").createSite;
