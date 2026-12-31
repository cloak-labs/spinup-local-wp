const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createGunzip } = require("node:zlib");
const { source } = require("./paths");

const ms = (ticks) => Math.round(ticks / 100) / 1000;
const invalid = () => {
  throw Error("Incomplete or unsupported Xdebug 3 profile.");
};

// Xdebug 3 emits one block per invocation, in return order. Its first cost
// line is already exclusive. Subsequent lines belong to direct child calls.
async function parseProfile(
  stream,
  settings,
  { limit = 8, focus, filter, signal } = {},
) {
  const files = new Map(),
    names = new Map(),
    functions = new Map(),
    edges = new Map();
  let file,
    fn,
    childFile,
    childName,
    callCount,
    current,
    header,
    summary,
    bytes = 0,
    calls = 0;
  function reference(line, dict) {
    const left = line.indexOf("("),
      right = line.indexOf(")");
    if (left < 0 || right <= left + 1) invalid();
    const id = Number(line.slice(left + 1, right));
    if (!Number.isSafeInteger(id) || id < 1) invalid();
    if (right + 1 < line.length) {
      if (dict.size >= 100000) throw Error("Profile symbol limit exceeded.");
      dict.set(id, line.slice(right + 2));
    }
    if (!dict.has(id)) invalid();
    return id;
  }
  function symbol(f, n) {
    const id = f + "/" + n;
    let row = functions.get(id);
    if (!row) {
      if (functions.size >= 100000)
        throw Error("Profile function limit exceeded.");
      const raw = files.get(f);
      const code = source(settings, raw);
      const name = names
        .get(n)
        .replace(/\/var\/www\/[^}:]+/g, (path) => source(settings, path));
      const local =
        !raw.includes("/vendor/") &&
        (raw.startsWith("/var/www/local-packages/") ||
          raw.startsWith("/var/www/crosswind/") ||
          /\/(?:themes|mu-plugins|wp-content\/plugins)\//.test(raw));
      row = {
        id,
        name,
        file: code,
        local,
        calls: 0,
        self: 0,
        inclusive: 0,
        positiveSelfBytes: 0,
      };
      functions.set(id, row);
    }
    return row;
  }
  function line(s) {
    if (!s) return;
    if (summary) invalid();
    if (!header) {
      if (s === "events: Time_(10ns) Memory_(bytes)") header = true;
      return;
    }
    if (s.startsWith("fl=")) {
      if (file || fn || childName || childFile || callCount) invalid();
      file = reference(s, files);
    } else if (s.startsWith("fn=")) {
      if (!file || fn) invalid();
      fn = reference(s, names);
    } else if (s.startsWith("cfl=")) {
      if (!current || file || childFile) invalid();
      childFile = reference(s, files);
    } else if (s.startsWith("cfn=")) {
      if (!childFile || childName) invalid();
      childName = reference(s, names);
    } else if (s.startsWith("calls=")) {
      if (!childName || callCount) invalid();
      callCount = parseInt(s.slice(6), 10);
      if (!Number.isSafeInteger(callCount) || callCount < 1) invalid();
    } else if (s.startsWith("summary: ")) {
      if (
        !current ||
        file ||
        fn ||
        childName ||
        childFile ||
        callCount ||
        !/^summary: \d+ \d+$/.test(s)
      )
        invalid();
      const [, time, memory] = s.split(" ");
      if (!Number.isSafeInteger(Number(time) + Number(memory))) invalid();
      summary = { profileMs: ms(Number(time)), peakUsedBytes: Number(memory) };
    } else {
      const first = s.indexOf(" "),
        second = s.indexOf(" ", first + 1);
      if (first < 1 || second <= first + 1 || second === s.length - 1)
        invalid();
      const at = Number(s.slice(0, first)),
        time = Number(s.slice(first + 1, second)),
        memory = Number(s.slice(second + 1));
      if (
        !(
          at >= 0 &&
          time >= 0 &&
          memory >= 0 &&
          Number.isSafeInteger(at + time + memory)
        )
      )
        invalid();
      if (fn) {
        current = symbol(file, fn);
        if (files.get(file) !== "php:internal") current.line = at;
        current.calls++;
        calls++;
        current.self += time;
        current.positiveSelfBytes += memory;
        file = fn = undefined;
      } else {
        if (!current || !childFile || !childName || !callCount) invalid();
        const child = symbol(childFile, childName);
        const key = current.id + ":" + at + ":" + child.id;
        let edge = edges.get(key);
        if (!edge) {
          if (edges.size >= 250000)
            throw Error("Profile call site limit exceeded.");
          edge = { from: current, to: child, line: at, calls: 0, inclusive: 0 };
          edges.set(key, edge);
        }
        edge.calls += callCount;
        edge.inclusive += time;
        childFile = childName = callCount = undefined;
      }
      current.inclusive += time;
    }
  }
  let tail = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    bytes += Buffer.byteLength(chunk);
    if (bytes > 512 * 1024 * 1024)
      throw Error("Expanded profile exceeds 512 MiB.");
    const records = (tail + chunk).split("\n");
    tail = records.pop();
    if (tail.length > 65536) invalid();
    for (const record of records) line(record);
  }
  if (tail) line(tail);
  if (!summary) invalid();
  const match = (r, text) =>
    !text || r.name.includes(text) || r.file.includes(text);
  const rows = [...functions.values()].filter((r) => match(r, filter));
  const sites = [...edges.values()];
  const top = (items, metric, format) =>
    items
      .sort((a, b) => b[metric] - a[metric])
      .slice(0, limit)
      .map(format);
  const info = (r) => ({
    name: r.name,
    file: r.file,
    line: r.line,
    calls: r.calls,
    selfMs: ms(r.self),
    includingChildrenMs: ms(r.inclusive),
    positiveSelfBytes: r.positiveSelfBytes,
  });
  const site = (e) => ({
    caller: e.from.name,
    file: e.from.file,
    line: e.line,
    callee: e.to.name,
    calls: e.calls,
    includingChildrenMs: ms(e.inclusive),
  });
  const report = {
    schemaVersion: 1,
    kind: "profile",
    ...summary,
    bytes,
    calls,
    functions: functions.size,
    topSelf: top(rows, "self", info),
    topMemory: top(rows, "positiveSelfBytes", info),
    localSelf: top(
      rows.filter((r) => r.local),
      "self",
      info,
    ),
    localMemory: top(
      rows.filter((r) => r.local),
      "positiveSelfBytes",
      info,
    ),
    topCalls: top(
      sites.filter((e) => match(e.from, filter)),
      "inclusive",
      site,
    ),
    localCalls: top(
      sites.filter((e) => e.from.local && match(e.from, filter)),
      "inclusive",
      site,
    ),
    notes: [
      "Profile times include Xdebug overhead. Inclusive times overlap and can count recursion repeatedly.",
      "Positive memory changes exclude releases. They are not per-function peaks or retained memory.",
    ],
  };
  if (focus) {
    const targets = rows.filter((r) => match(r, focus));
    const ids = new Set(targets.map((r) => r.id));
    report.focus = {
      matched: ids.size,
      functions: top(targets, "inclusive", info),
      callers: top(
        sites.filter((e) => ids.has(e.to.id)),
        "inclusive",
        site,
      ),
      callees: top(
        sites.filter((e) => ids.has(e.from.id)),
        "inclusive",
        site,
      ),
    };
  }
  return report;
}

