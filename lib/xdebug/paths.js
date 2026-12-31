const path = require("node:path");
const fs = require("node:fs");

function mounts(settings) {
  return [
    ["/var/www/html", settings.wordpress],
    ["/var/www/local-packages", settings.packages],
    ["/var/www/crosswind", settings.crosswind],
  ].filter(([, dir]) => dir);
}

function source(settings, file) {
  if (file === "php:internal") return file;
  for (const [prefix, dir] of mounts(settings)) {
    if (file.startsWith(prefix + "/")) {
      const relative = path.posix.relative(prefix, file);
      if (relative !== ".." && !relative.startsWith("../"))
        return path.relative(settings.root, path.join(dir, relative));
    }
  }
  return file;
}

function breakpoint(settings, location) {
  const match = /^(.+):([1-9]\d{0,7})$/.exec(location ?? "");
  if (!match)
    throw Error("Use --break FILE:LINE relative to the Local project.");
  const file = fs.realpathSync(path.resolve(settings.root, match[1]));
  if (!fs.statSync(file).isFile())
    throw Error("Breakpoint must name a regular file.");
  for (const [prefix, dir] of mounts(settings)) {
    const relative = path.relative(fs.realpathSync(dir), file);
    if (
      !path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep)
    ) {
      return {
        file: prefix + "/" + relative.split(path.sep).join("/"),
        line: Number(match[2]),
      };
    }
  }
  throw Error("Breakpoint must be in a mounted directory.");
}
module.exports = { source, breakpoint, mounts };
