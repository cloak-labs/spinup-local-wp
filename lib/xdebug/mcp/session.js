const net = require("node:net");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { get, sitePath } = require("..");
const { variable, connection } = require("../probe");
const { source, breakpoint } = require("../paths");
const { launch, runtime, forward } = require("./runtime");

// Never pass through the debugger's children, source, output or raw errors.
// A single named variable can still contain private data.
function inspectValue({ type, value = "", size, truncated }) {
  if (type === "array" || type === "object") return { type, size };
  if (type === "null" || type === "unset") return { type };
  if (
    !["int", "bool", "float", "string"].includes(type) ||
    truncated ||
    Buffer.byteLength(value) > 160
  )
    throw Error("Select a scalar of at most 160 bytes.");
  return { type, value };
}

class Session {
  constructor(settings, opts) {
    this.settings = settings;
    this.opts = opts;
    this.key = "cloakwp" + randomBytes(16).toString("hex");
    this.name = "cloakwp-dbgp-" + randomBytes(10).toString("hex");
    this.controller = new AbortController();
    this.sockets = new Set();
  }

  async listen() {
    const { listen, port } = this.opts;
    const server = (this.listener = net.createServer(async (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
      socket.on("error", () => {});
      socket.setTimeout(2500, () => socket.destroy());
      try {
        if (
          !(await connection(socket).handoff(this.key)) ||
          this.matched ||
          this.controller.signal.aborted
        ) {
          socket.end("detach -i 9999\0");
          return;
        }
        this.matched = true;
        socket.setTimeout(0);
        server.close();
        forward(this.name, socket);
      } catch {
        socket.destroy();
      }
    }));
    server.maxConnections = 5;
    const { signal } = this.controller;
    signal.throwIfAborted();
    server.listen({ port, host: listen, signal });
    try {
      await once(server, "listening", { signal });
    } catch (error) {
      if (error.code === "EADDRINUSE")
        throw Error(
          "Xdebug port is busy. Pause your IDE listener before debugging.",
        );
      throw error;
    }
  }

  async call(name, args = {}) {
    const { signal } = this.controller;
    signal.throwIfAborted();
    const result = await this.client.callTool(
      { name, arguments: args },
      undefined,
      { signal, timeout: 15000 },
    );
    if (result.isError || !result.structuredContent)
      throw Error(
        "dbgp-client could not complete " +
          name +
          ". Check the paused line, frame and variable.",
      );
    return result.structuredContent;
  }

  async start({ path, at }) {
    const { signal } = this.controller;
    const url = sitePath(path);
    const target = breakpoint(this.settings, at);
    const image = await runtime(this.settings, this.opts, signal);
    signal.throwIfAborted();
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const {
      StdioClientTransport,
    } = require("@modelcontextprotocol/sdk/client/stdio.js");
    this.client = new Client({
      name: "cloakwp-local",
      version: require("../../../package.json").version,
    });
    const transport = new StdioClientTransport({
      command: "docker",
      args: launch(image, this.name, this.key, this.opts.timeout),
      env: process.env,
      stderr: "ignore",
      maxBufferSize: 1024 * 1024,
    });
    try {
      await this.client.connect(transport, { timeout: 12000, signal });
    } catch {
      signal.throwIfAborted();
      throw Error(
        "Cannot start dbgp-client. Check Docker and archive mount permissions.",
      );
    }
    await this.call("listen");
    const bp = await this.add(target);
    await this.listen();
    signal.throwIfAborted();
    this.deadline = Date.now() + this.opts.timeout;
    this.timer = setTimeout(() => {
      this.expired = true;
      this.close();
    }, this.opts.timeout);
    this.http = get(
      this.settings,
      url,
      "XDEBUG_SESSION=" + this.key,
      {},
      signal,
      { collectBody: false },
    );
    // Connect and issue the GET concurrently. A request that bypassed the
    // debugger (e.g. a static file) must never be replayed automatically.
    const waiting = await Promise.race([
      this.call("wait_for_session", { wait: 8 }),
      this.http.then(({ status }) => {
        throw Error(
          "No matching debugger session for HTTP " +
            status +
            ". Check the PHP route and client port.",
        );
      }),
    ]);
    if (!waiting.connected)
      throw Error(
        "No matching session. Check the debug pool, client address and port.",
      );
    return { ...(await this.resume("run")), breakpoint: bp };
  }

  async add({ file, line }) {
    const { breakpoint: bp } = await this.call("add_breakpoint", {
      file,
      line,
    });
    return { id: bp.id, file: source(this.settings, file), line };
  }

  async resume(command) {
    let state = await this.call("continue", { command, wait: 8 });
    while (state.status === "running")
      state = await this.call("wait_for_stop", { wait: 8 });
    if (state.status === "break")
      return {
        status: "paused",
        file: source(this.settings, state.file),
        line: state.line,
        remainingMs: Math.max(0, this.deadline - Date.now()),
      };
    if (state.status === "stopping") await this.call("stop");
    else if (state.status !== "ended")
      throw Error("Unexpected debugger state.");
    return this.finish();
  }

  async finish() {
    try {
      const http = await this.http;
      if (http.status < 200 || http.status >= 300)
        throw Error(
          "Debug GET returned HTTP " +
            http.status +
            ". Redirects are not followed.",
        );
      return { status: "complete", http };
    } finally {
      await this.close();
    }
  }

  async perform(tool, args) {
    switch (tool) {
      case "debug_request":
        return this.start(args);
      case "debug_stack": {
        const { frames } = await this.call("stack");
        return {
          frames: frames
            .slice(0, 12)
            .map(({ file, line, depth, function: fn }) => ({
              file: source(this.settings, file),
              line,
              depth,
              function: fn,
            })),
        };
      }
      case "debug_variable": {
        const name = variable(args.name);
        const result = await this.call("variable", {
          name,
          depth: args.depth ?? 0,
        });
        return inspectValue(result.variable);
      }
      case "debug_add_breakpoint":
        return this.add(breakpoint(this.settings, args.at));
      case "debug_remove_breakpoint":
        await this.call("remove_breakpoint", { id: args.id });
        return { removed: args.id };
      case "debug_continue":
        return this.resume(args.command);
      case "debug_detach":
        await this.call("detach");
        return this.finish();
      default:
        throw Error("Unknown debugger operation.");
    }
  }

  close() {
    if (!this.closed) {
      clearTimeout(this.timer);
      this.controller.abort();
      if (this.listener?.listening) this.listener.close();
      for (const socket of this.sockets) socket.destroy();
      this.closed = Promise.resolve(this.client?.close()).catch(() => {});
    }
    return this.closed;
  }
}
module.exports = { Session, inspectValue };
