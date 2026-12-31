const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const { Readable } = require("node:stream");
const { gzipSync } = require("node:zlib");
const { capture, parseProfile } = require("../lib/xdebug/profile");
const { options, diagnostics } = require("../lib/xdebug");
const { variable, connection, probe } = require("../lib/xdebug/probe");
const { breakpoint, source } = require("../lib/xdebug/paths");
const settings = {
  root: __dirname,
  wordpress: __dirname,
  packages: path.dirname(__dirname),
  bind: "127.0.0.1",
  url: "https://demo.localhost",
  features: { debug: true },
  bundled: true,
};
const example = [
  "version: 1",
  "events: Time_(10ns) Memory_(bytes)",
  "",
  "fl=(1) /var/www/local-packages/src/example.php",
  "fn=(1) visit",
  "9 100000 8000",
  "fl=(1)",
  "fn=(1)",
  "9 200000 40",
  "cfl=(1)",
  "cfn=(1)",
  "calls=1 0 0",
  "17 100000 8000",
  "fl=(2) /var/www/html/public/index.php",
  "fn=(2) {main}",
  "1 50000 10",
  "cfl=(1)",
  "cfn=(1)",
  "calls=1 0 0",
  "8 300000 8040",
  "summary: 350000 20000",
  "",
].join("\n");
const filename = "/tmp/cachegrind.out.39.1234.5678.04ce.gz";
const engine = (data) => ({
  execute: async ({ compose }, { stdio }) => {
    assert.equal(compose.at(-1), filename);
    assert.equal(fs.fstatSync(stdio[1]).mode & 0o777, 0o600);
    fs.writeFileSync(stdio[1], data);
  },
});

test("chunked Xdebug costs separate self time, repeated calls, recursion, caller lines and memory", async () => {
  const stream = Readable.from([example.slice(0, 18), example.slice(18)]);
  const report = await parseProfile(stream, settings, { focus: "visit" });
  assert.equal(report.calls, 3);
  assert.equal(report.peakUsedBytes, 20000);
  assert.equal(report.profileMs, 3.5);
  assert.deepEqual(report.localSelf, [
    {
      name: "visit",
      file: "../src/example.php",
      line: 9,
      calls: 2,
      selfMs: 3,
      includingChildrenMs: 4,
      positiveSelfBytes: 8040,
    },
  ]);
  assert.equal(report.localCalls[0].line, 17);
  assert.equal(report.focus.callers[0].file, "public/index.php");
  assert.equal(report.focus.callers[0].line, 8);
  assert.equal(report.focus.callees[0].calls, 1);
  assert.deepEqual(
    await capture(engine(gzipSync(example)), settings, filename, {
      focus: "visit",
    }),
    report,
  );
});

test("incomplete captures and unexpected filenames never yield a partial report", async () => {
  for (const input of [
    example.slice(0, -6),
    example.replace("fn=(1) visit", "fn=(1)"),
    example + "fl=(1)",
  ]) {
    await assert.rejects(
      parseProfile(Readable.from([input]), settings),
      /unsupported/,
    );
  }
  await assert.rejects(
    capture(engine(gzipSync(example).subarray(0, -5)), settings, filename),
    /unexpected end/i,
  );
  // Older installations used one filename per worker. Reloading PHP alone
  // cannot restore file mounts replaced by an npm upgrade.
  await assert.rejects(
    capture(null, settings, "/tmp/cachegrind.out.4"),
    /cloakwp-local down.*cloakwp-local up/,
  );
  for (const name of [
    "/tmp/cachegrind.out.4.gz",
    filename + ";id",
    "/home/" + filename,
    filename + "/../x",
  ])
    await assert.rejects(capture(null, settings, name), /unique/);
});

test("diagnostic options allow only local requests, mapped files and named scalar reads", () => {
  assert.throws(
    () => options({ ...settings, features: {} }, "profile", ["/"]),
    /enabled/,
  );
  for (const url of [
    "https://site",
    "//site",
    "/a/..//site",
    "/\\host",
    "/?XDEBUG%5fSESSION=x",
    "/?token=x",
    "/path#hash",
  ])
    assert.throws(() => options(settings, "profile", [url]));
  assert.throws(() => options(settings, "probe", ["/", "--listen", "0.0.0.0"]));
  assert.throws(() =>
    options(settings, "probe", [
      "/",
      "--break",
      "xdebug.test.js:12",
      "--max-hits",
      "257",
    ]),
  );
  assert.throws(
    () => breakpoint({ ...settings, packages: false }, "../package.json:1"),
    /mounted/,
  );
  const target = breakpoint(settings, "fixtures/index.php:4");
  assert.equal(target.file, "/var/www/html/fixtures/index.php");
  assert.equal(source(settings, target.file), "fixtures/index.php");
  for (const name of [
    "$x()",
    "$x; eval()",
    "$_COOKIE",
    "$GLOBALS",
    "$user->password",
    "$x['apiKey']",
    "$token",
  ])
    assert.throws(() => variable(name));
  assert.equal(variable('$data["name"]'), "$data['name']");
  assert.equal(variable("$author->id"), "$author->id");
});

