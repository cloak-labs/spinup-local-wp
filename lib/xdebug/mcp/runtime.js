const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { mounts } = require("../paths");

// GitHub release archive hashes. Verify on download, on cache reuse and again
// inside the sandbox before extraction. Never execute the binary on the host.
const release = "0.2.0";
const maxArchive = 5 * 1024 * 1024;
const hashes = {
  arm64: "e5ca2d52c1c7739a5fe2fa5c5e52e38f68dc661c6a9c7cd6ce8acb75d81c8d78",
  amd64: "2cf9783c98527239e7e9a82c0bd9ec97aaf33f125deebe873e1eecdb8150112c",
};
function verify(data, digest) {
  if (createHash("sha256").update(data).digest("hex") !== digest)
    throw Error(
      "dbgp-client archive checksum mismatch. Remove the cached archive or check --archive.",
    );
}
async function archive(settings, arch, provided, signal) {
  const digest = hashes[arch];
  if (!digest)
    throw Error("The debugger requires a Linux amd64 or arm64 PHP image.");
  const name = "dbgp-linux-" + arch + ".tar.gz";
  const file =
    provided ?? path.join(settings.stateDirectory, release + "-" + name);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > maxArchive)
      throw Error("Invalid dbgp-client archive.");
    verify(await fs.readFile(file), digest);
  } catch (error) {
    if (provided || error.code !== "ENOENT") throw error;
    const url =
      "https://github.com/php-debugger/dbgp-client/releases/download/" +
      release +
      "/" +
      name;
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    });
    if (
      !response.ok ||
      Number(response.headers.get("content-length")) > maxArchive
    )
      throw Error(
        "Cannot download dbgp-client. Supply the pinned release with --archive.",
      );
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxArchive) throw Error("Oversized dbgp-client archive.");
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    verify(data, digest);
    await fs.mkdir(settings.stateDirectory, { recursive: true, mode: 0o700 });
    const tmp = file + "." + randomUUID();
    try {
      await fs.writeFile(tmp, data, { flag: "wx", mode: 0o644 });
      await fs.chmod(tmp, 0o644);
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  return { file, digest };
}

async function docker(args, signal) {
  const { stdout } = await promisify(execFile)("docker", args, {
    timeout: 8000,
    signal,
  });
  return stdout.trim();
}

async function runtime(settings, opts, signal) {
  const container = settings.name + "-wordpress-debug";
  const info = await docker(
    [
      "inspect",
      "--type",
      "container",
      "--format",
      '{{.State.Running}} {{.Image}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}{{println}}{{json .Mounts}}',
      container,
    ],
    signal,
  ).catch(() => {
    throw Error(
      "Start the project's wordpress-debug service before debugging.",
    );
  });
  const [status, volumeData] = info.split("\n");
  const [running, image, project, service] = status.split(" ");
  if (
    running !== "true" ||
    project !== settings.project ||
    service !== "wordpress-debug"
  )
    throw Error("The running debug service does not match this project.");
  const route = await docker(
    [
      "inspect",
      "--type",
      "container",
      "--format",
      '{{.State.Running}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}{{println}}{{json (index .NetworkSettings.Ports "80/tcp")}}',
      settings.name + "-nginx",
    ],
    signal,
  );
  const [web, ports] = route.split("\n");
  if (
    web !== "true " + settings.project + " nginx" ||
    !JSON.parse(ports)?.some(
      (p) =>
        Number(p.HostPort) === settings.ports.http &&
        p.HostIp === settings.bind,
    )
  )
    throw Error(
      "The configured HTTP port does not match the running nginx service.",
    );
  const volumes = JSON.parse(volumeData);
  for (const [remote, local] of mounts(settings)) {
    const actual = volumes.find((v) => v.Destination === remote)?.Source;
    const hostPath = actual?.replace(/^\/host_mnt\//, "/");
    if (
      !hostPath ||
      (path.resolve(hostPath) !== path.resolve(local) &&
        path.resolve(hostPath) !== (await fs.realpath(local)))
    )
      throw Error("Use --root for the checkout mounted at " + remote + ".");
  }
  const platform = await docker(
    ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", image],
    signal,
  );
  const arch = platform.startsWith("linux/") ? platform.slice(6) : "";
  const { file, digest } = await archive(settings, arch, opts.archive, signal);
  return { image, file, digest };
}

// dbgp listens on every interface, so give it only its own loopback.
// The only bind mount is the verified release archive. No WP files or .env.
function launch(runtime, name, key, timeout) {
  const script = [
    'printf "%s  /dbgp.tgz\\n" "$1" | sha256sum -c - >/dev/null',
    "tar -xzf /dbgp.tgz -C /tmp dbgp",
    'exec timeout -s KILL "$2" /tmp/dbgp mcp -no-eval -idekey "$3"',
  ].join("\n");
  return [
    "run",
    "--rm",
    "-i",
    "--pull=never",
    "--name",
    name,
    "--network",
    "none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "www-data",
    "--tmpfs",
    "/tmp:rw,exec,nosuid,nodev,mode=1777,size=32m",
    "--env",
    "HOME=/tmp",
    "--log-driver",
    "none",
    "--mount",
    "type=bind,source=" + runtime.file + ",target=/dbgp.tgz,readonly",
    "--entrypoint",
    "sh",
    runtime.image,
    "-ec",
    script,
    "dbgp",
    runtime.digest,
    String(Math.ceil(timeout / 1000) + 10),
    key,
  ];
}

// docker exec carries one pre-approved DBGp stream to the private namespace.
// PHP -n keeps this relay independent of all project PHP configuration.
const relay = String.raw`$peer = stream_socket_client("tcp://127.0.0.1:9003", $errno, $error, 2);
if (!$peer) exit(1);
stream_set_read_buffer($peer, 0);
stream_set_read_buffer(STDIN, 0);
while (true) {
    $read = [STDIN, $peer];
    $write = $except = null;
    if (!stream_select($read, $write, $except, 130)) break;
    foreach ($read as $input) {
        $output = $input === STDIN ? $peer : STDOUT;
        $bytes = fread($input, 8192);
        if ($bytes === false || $bytes === '') exit;
        while ($bytes !== '') {
            $written = fwrite($output, $bytes);
            if (!$written) exit;
            $bytes = substr($bytes, $written);
        }
    }
}`;
function forward(name, socket) {
  const pipe = spawn("docker", ["exec", "-i", name, "php", "-n", "-r", relay], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const release = () => socket.destroy();
  pipe.on("error", release);
  pipe.stdin.on("error", release);
  pipe.stdout.on("error", release);
  pipe.on("close", release);
  socket.once("close", () => pipe.stdin.end());
  socket.pipe(pipe.stdin);
  pipe.stdout.pipe(socket);
}
module.exports = { runtime, launch, forward, archive };
