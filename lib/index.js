const { load } = require("./config");
const { stack } = require("./stack");
const { commands } = require("./commands");
const { executor, runProcess } = require("./process");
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
      for (const step of steps) await engine.execute(step);
      await config.hooks?.after?.(event);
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
    plan,
    run,
    doctor: () => diagnose(settings, engine, source.platform),
  };
}

exports.createLocal = createLocal;
exports.defineConfig = (config) => config;
exports.runProcess = runProcess;
exports.createSite = require("./create").createSite;
