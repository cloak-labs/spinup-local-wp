const net = require("node:net");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { SaxesParser } = require("saxes");
const { source } = require("./paths");

function packet(xml) {
  const parser = new SaxesParser();
  const elements = [];
  const stack = [];
  parser.on("doctype", () => {
    throw Error("Unexpected DBGp doctype.");
  });
  parser.on("opentag", (tag) => {
    const item = { name: tag.name, attrs: tag.attributes, text: "" };
    elements.push(item);
    stack.push(item);
  });
  const append = (text) => {
    if (stack.length) stack.at(-1).text += text;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => stack.pop());
  try {
    parser.write(xml).close();
  } catch {
    throw Error("Invalid DBGp XML.");
  }
  return elements;
}

// Packets are byte-counted XML. Do not decode a partial UTF-8 sequence.
function connection(socket) {
  const chunks = socket.iterator({ destroyOnReturn: false });
  let pending = Buffer.alloc(0);
  let id = 0;
  async function readFrame() {
    let length;
    while (true) {
      const zero = pending.indexOf(0);
      if (zero >= 0) {
        const value = pending.toString("ascii", 0, zero);
        if (!/^\d{1,7}$/.test(value) || Number(value) > 1048576)
          throw Error("Invalid DBGp packet length.");
        length = Number(value);
        pending = pending.subarray(zero + 1);
        break;
      }
      if (pending.length > 7) throw Error("Missing DBGp length.");
      await more();
    }
    while (pending.length <= length) await more();
    if (pending[length] !== 0) throw Error("Missing DBGp terminator.");
    const result = pending.subarray(0, length);
    pending = pending.subarray(length + 1);
    return result;
  }
  async function receive() {
    return packet((await readFrame()).toString("utf8"));
  }
  // Only hand the debugger a socket for our own GET. Replay the original
  // byte-counted init packet, including any data received in the same read.
  async function handoff(key) {
    const frame = await readFrame();
    const [init] = packet(frame.toString("utf8"));
    if (init?.name !== "init" || init.attrs.idekey !== key) return false;
    await chunks.return();
    socket.unshift(
      Buffer.concat([
        Buffer.from(frame.length + "\0"),
        frame,
        Buffer.from([0]),
        pending,
      ]),
    );
    return true;
  }
  async function more() {
    const part = await chunks.next();
    if (part.done) throw Error("Xdebug closed the connection.");
    pending = Buffer.concat([pending, part.value]);
  }
  async function send(command, args = "") {
    socket.write(command + " -i " + ++id + (args ? " " + args : "") + "\0");
    const reply = await receive();
    if (
      reply[0]?.attrs.transaction_id !== String(id) ||
      reply.some((r) => r.name === "error") ||
      reply[0]?.attrs.success === "0"
    )
      throw Error(
        "Xdebug rejected " +
          command +
          ". Check the breakpoint and selected variable.",
      );
    return reply;
  }
  return { receive, send, handoff };
}

function variable(input) {
  if (
    !input ||
    input.length > 200 ||
    !/^\$[a-zA-Z_]\w*(?:(?:->\w+)|(?:\[(?:\d+|"[\w.-]+"|'[\w.-]+')\]))*$/.test(
      input,
    )
  )
    throw Error("Select one variable, simple property or array key.");
  if (
    /^\$_|^\$GLOBALS|pass(word|wd|phrase)?\b|password|passwd|secret|token|cookie|auth(?!ors?\b)|nonce|session|credential|api[_-]?key|private[_-]?key/i.test(
      input,
    )
  )
    throw Error("Refusing to inspect a sensitive variable.");
  return input.replaceAll('"', "'");
}
function valueOf(reply) {
  const prop = reply.find((r) => r.name === "property");
  if (
    !prop ||
    !["bool", "int", "float", "string", "null"].includes(prop.attrs.type)
  )
    throw Error("Select a scalar value instead of a whole object or array.");
  if (prop.attrs.type === "null") return null;
  const text =
    prop.attrs.encoding === "base64"
      ? Buffer.from(prop.text, "base64").toString("utf8")
      : prop.text;
  if (Number(prop.attrs.size) > 160 || Buffer.byteLength(text) > 160)
    throw Error("Selected value exceeds 160 bytes.");
  if (prop.attrs.type === "bool") return text === "1";
  if (prop.attrs.type === "int" && Number.isSafeInteger(Number(text)))
    return Number(text);
  if (prop.attrs.type === "float" && Number.isFinite(Number(text)))
    return Number(text);
  return text;
}

