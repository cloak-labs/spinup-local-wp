const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");

const validName = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value);
const id = () => randomBytes(10).toString("hex");

function snapshotPlan(settings, args) {
  if (!settings.bundled)
    throw Error(
      "Snapshots require the bundled MariaDB service. Override commands.snapshot for a custom stack.",
    );
  const [action, name, confirm] = args;
  if (action === "list" && args.length === 1) return [{ snapshot: args }];
  if (
    !["save", "verify", "restore"].includes(action) ||
    !validName(name) ||
    !(
      args.length === 2 ||
      (action === "restore" && args.length === 3 && confirm === "--yes")
    )
  )
    throw Error(
      "Use snapshot list, snapshot save NAME, snapshot verify NAME or snapshot restore NAME --yes. Use letters, numbers, hyphens and underscores.",
    );
  return [{ snapshot: args }];
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function snapshots({ info, runtime }, engine) {
  const db = runtime.DB_NAME;
  const dir = path.join(info.stateDirectory, "snapshots");
  const file = (name) => path.join(dir, name, "data.sql");
  const manifest = (name) => path.join(dir, name, "snapshot.json");
  const quote = (name) => "`" + name + "`";
  // The client's credentials never cross the process boundary in arguments.
  // Force a socket so a host override, tunnel or wp-config cannot select a remote database.
  const client = "mariadb --no-defaults --protocol=socket -uroot -BN";
  const root = 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; ';
  async function call(script, args = [], stdio, capture = false) {
    let output = "";
    const step = {
      compose: [
        "exec",
        "-T",
        "mysql",
        "sh",
        "-ec",
        root + script,
        "snapshot",
        ...args,
      ],
    };
    await engine.execute(step, {
      stdio,
      onOutput: capture
        ? (chunk) => {
            output += chunk;
          }
        : undefined,
    });
    return output.trim();
  }
  const sql = (query) => call(client + ' -e "$1"', [query], undefined, true);
  async function stream(filename, write, script, args) {
    const fd = fs.openSync(filename, write ? "wx" : "r", 0o600);
    try {
      await call(
        script,
        args,
        write ? ["ignore", fd, "inherit"] : [fd, "ignore", "ignore"],
      );
    } finally {
      fs.closeSync(fd);
    }
  }
  async function tables(schema) {
    // Moving tables between schemas cannot safely recreate these relationships.
    const unsupported = await sql(`
      SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='${schema}' AND (TABLE_TYPE!='BASE TABLE' OR COALESCE(ENGINE,'')!='InnoDB'))
      + (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='${schema}')
      + (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='${schema}')
      + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA='${schema}')
      + (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='${schema}' OR UNIQUE_CONSTRAINT_SCHEMA='${schema}')`);
    if (unsupported !== "0")
      throw Error(
        "Snapshots support ordinary InnoDB tables without foreign keys, views, triggers, events or routines. Use a full MariaDB export for this database.",
      );
    const output = await sql(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='" +
        schema +
        "' ORDER BY BINARY TABLE_NAME",
    );
    const names = output ? output.split("\n") : [];
    if (names.some((name) => !/^[a-zA-Z0-9_$-]{1,64}$/.test(name)))
      throw Error("Unsupported table name. Use a full MariaDB export.");
    return names;
  }
  const dump = (schema, filename) =>
    stream(
      filename,
      true,
      'mariadb-dump --no-defaults --protocol=socket -uroot --quick --single-transaction --skip-comments --skip-dump-date --skip-triggers --hex-blob --order-by-primary -- "$1"',
      [schema],
    );
  async function save(name, names) {
    if (!names.length) throw Error("Cannot save an empty database.");
    if (fs.existsSync(path.join(dir, name)))
      throw Error("Snapshot already exists. Choose another name.");
    const tmp = fs.mkdtempSync(path.join(dir, ".saving-"));
    try {
      const data = path.join(tmp, "data.sql");
      await dump(db, data);
      const bytes = fs.statSync(data).size;
      if (!bytes) throw Error("MariaDB returned an empty dump.");
      const result = {
        format: 1,
        name,
        project: info.project,
        database: db,
        created: new Date().toISOString(),
        bytes,
        tables: names,
        sha256: await digest(data),
      };
      fs.writeFileSync(
        path.join(tmp, "snapshot.json"),
        JSON.stringify(result, null, 2) + "\n",
        { mode: 0o600 },
      );
      fs.renameSync(tmp, path.join(dir, name));
      return result;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  function read(name) {
    if (!fs.existsSync(manifest(name)))
      throw Error("Snapshot " + name + " does not exist in this project.");
    const meta = JSON.parse(fs.readFileSync(manifest(name), "utf8"));
    if (
      meta.format !== 1 ||
      meta.name !== name ||
      meta.project !== info.project ||
      meta.database !== db ||
      !Array.isArray(meta.tables) ||
      !meta.tables.length
    )
      throw Error("Snapshot metadata does not match the project and database.");
    return meta;
  }

  async function check(schema, expected) {
    if (JSON.stringify(await tables(schema)) !== JSON.stringify(expected))
      throw Error("Snapshot table inventory mismatch.");
    await call(
      'mariadb-check --no-defaults --protocol=socket -uroot --check --silent -- "$1"',
      [schema],
    );
  }
  async function verify(meta, stage) {
    // Give the restore client access only to this new schema. The short-lived
    // user's password stays inside the DB container and out of the dump.
    try {
      await stream(
        file(meta.name),
        false,
        `
      user="$1"
      pass=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \\n')
      admin() { printf '%s\\n' "$1" | ${client}; }
      admin "CREATE USER '$user'@'localhost' IDENTIFIED BY '$pass'"
      trap 'admin "DROP USER IF EXISTS $user@localhost"' EXIT
      admin "GRANT SELECT, INSERT, CREATE, DROP, ALTER, LOCK TABLES, INDEX ON $user.* TO '$user'@'localhost'"
      MYSQL_PWD="$pass" mariadb --no-defaults --protocol=socket --binary-mode --local-infile=0 -u"$user" -- "$user"
    `,
        [stage],
      );
    } catch (error) {
      // MariaDB prints the failing statement on stderr. It can contain private data.
      throw Object.assign(
        Error(
          "Trial import failed. Check the SQL dump and MariaDB version. The live database was left alone.",
          { cause: error },
        ),
        { exitCode: error.exitCode },
      );
    }
    await check(stage, meta.tables);
    const tmp = path.join(dir, ".verify-" + id());
    try {
      await dump(stage, tmp);
      if ((await digest(tmp)) !== meta.sha256)
        throw Error(
          "The restored database does not reproduce the snapshot. No tables were switched.",
        );
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  function move(from, to, names) {
    return names.map(
      (name) =>
        quote(from) +
        "." +
        quote(name) +
        " TO " +
        quote(to) +
        "." +
        quote(name),
    );
  }
  async function swap(a, b) {
    // One multisite RENAME can exceed Linux's per-argument limit. Feed the
    // entire statement to the client on stdin so the swap stays atomic.
    const input = path.join(dir, ".busy", "rename.sql");
    try {
      fs.writeFileSync(
        input,
        "RENAME TABLE " + [...a, ...b].join(", ") + ";\n",
        {
          flag: "wx",
          mode: 0o600,
        },
      );
      await stream(input, false, client + " --binary-mode --local-infile=0");
    } finally {
      fs.rmSync(input, { force: true });
    }
  }
  async function restore(meta, stage) {
    const current = await tables(db);
    const backup = current.length
      ? await save("before-" + id(), current)
      : undefined;
    const previous = "cwprior" + id();
    await sql("CREATE DATABASE " + previous);
    // A lost connection can leave the result of RENAME unknown. Preserve
    // the recovery schema in that case, even if it might still be empty.
    let keep = true;
    try {
      await swap(move(db, previous, current), move(stage, db, meta.tables));
      try {
        await check(db, meta.tables);
        keep = false;
      } catch (error) {
        try {
          await swap(move(db, stage, meta.tables), move(previous, db, current));
          keep = false;
        } catch (rollback) {
          keep = true;
          throw Error(
            "Restore checks and rollback failed. Previous tables remain in " +
              previous +
              ". Safety snapshot " +
              (backup?.name ?? "(empty database)") +
              ".",
            { cause: rollback },
          );
        }
        throw Error("Restore checks failed. Reinstated the original tables.", {
          cause: error,
        });
      }
      return { restored: meta.name, verified: true, backup: backup?.name };
    } catch (error) {
      if (keep)
        error.message +=
          " Inspect recovery schema " + previous + " before retrying.";
      throw error;
    } finally {
      if (!keep) await sql("DROP DATABASE " + previous);
    }
  }

  return async function run(action, name, confirm) {
    if (action === "restore" && confirm !== "--yes")
      throw Error(
        "Restore replaces the site's database. Pause writes and pass --yes to continue.",
      );
    if (
      !/^[A-Za-z0-9_-]{1,64}$/.test(db) ||
      /^(mysql|sys|information_schema|performance_schema)$/i.test(db) ||
      !["mysql", "mysql:3306"].includes(runtime.DB_HOST)
    )
      throw Error(
        "Snapshots require a local application database on the bundled mysql service.",
      );
    const relative = path.relative(
      path.join(info.wordpress, info.documentRoot),
      dir,
    );
    if (
      !relative ||
      (!path.isAbsolute(relative) &&
        relative !== ".." &&
        !relative.startsWith(".." + path.sep))
    )
      throw Error(
        "Move CLOAKWP_STATE_DIR outside the public document root before using snapshots.",
      );
    if (action === "list") {
      if (!fs.existsSync(dir)) return [];
      return fs.readdirSync(dir).filter(validName).sort().map(read);
    }
    const meta = action === "save" ? null : read(name);
    if (
      meta &&
      (fs.statSync(file(name)).size !== meta.bytes ||
        (await digest(file(name))) !== meta.sha256)
    )
      throw Error("Snapshot checksum mismatch. No database changes made.");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lock = path.join(dir, ".busy");
    try {
      fs.mkdirSync(lock);
    } catch (error) {
      if (error.code === "EEXIST")
        throw Error(
          "Snapshot operation in progress. If interrupted, inspect " +
            lock +
            " before removing the lock.",
        );
      throw error;
    }
    try {
      const actual = await call(
        'test "$MYSQL_DATABASE" = "$1" && ' +
          client +
          ' --database="$1" -e "SELECT DATABASE()"',
        [db],
        undefined,
        true,
      );
      if (actual !== db)
        throw Error(
          "The running MariaDB database does not match this project.",
        );
      const version = await sql("SELECT VERSION()");
      const parts = version.match(/^(\d+)\.(\d+)\.(\d+).*MariaDB/i);
      if (!parts || +parts[1] < 10 || (+parts[1] === 10 && +parts[2] < 7))
        throw Error(
          "Snapshots require MariaDB 10.7 or newer for atomic table renames.",
        );
      if (!meta) return await save(name, await tables(db));
      const stage = "cwstage" + id();
      await sql("CREATE DATABASE " + stage);
      try {
        await verify(meta, stage);
        if (action === "verify") return { verified: true, name };
        return await restore(meta, stage);
      } finally {
        await sql("DROP DATABASE " + stage);
      }
    } finally {
      fs.rmdirSync(lock);
    }
  };
}
module.exports = { snapshots, snapshotPlan, digest };
