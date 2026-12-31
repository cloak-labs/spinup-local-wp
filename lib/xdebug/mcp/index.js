const { Session } = require("./session");

function debuggerTools(z) {
  const at = z
    .string()
    .min(3)
    .max(1024)
    .describe("Executable FILE:LINE relative to the Local project root.");
  return {
    debug_request: [
      "Start one anonymous local GET and run to the first breakpoint. Use debug_detach before the deadline. Do not replay side effects.",
      { path: z.string().min(1).max(4096), at },
    ],
    debug_stack: ["Show up to 12 frames from this pause.", {}],
    debug_variable: [
      "Read a named, non-sensitive scalar (160 bytes max) or the size of an array/object. Use a variable, property or literal array key.",
      {
        name: z.string().max(200),
        depth: z.number().int().min(0).max(11).optional(),
      },
    ],
    debug_add_breakpoint: [
      "Set an additional line breakpoint for this request.",
      { at },
    ],
    debug_remove_breakpoint: [
      "Remove a breakpoint using the id returned by debug_request or debug_add_breakpoint.",
      { id: z.number().int().positive() },
    ],
    debug_continue: [
      "Resume this same request. Stop at a breakpoint, at the next step or when the GET completes.",
      { command: z.enum(["step_into", "step_over", "step_out", "run"]) },
    ],
    debug_detach: [
      "Release PHP, let it complete and report the HTTP status without the body.",
      {},
    ],
  };
}

function controller(
  settings,
  opts,
  create = () => new Session(settings, opts),
) {
  let session,
    busy = false;
  const close = () => session?.closed || session?.close();
  async function invoke(tool, args, signal) {
    if (busy) throw Error("Wait for the previous debugger operation.");
    if (tool === "debug_request") {
      if (session && !session.closed)
        throw Error("Detach from the current request first.");
      session = create();
    } else if (!session || session.closed)
      throw Error("No paused request. It may have timed out.");
    busy = true;
    signal.addEventListener("abort", close, { once: true });
    try {
      signal.throwIfAborted();
      const result = await session.perform(tool, args);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      const expired = session.expired;
      if (
        ["debug_request", "debug_continue", "debug_detach"].includes(tool) ||
        signal.aborted
      )
        await close();
      if (expired) throw Error("Debug request timed out or closed.");
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
      busy = false;
    }
  }
  return { invoke, close };
}

async function serve(settings, opts) {
  let McpServer, StdioServerTransport, z;
  try {
    ({ McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js"));
    ({
      StdioServerTransport,
    } = require("@modelcontextprotocol/sdk/server/stdio.js"));
    ({ z } = require("zod"));
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw Error(
      "Install the optional debugger peers @modelcontextprotocol/sdk@^1.32.2 and zod@^4.6.7 in the Local project.",
    );
  }
  const server = new McpServer({
    name: "cloakwp-local-xdebug",
    version: require("../../../package.json").version,
  });
  const debug = controller(settings, opts);
  for (const [tool, [description, inputSchema]] of Object.entries(
    debuggerTools(z),
  )) {
    server.registerTool(
      tool,
      { description, inputSchema },
      async (args, { signal }) => {
        const data = await debug.invoke(tool, args, signal);
        return {
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data,
        };
      },
    );
  }
  const shutdown = async () => {
    await debug.close();
    await server.close();
  };
  process.stdin.once("end", shutdown);
  for (const key of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(key, shutdown);
  server.server.onclose = () => debug.close();
  await server.connect(
    new StdioServerTransport(process.stdin, process.stdout, {
      maxBufferSize: 65536,
    }),
  );
}
module.exports = { serve, controller };
