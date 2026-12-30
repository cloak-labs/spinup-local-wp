const { version } = require("../package.json");

function phpImage(config, env, phpVersion) {
  if (config.compose?.files) return;
  const mode = config.phpImage ?? (env.CLOAKWP_PHP_IMAGE || "auto");
  if (
    mode === "build" ||
    (mode === "auto" && !["8.3", "8.4"].includes(phpVersion))
  )
    return { mode: "build" };
  if (mode === "auto")
    return {
      mode,
      reference:
        "ghcr.io/cloak-labs/cloakwp-local-php:" + version + "-php" + phpVersion,
    };
  if (
    typeof mode !== "string" ||
    !/^[a-z0-9][a-zA-Z0-9./_:-]*(?:@sha256:[a-f0-9]{64})?$/.test(mode)
  )
    throw Error("phpImage must be auto, build or a Docker image reference.");
  return { mode: "custom", reference: mode };
}

// Probe only on commands that need PHP. config, doctor and raw Compose
// commands must never pull an image behind the caller's back.
async function prepareImage(engine, { image: reference, pull = true }) {
  try {
    await engine.execute(
      { exec: ["docker", "image", "inspect", reference] },
      { stdio: "ignore" },
    );
  } catch (error) {
    if (error.exitCode >= 128 || (!error.exitCode && error.code !== "ENOENT"))
      throw error;
    if (!pull) return false;
    try {
      await engine.execute(
        { exec: ["docker", "pull", reference] },
        { stdio: "ignore" },
      );
    } catch (error) {
      if (error.exitCode >= 128 || (!error.exitCode && error.code !== "ENOENT"))
        throw error;
      return false;
    }
  }
  return true;
}
module.exports = { phpImage, prepareImage };