async function debug(send, settings, { target, watch, countBy, maxHits }) {
  for (const [name, size] of [
    ["max_depth", 0],
    ["max_children", 1],
    ["max_data", 160],
  ])
    await send("feature_set", "-n " + name + " -v " + size);
  const uri =
    "file://" + target.file.split("/").map(encodeURIComponent).join("/");
  await send(
    "breakpoint_set",
    "-t line -f " + uri + " -n " + target.line + (maxHits === 1 ? " -r 1" : ""),
  );
  const groups = new Map();
  const result = {
    schemaVersion: 1,
    kind: "probe",
    hits: 0,
    limitReached: false,
    stack: [],
  };
  if (watch) result.values = [];
  while (result.hits < maxHits) {
    const reply = await send("run");
    if (
      reply[0].attrs.status === "stopping" ||
      reply[0].attrs.status === "stopped"
    )
      break;
    if (reply[0].attrs.status !== "break")
      throw Error("Unexpected debugger state.");
    // A warning or xdebug_break() can also interrupt a running request.
    const frames = await send("stack_get", result.hits ? "-d 0" : "");
    const stack = frames
      .filter((r) => r.name === "stack")
      .slice(0, 8)
      .map(({ attrs }) => ({
        file: source(
          settings,
          decodeURIComponent(attrs.filename.replace(/^file:\/\//, "")),
        ),
        line: Number(attrs.lineno),
        name: attrs.where,
      }));
    if (
      stack[0]?.file !== source(settings, target.file) ||
      stack[0].line !== target.line
    )
      throw Error("Xdebug stopped elsewhere. Choose an executable line.");
    if (!result.hits) result.stack = stack;
    result.hits++;
    if (watch || countBy) {
      const value = valueOf(
        await send("property_get", '-n "' + (watch || countBy) + '"'),
      );
      if (countBy) groups.set(value, (groups.get(value) ?? 0) + 1);
      else result.values.push(value);
    }
  }
  if (countBy)
    result.groups = Array.from(groups, ([value, count]) => ({
      value,
      count,
    })).sort((a, b) => b.count - a.count);
  result.limitReached = result.hits === maxHits;
  return result;
}

async function probe(settings, options, request, signal) {
  const key = "cloakwp" + randomBytes(16).toString("hex");
  const sockets = new Set();
  let session;
  let failure;
  const server = net.createServer(async (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(2500, () => socket.destroy());
    const { receive, send } = connection(socket);
    let matched = false;
    try {
      const [init] = await receive();
      if (session || init.name !== "init" || init.attrs.idekey !== key) return;
      matched = true;
      socket.setTimeout(0);
      session = debug(send, settings, options).catch((error) => {
        failure = error;
      });
      await session;
    } catch (error) {
      if (matched) failure = error;
    } finally {
      // Closing the transport also releases Xdebug if a command was interrupted.
      if (!socket.destroyed) socket.end("detach -i 9999\0");
    }
  });
  server.maxConnections = 5;
  const close = () => {
    if (server.listening) server.close();
    for (const socket of sockets) socket.destroy();
  };
  try {
    server.listen(options.port, options.listen);
    await once(server, "listening");
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    const http = await request("XDEBUG_SESSION=" + key);
    if (!session)
      throw Error(
        "No matching Xdebug session. Check the debug pool, client address and port.",
      );
    const result = await session;
    if (failure) throw failure;
    return { ...result, http };
  } catch (error) {
    if (error.code === "EADDRINUSE")
      throw Error(
        "Xdebug port is busy. Pause your IDE listener before probing.",
      );
    throw error;
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

module.exports = { probe, variable, connection };