// Do not interpolate a response header into shell code. Run as the FPM
// user, check the unique basename first and remove only this request's file.
const transfer = [
  'test -f "$1" && test ! -L "$1" || exit 1',
  "trap 'rm -f -- \"$1\"' EXIT",
  "for i in $(seq 1 50); do",
  '  if [ "${1##*.}" = gz ]; then gzip -t "$1" 2>/dev/null && break',
  '  else tail -c 128 "$1" | grep -q "^summary:" && break; fi',
  '  [ "$i" -lt 50 ] || exit 1',
  "  sleep 0.1",
  "done",
  'test "$(stat -c %s "$1")" -le 536870912',
  'cat -- "$1"',
].join("\n");

async function capture(engine, settings, filename, options) {
  if (
    !/^\/tmp\/cachegrind\.out\.\d+\.\d+[._]\d+\.[0-9a-f]+(?:\.gz)?$/.test(
      filename ?? "",
    )
  )
    throw Error(
      "No unique Xdebug profile. Check features.debug and the debug config. After an upgrade, run 'cloakwp-local down' and then 'cloakwp-local up' to refresh the mounts.",
    );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloakwp-profile-"));
  const file = path.join(dir, "capture");
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      await engine.execute(
        {
          compose: [
            "exec",
            "-T",
            "--user",
            "www-data",
            "wordpress-debug",
            "sh",
            "-ec",
            transfer,
            "profile",
            filename,
          ],
        },
        { stdio: ["ignore", fd, "ignore"] },
      );
    } catch (cause) {
      throw Error("Cannot read a complete profile from wordpress-debug.", {
        cause,
      });
    } finally {
      fs.closeSync(fd);
    }
    const input = fs.createReadStream(file);
    const stream = filename.endsWith(".gz")
      ? input.pipe(createGunzip())
      : input;
    if (stream !== input) input.on("error", (err) => stream.destroy(err));
    try {
      return await parseProfile(stream, settings, options);
    } finally {
      input.destroy();
      stream.destroy();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { capture, parseProfile };