async function bind(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
test("HTTP transport sends one trigger, ignores redirects and strips sensitive data from reports", async (t) => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    assert.equal(req.headers.host, "demo.localhost");
    assert.equal(req.headers["x-forwarded-proto"], "https");
    assert.equal(
      req.headers.cookie,
      "login=private; XDEBUG_PROFILE=1; XDEBUG_IGNORE=1",
    );
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/" });
    } else if (req.url !== "/missing")
      res.setHeader("X-Xdebug-Profile-Filename", filename);
    res.end("private");
  });
  t.after(() => server.close());
  const diagnose = diagnostics(
    { ...settings, ports: { http: await bind(server) } },
    engine(gzipSync(example)),
  );
  const headers = { cookie: "login=private" };
  const report = await diagnose("profile", ["/"], {
    headers,
    validate: (res) => assert.equal(res.body.toString(), "private"),
  });
  assert.equal(report.http.status, 200);
  assert.ok(!JSON.stringify(report).includes("private"));
  await assert.rejects(diagnose("profile", ["/redirect"], { headers }), /302/);
  await assert.rejects(
    diagnose("profile", ["/missing"], { headers }),
    /No Xdebug/,
  );
  await assert.rejects(
    diagnose("profile", ["/"], { headers: { cookie: "XDEBUG_TRIGGER=1" } }),
    /cookies/,
  );
  await assert.rejects(
    diagnose("profile", ["/"], { headers: { host: "elsewhere" } }),
    /header/,
  );
  await assert.rejects(
    diagnose("profile", ["/"], { signal: AbortSignal.abort() }),
  );
  assert.equal(requests, 3);
});

function frame(xml) {
  return Buffer.from(Buffer.byteLength(xml) + "\0" + xml + "\0");
}
test("DBGp packets can span UTF-8 chunks and malformed or abrupt replies are refused", async () => {
  const data = frame('<init idekey="é"/>');
  const socket = Readable.from([
    data.subarray(0, 1),
    data.subarray(1, -5),
    data.subarray(-5),
  ]);
  assert.equal((await connection(socket).receive())[0].attrs.idekey, "é");
  for (const input of [
    frame("<!DOCTYPE init><init/>"),
    Buffer.from("2097152\0"),
    data.subarray(0, -1),
  ])
    await assert.rejects(connection(Readable.from([input])).receive());
});
async function probeOptions() {
  const server = net.createServer();
  const port = await bind(server);
  await new Promise((resolve) => server.close(resolve));
  return options(settings, "probe", [
    "/",
    "--port",
    String(port),
    "--break",
    "fixtures/index.php:4",
    "--count-by",
    "$name",
    "--max-hits",
    "2",
  ]);
}
function fakeDebugger(port, key, mode, commands) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () =>
      socket.write(frame('<init idekey="' + key + '"/>')),
    );
    socket.on("error", reject);
    socket.on("close", resolve);
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk;
      while (pending.includes("\0")) {
        const cmd = pending.slice(0, pending.indexOf("\0"));
        pending = pending.slice(cmd.length + 1);
        const [name, , id] = cmd.split(" ");
        commands.push(name);
        if (name === "detach") {
          socket.end();
          continue;
        }
        if (mode === "disconnect") {
          socket.destroy();
          continue;
        }
        if (mode === "hang") continue;
        const body =
          name === "stack_get"
            ? '<stack filename="file:///var/www/html/fixtures/index.php" lineno="4" where="test"/>'
            : name === "property_get"
              ? '<property type="string" encoding="base64"><![CDATA[QQ==]]></property>'
              : "";
        socket.write(
          frame(
            '<response transaction_id="' +
              id +
              '" status="' +
              (mode === "miss" ? "stopping" : "break") +
              '">' +
              body +
              "</response>",
          ),
        );
      }
    });
  });
}
test("DBGp ignores other sessions, aggregates hits and detaches on misses and disconnects", async () => {
  const opts = await probeOptions();
  const unrelated = [];
  const run = async (mode, commands) =>
    probe(
      settings,
      opts,
      async (cookie) => {
        await fakeDebugger(opts.port, "other", mode, unrelated);
        await fakeDebugger(opts.port, cookie.split("=")[1], mode, commands);
        return { status: 200 };
      },
      AbortSignal.timeout(3000),
    );
  const commands = [];
  const hits = await run("hit", commands);
  assert.deepEqual(unrelated, ["detach"]);
  assert.deepEqual(hits.groups, [{ value: "A", count: 2 }]);
  assert.equal(hits.limitReached, true);
  assert.equal(commands.at(-1), "detach");
  assert.equal((await run("miss", [])).hits, 0);
  await assert.rejects(run("disconnect", []), /closed/);
  await assert.rejects(
    probe(settings, opts, async () => ({}), AbortSignal.timeout(1000)),
    /matching/,
  );
});
test("a busy port prevents the request and a timed out listener releases its port", async (t) => {
  const server = net.createServer();
  const opts = await probeOptions();
  t.after(() => server.close());
  await assert.rejects(
    probe(
      settings,
      { ...opts, port: await bind(server) },
      assert.fail,
      AbortSignal.timeout(500),
    ),
    /busy/,
  );
  const hanging = http.createServer(() => {});
  t.after(() => hanging.close());
  await assert.rejects(
    diagnostics({ ...settings, ports: { http: await bind(hanging) } }, null)(
      "probe",
      [
        "/",
        "--break",
        "fixtures/index.php:4",
        "--port",
        String(opts.port),
        "--timeout",
        "90",
      ],
    ),
    /timed out/,
  );
  await assert.rejects(
    probe(settings, opts, async () => ({}), AbortSignal.timeout(1000)),
    /matching/,
  );
});
