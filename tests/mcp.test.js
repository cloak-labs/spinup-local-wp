const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { Readable } = require("node:stream");
const path = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StdioClientTransport,
} = require("@modelcontextprotocol/sdk/client/stdio.js");
const { options } = require("../lib/xdebug");
const { connection } = require("../lib/xdebug/probe");
const { controller } = require("../lib/xdebug/mcp");
const { Session, inspectValue } = require("../lib/xdebug/mcp/session");
const { launch, archive } = require("../lib/xdebug/mcp/runtime");
const settings = {
  root: __dirname,
  wordpress: __dirname,
  bundled: true,
  features: { debug: true },
  bind: "127.0.0.1",
};
const defaults = options(settings, "xdebug-mcp", []);
const signal = new AbortController().signal;

test("the stdio entry point advertises only bounded inspection and starts without a stack", async (t) => {
  const client = new Client({ name: "test", version: "1" });
  const { execFileSync } = require("node:child_process");
  const args = [
    path.resolve(__dirname, "../bin/cloakwp-local.js"),
    "--root",
    __dirname,
    "xdebug-mcp",
    "--timeout",
    "5000",
  ];
  const config = JSON.parse(
    execFileSync(process.execPath, [...args, "--print-config"]),
  );
  const server = config.mcpServers["cloakwp-xdebug"];
  assert.deepEqual(server, { command: process.execPath, args });
  const toml = execFileSync(
    process.execPath,
    [...args, "--print-config=codex"],
    { encoding: "utf8" },
  ).split("\n");
  assert.equal(toml[0], "[mcp_servers.cloakwp-xdebug]");
  assert.equal(toml[1], "command = " + JSON.stringify(process.execPath));
  assert.equal(toml[2], "args = " + JSON.stringify(args));
  const transport = new StdioClientTransport(server);
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((v) => v.name).sort(), [
    "debug_add_breakpoint",
    "debug_continue",
    "debug_detach",
    "debug_remove_breakpoint",
    "debug_request",
    "debug_stack",
    "debug_variable",
  ]);
  for (const [name, args, message] of [
    ["debug_stack", {}, /No paused/],
    [
      "debug_request",
      { path: "https://example.org/", at: "fixtures/index.php:4" },
      /site path/,
    ],
    [
      "debug_request",
      { path: "/?XDEBUG_TRIGGER=1", at: "fixtures/index.php:4" },
      /triggers/,
    ],
    ["debug_request", { path: "/", at: "../package.json:1" }, /mounted/],
  ]) {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, message);
  }
});

test("only private listeners and bounded sessions can be configured", () => {
  assert.equal(defaults.listen, "127.0.0.1");
  assert.equal(defaults.timeout, 90000);
  for (const args of [
    ["--listen", "0.0.0.0"],
    ["--port", "0"],
    ["--timeout", "120001"],
    ["--eval"],
    ["/"],
  ])
    assert.throws(() => options(settings, "xdebug-mcp", args));
  assert.throws(() =>
    options({ ...settings, features: { debug: false } }, "xdebug-mcp", []),
  );
});

test("the release is pinned and the helper cannot publish a listener or mount project files", async () => {
  await assert.rejects(
    archive(settings, "arm64", __filename, signal),
    /checksum/,
  );
  await assert.rejects(
    archive(settings, "unknown", __filename, signal),
    /Linux/,
  );
  const args = launch(
    { file: "/tmp/release.tgz", digest: "digest", image: "image" },
    "fixture",
    "session",
    90000,
  );
  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.equal(args[args.indexOf("--user") + 1], "www-data");
  assert.ok(args.includes("--read-only") && args.includes("--rm"));
  assert.equal(args.filter((v) => v === "--mount").length, 1);
  assert.match(args[args.indexOf("--mount") + 1], /release\.tgz.*readonly$/);
  assert.ok(
    !args.includes("-p") && !args.includes("--publish") && !args.includes("-v"),
  );
  assert.match(
    args.join(" "),
    /sha256sum -c .*tar -xzf .*timeout -s KILL .*mcp -no-eval -idekey/s,
  );
});

test("only the matching DBGp handshake is forwarded, byte for byte", async () => {
  const xml = '<init idekey="a" appid="é"/>';
  const data = Buffer.from(Buffer.byteLength(xml) + "\0" + xml + "\0next");
  const socket = () =>
    Readable.from([data.subarray(0, 3), data.subarray(3)], {
      objectMode: false,
    });
  assert.equal(await connection(socket()).handoff("other"), false);
  const matched = socket();
  assert.equal(await connection(matched).handoff("a"), true);
  assert.deepEqual(matched.read(), data);
});

test("only named scalar values or container sizes cross the tool boundary", async () => {
  const secret = { name: "private", value: "not returned" };
  assert.deepEqual(
    inspectValue({ type: "array", size: 2, children: [secret] }),
    { type: "array", size: 2 },
  );
  assert.deepEqual(inspectValue({ type: "string", value: "test" }), {
    type: "string",
    value: "test",
  });
  assert.throws(() => inspectValue({ type: "string", value: "é".repeat(81) }));
  assert.throws(() => inspectValue({ type: "string", truncated: true }));
  const s = new Session(settings, defaults);
  s.call = assert.fail;
  for (const name of [
    "$api_key",
    "$_SERVER",
    "$x->password",
    "$GLOBALS",
    "$user['token']",
    "$x()",
  ])
    await assert.rejects(
      s.perform("debug_variable", { name }),
      /sensitive|Select/,
    );
});

test("overlapping requests and commands cannot take over a paused session", async () => {
  let finish,
    closed = 0;
  const debug = controller(settings, defaults, () => ({
    perform: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    close() {
      this.closed = true;
      closed++;
    },
  }));
  const start = debug.invoke("debug_request", {}, signal);
  await assert.rejects(debug.invoke("debug_continue", {}, signal), /previous/);
  finish({ status: "paused" });
  await start;
  await assert.rejects(debug.invoke("debug_request", {}, signal), /Detach/);
  const cancel = new AbortController();
  const read = debug.invoke("debug_variable", {}, cancel.signal);
  cancel.abort();
  finish({});
  await assert.rejects(read, /abort/i);
  assert.equal(closed, 1);
  await assert.rejects(debug.invoke("debug_stack", {}, signal), /No paused/);
});

test("abort releases the port and any sockets awaiting an init packet", async () => {
  const net = require("node:net");
  const s = new Session(settings, { ...defaults, port: 0 });
  await s.listen();
  const { port } = s.listener.address();
  const conflict = new Session(settings, { ...defaults, port });
  await assert.rejects(conflict.listen(), /port is busy/);
  await conflict.close();
  const other = net.connect(port, defaults.listen);
  const xml = '<init idekey="editor"/>';
  other.write(xml.length + "\0" + xml + "\0");
  const [reply] = await once(other, "data");
  assert.match(reply.toString(), /^detach /);
  other.end();
  assert.ok(!s.matched && s.listener.listening);
  const accepted = once(s.listener, "connection");
  const socket = net.connect(port, defaults.listen);
  await Promise.all([accepted, once(socket, "connect")]);
  const done = once(socket, "close");
  await s.close();
  await done;
  assert.equal(s.listener.listening, false);
  const again = new Session(settings, { ...defaults, port });
  await again.listen();
  await again.close();
});
