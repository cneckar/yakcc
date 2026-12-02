// constants.cpp's codes: SQLite's result codes (sqlite3.h's values) by name.
const CODES = new Map([
  [0, "SQLITE_OK"],
  [1, "SQLITE_ERROR"],
  [2, "SQLITE_INTERNAL"],
  [3, "SQLITE_PERM"],
  [4, "SQLITE_ABORT"],
  [5, "SQLITE_BUSY"],
  [6, "SQLITE_LOCKED"],
  [7, "SQLITE_NOMEM"],
  [8, "SQLITE_READONLY"],
  [9, "SQLITE_INTERRUPT"],
  [10, "SQLITE_IOERR"],
  [11, "SQLITE_CORRUPT"],
  [12, "SQLITE_NOTFOUND"],
  [13, "SQLITE_FULL"],
  [14, "SQLITE_CANTOPEN"],
  [15, "SQLITE_PROTOCOL"],
  [16, "SQLITE_EMPTY"],
  [17, "SQLITE_SCHEMA"],
  [18, "SQLITE_TOOBIG"],
  [19, "SQLITE_CONSTRAINT"],
  [20, "SQLITE_MISMATCH"],
  [21, "SQLITE_MISUSE"],
  [22, "SQLITE_NOLFS"],
  [23, "SQLITE_AUTH"],
  [24, "SQLITE_FORMAT"],
  [25, "SQLITE_RANGE"],
  [26, "SQLITE_NOTADB"],
  [27, "SQLITE_NOTICE"],
  [28, "SQLITE_WARNING"],
  [100, "SQLITE_ROW"],
  [101, "SQLITE_DONE"],
  [257, "SQLITE_ERROR_MISSING_COLLSEQ"],
  [513, "SQLITE_ERROR_RETRY"],
  [769, "SQLITE_ERROR_SNAPSHOT"],
  [266, "SQLITE_IOERR_READ"],
  [522, "SQLITE_IOERR_SHORT_READ"],
  [778, "SQLITE_IOERR_WRITE"],
  [1034, "SQLITE_IOERR_FSYNC"],
  [1290, "SQLITE_IOERR_DIR_FSYNC"],
  [1546, "SQLITE_IOERR_TRUNCATE"],
  [1802, "SQLITE_IOERR_FSTAT"],
  [2058, "SQLITE_IOERR_UNLOCK"],
  [2314, "SQLITE_IOERR_RDLOCK"],
  [2570, "SQLITE_IOERR_DELETE"],
  [2826, "SQLITE_IOERR_BLOCKED"],
  [3082, "SQLITE_IOERR_NOMEM"],
  [3338, "SQLITE_IOERR_ACCESS"],
  [3594, "SQLITE_IOERR_CHECKRESERVEDLOCK"],
  [3850, "SQLITE_IOERR_LOCK"],
  [4106, "SQLITE_IOERR_CLOSE"],
  [4362, "SQLITE_IOERR_DIR_CLOSE"],
  [4618, "SQLITE_IOERR_SHMOPEN"],
  [4874, "SQLITE_IOERR_SHMSIZE"],
  [5130, "SQLITE_IOERR_SHMLOCK"],
  [5386, "SQLITE_IOERR_SHMMAP"],
  [5642, "SQLITE_IOERR_SEEK"],
  [5898, "SQLITE_IOERR_DELETE_NOENT"],
  [6154, "SQLITE_IOERR_MMAP"],
  [6410, "SQLITE_IOERR_GETTEMPPATH"],
  [6666, "SQLITE_IOERR_CONVPATH"],
  [6922, "SQLITE_IOERR_VNODE"],
  [7178, "SQLITE_IOERR_AUTH"],
  [7434, "SQLITE_IOERR_BEGIN_ATOMIC"],
  [7690, "SQLITE_IOERR_COMMIT_ATOMIC"],
  [7946, "SQLITE_IOERR_ROLLBACK_ATOMIC"],
  [8202, "SQLITE_IOERR_DATA"],
  [8458, "SQLITE_IOERR_CORRUPTFS"],
  [8714, "SQLITE_IOERR_IN_PAGE"],
  [262, "SQLITE_LOCKED_SHAREDCACHE"],
  [518, "SQLITE_LOCKED_VTAB"],
  [261, "SQLITE_BUSY_RECOVERY"],
  [517, "SQLITE_BUSY_SNAPSHOT"],
  [270, "SQLITE_CANTOPEN_NOTEMPDIR"],
  [526, "SQLITE_CANTOPEN_ISDIR"],
  [782, "SQLITE_CANTOPEN_FULLPATH"],
  [1038, "SQLITE_CANTOPEN_CONVPATH"],
  [1294, "SQLITE_CANTOPEN_DIRTYWAL"],
  [1550, "SQLITE_CANTOPEN_SYMLINK"],
  [267, "SQLITE_CORRUPT_VTAB"],
  [523, "SQLITE_CORRUPT_SEQUENCE"],
  [779, "SQLITE_CORRUPT_INDEX"],
  [264, "SQLITE_READONLY_RECOVERY"],
  [520, "SQLITE_READONLY_CANTLOCK"],
  [776, "SQLITE_READONLY_ROLLBACK"],
  [1032, "SQLITE_READONLY_DBMOVED"],
  [1288, "SQLITE_READONLY_CANTINIT"],
  [1544, "SQLITE_READONLY_DIRECTORY"],
  [516, "SQLITE_ABORT_ROLLBACK"],
  [275, "SQLITE_CONSTRAINT_CHECK"],
  [531, "SQLITE_CONSTRAINT_COMMITHOOK"],
  [787, "SQLITE_CONSTRAINT_FOREIGNKEY"],
  [1043, "SQLITE_CONSTRAINT_FUNCTION"],
  [1299, "SQLITE_CONSTRAINT_NOTNULL"],
  [1555, "SQLITE_CONSTRAINT_PRIMARYKEY"],
  [1811, "SQLITE_CONSTRAINT_TRIGGER"],
  [2067, "SQLITE_CONSTRAINT_UNIQUE"],
  [2323, "SQLITE_CONSTRAINT_VTAB"],
  [2579, "SQLITE_CONSTRAINT_ROWID"],
  [2835, "SQLITE_CONSTRAINT_PINNED"],
  [3091, "SQLITE_CONSTRAINT_DATATYPE"],
  [283, "SQLITE_NOTICE_RECOVER_WAL"],
  [539, "SQLITE_NOTICE_RECOVER_ROLLBACK"],
  [795, "SQLITE_NOTICE_RBU"],
  [284, "SQLITE_WARNING_AUTOINDEX"],
  [279, "SQLITE_AUTH_USER"],
  [256, "SQLITE_OK_LOAD_PERMANENTLY"],
  [512, "SQLITE_OK_SYMLINK"],
]);
const OK = 0;
const ROW = 100;
const DONE = 101;
const TOOBIG = 18;
const RANGE = 25;
const NOMEM = 7;
const OPEN_READONLY = 0x1;
const OPEN_READWRITE = 0x2;
const OPEN_CREATE = 0x4;
const PREPARE_PERSISTENT = 0x1;
const LIMIT_LENGTH = 0;
const LIMIT_SQL_LENGTH = 1;
const DBCONFIG_ENABLE_LOAD_EXTENSION = 1005;
const DBCONFIG_DEFENSIVE = 1010;
const TRANSIENT = -1;
// Database::MAX_BUFFER_SIZE and MAX_STRING_SIZE: Node's Buffer kMaxLength and V8's String kMaxLength,
// each at most INT_MAX.
const MAX_BUFFER_SIZE = 2147483647;
const MAX_STRING_SIZE = 536870888;
const FLAT = 0;
const PLUCK = 1;
const EXPAND = 2;
const RAW = 3;

module.exports = function createAddon(C) {
  let SqliteError = Error;
  const throwSqliteError = (message, code) => {
    throw new SqliteError(message, CODES.get(code) ?? `UNKNOWN_SQLITE_ERROR_${code}`);
  };
  const utf8 = (s) => Buffer.from(String(s), "utf8");
  /** Bytes copied into C's memory, NUL after them; their address. */
  const place = (bytes) => {
    const p = C.alloc(bytes.length + 1, 1);
    for (let i = 0; i < bytes.length; i++) C.store8(p + i, bytes[i]);
    C.store8(p + bytes.length, 0);
    return p;
  };
  const bytesAt = (p, n) => {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = C.load8(p + i);
    return b;
  };
  /** A C string's text (UTF-8), or null for NULL. */
  const cstring = (p) => {
    if (p === 0) return null;
    let n = 0;
    while (C.load8(p + n) !== 0) n++;
    return bytesAt(p, n).toString("utf8");
  };
  const pointerOut = () => C.alloc(8, 8);
  const pointerAt = (pp) => Number(C.load64(pp));
  const isSkipped = (c) => c === 32 || c === 59 || (c >= 9 && c <= 13);
  const typeError = (message) => {
    throw new TypeError(message);
  };
  const rangeError = (message) => {
    throw new RangeError(message);
  };

  // --- the database's state (Database's fields) ---
  const states = new WeakMap();
  const stateOf = (db) => {
    const s = states.get(db);
    if (s === undefined) typeError("Illegal invocation");
    return s;
  };
  const requireOpen = (s) => s.open || typeError("The database connection is not open");
  const requireNotBusy = (s) =>
    !s.busy || typeError("This database connection is busy executing a query");
  const requireNoIterators = (s) =>
    s.iterators === 0 || typeError("This database connection is busy executing a query");
  const requireNoIteratorsUnlessUnsafe = (s) => s.unsafeMode || requireNoIterators(s);
  const throwDatabaseError = (s) => {
    if (s.wasJsError) {
      s.wasJsError = false;
      return;
    }
    throwSqliteError(cstring(C.sqlite3_errmsg(s.handle)), C.sqlite3_extended_errcode(s.handle));
  };
  /** Database::Log: the statement's SQL to the logger; true when it threw (the error rethrown). */
  const log = (s, handle) => {
    if (s.logger === null) return;
    const expanded = C.sqlite3_expanded_sql(handle);
    const sql = cstring(expanded !== 0 ? expanded : C.sqlite3_sql(handle));
    if (expanded !== 0) C.sqlite3_free(expanded);
    s.logger(sql);
  };
  const frozen = (obj, key, value) =>
    Object.defineProperty(obj, key, {
      value,
      writable: false,
      configurable: false,
      enumerable: true,
    });

  // --- values (util/data.cpp) ---
  const columnValue = (handle, i, safeInts) => {
    switch (C.sqlite3_column_type(handle, i)) {
      case 1:
        if (safeInts) return BigInt.asIntN(64, BigInt(C.sqlite3_column_int64(handle, i)));
        return C.sqlite3_column_double(handle, i);
      case 2:
        return C.sqlite3_column_double(handle, i);
      case 3: {
        const p = C.sqlite3_column_text(handle, i);
        return bytesAt(p, C.sqlite3_column_bytes(handle, i)).toString("utf8");
      }
      case 4: {
        const p = C.sqlite3_column_blob(handle, i);
        return bytesAt(p, C.sqlite3_column_bytes(handle, i));
      }
      default:
        return null;
    }
  };
  const rowOf = (handle, safeInts, mode) => {
    const n = C.sqlite3_column_count(handle);
    if (mode === PLUCK) return columnValue(handle, 0, safeInts);
    if (mode === RAW) {
      const row = [];
      for (let i = 0; i < n; i++) row.push(columnValue(handle, i, safeInts));
      return row;
    }
    const row = {};
    for (let i = 0; i < n; i++) {
      const name = cstring(C.sqlite3_column_name(handle, i));
      const value = columnValue(handle, i, safeInts);
      if (mode === EXPAND) {
        const table = cstring(C.sqlite3_column_table_name(handle, i)) ?? "$";
        if (!Object.hasOwn(row, table)) row[table] = {};
        row[table][name] = value;
      } else row[name] = value;
    }
    return row;
  };
  /** Data::BindValueFromJS: SQLite's status, or -1 for a value of no SQLite type. */
  const bindValue = (handle, index, value) => {
    if (typeof value === "number") return C.sqlite3_bind_double(handle, index, value);
    if (typeof value === "bigint") {
      if (BigInt.asIntN(64, value) !== value) return TOOBIG;
      return C.sqlite3_bind_int64(handle, index, value);
    }
    if (typeof value === "string") {
      const b = utf8(value);
      const p = place(b);
      try {
        return C.sqlite3_bind_text(handle, index, p, b.length, TRANSIENT);
      } finally {
        C.free(p);
      }
    }
    if (ArrayBuffer.isView(value)) {
      const b = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const p = place(b);
      try {
        return C.sqlite3_bind_blob(handle, index, p, b.length, TRANSIENT);
      } finally {
        C.free(p);
      }
    }
    if (value === null || value === undefined) return C.sqlite3_bind_null(handle, index);
    return -1;
  };

  // --- binding parameters (util/binder.cpp) ---
  const bindMapOf = (stmt) => {
    if (stmt.bindMap === undefined) {
      stmt.bindMap = [];
      const count = C.sqlite3_bind_parameter_count(stmt.handle);
      for (let i = 1; i <= count; i++) {
        const name = cstring(C.sqlite3_bind_parameter_name(stmt.handle, i));
        if (name !== null) stmt.bindMap.push([name.slice(1), i]);
      }
    }
    return stmt.bindMap;
  };
  const bind = (stmt, args) => {
    const handle = stmt.handle;
    const paramCount = C.sqlite3_bind_parameter_count(handle);
    let anon = 0;
    const nextAnon = () => {
      while (C.sqlite3_bind_parameter_name(handle, ++anon) !== 0) {}
      return anon;
    };
    const one = (value, index) => {
      const status = bindValue(handle, index, value);
      if (status === OK) return;
      if (status === -1)
        typeError("SQLite3 can only bind numbers, strings, bigints, buffers, and null");
      if (status === TOOBIG) rangeError("The bound string, buffer, or bigint is too big");
      if (status === RANGE) rangeError("Too many parameter values were provided");
      if (status === NOMEM) throw new Error("Out of memory");
      throw new Error("An unexpected error occured while trying to bind parameters");
    };
    let count = 0;
    let boundObject = false;
    for (const arg of args) {
      if (Array.isArray(arg)) {
        for (const v of arg) one(v, nextAnon());
        count += arg.length;
        continue;
      }
      if (arg !== null && typeof arg === "object" && !ArrayBuffer.isView(arg)) {
        const proto = Object.getPrototypeOf(arg);
        if (proto === Object.prototype || proto === null) {
          if (boundObject)
            typeError("You cannot specify named parameters in two different objects");
          boundObject = true;
          for (const [name, index] of bindMapOf(stmt)) {
            if (!Object.hasOwn(arg, name)) rangeError(`Missing named parameter "${name}"`);
            one(arg[name], index);
          }
          count += bindMapOf(stmt).length;
          continue;
        }
        if (bindMapOf(stmt).length > 0)
          typeError("Named parameters can only be passed within plain objects");
      }
      one(arg, nextAnon());
      count += 1;
    }
    if (count < paramCount) {
      if (!boundObject && bindMapOf(stmt).length > 0) typeError("Missing named parameters");
      rangeError("Too few parameter values were provided");
    }
    if (count > paramCount) rangeError("Too many parameter values were provided");
  };
  const tryBind = (stmt, args) => {
    try {
      bind(stmt, args);
    } catch (e) {
      C.sqlite3_clear_bindings(stmt.handle);
      throw e;
    }
  };

  // --- Statement (objects/statement.cpp) ---
  const statements = new WeakMap();
  const stmtOf = (o) => {
    const s = statements.get(o);
    if (s === undefined) typeError("Illegal invocation");
    return s;
  };
  let privileged = null;
  /** STATEMENT_START: the checks, the arguments bound (or none after bind()), the database busy. */
  const start = (stmt, args, returnsDataCheck, mutates) => {
    if (returnsDataCheck && !stmt.returnsData)
      typeError("This statement does not return data. Use run() instead");
    const s = stmt.db;
    requireOpen(s);
    requireNotBusy(s);
    if (stmt.locked) typeError("This statement is busy executing a query");
    if (mutates) requireNoIteratorsUnlessUnsafe(s);
    if (!stmt.bound) tryBind(stmt, args);
    else if (args.length > 0) typeError("This statement already has bound parameters");
    s.busy = true;
    try {
      log(s, stmt.handle);
    } catch (e) {
      s.busy = false;
      if (!stmt.bound) C.sqlite3_clear_bindings(stmt.handle);
      throw e;
    }
  };
  const finish = (stmt) => {
    stmt.db.busy = false;
    if (!stmt.bound) C.sqlite3_clear_bindings(stmt.handle);
  };
  const fail = (stmt) => {
    finish(stmt);
    throwDatabaseError(stmt.db);
  };
  class Statement {
    constructor() {
      if (privileged === null)
        typeError("Statements can only be constructed by the db.prepare() method");
      const [dbObject, source, database, pragmaMode] = privileged;
      const s = stateOf(dbObject);
      requireOpen(s);
      requireNotBusy(s);
      if (pragmaMode) requireNoIteratorsUnlessUnsafe(s);
      const sql = utf8(source);
      const p = place(sql);
      const pp = pointerOut();
      const tailp = pointerOut();
      try {
        if (
          C.sqlite3_prepare_v3(
            s.handle,
            p,
            sql.length + 1,
            pragmaMode ? 0 : PREPARE_PERSISTENT,
            pp,
            tailp,
          ) !== OK
        )
          throwDatabaseError(s);
        const handle = pointerAt(pp);
        if (handle === 0) rangeError("The supplied SQL string contains no statements");
        // What follows the statement: blanks and comments only.
        let t = pointerAt(tailp) - p;
        while (t < sql.length) {
          const c = sql[t];
          if (isSkipped(c)) t++;
          else if (c === 47 && sql[t + 1] === 42) {
            t += 2;
            while (t < sql.length && !(sql[t] === 42 && sql[t + 1] === 47)) t++;
            t += 2;
          } else if (c === 45 && sql[t + 1] === 45) {
            t += 2;
            while (t < sql.length && sql[t] !== 10) t++;
            t++;
          } else {
            C.sqlite3_finalize(handle);
            rangeError("The supplied SQL string contains more than one statement");
          }
        }
        const returnsData = C.sqlite3_column_count(handle) >= 1 || pragmaMode;
        const stmt = {
          db: s,
          handle,
          alive: true,
          locked: false,
          bound: false,
          bindMap: undefined,
          safeInts: s.safeInts,
          mode: FLAT,
          returnsData,
        };
        statements.set(this, stmt);
        s.statements.add(stmt);
        frozen(this, "reader", returnsData);
        frozen(this, "readonly", C.sqlite3_stmt_readonly(handle) !== 0);
        frozen(this, "source", source);
        frozen(this, "database", database);
      } finally {
        C.free(p);
        C.free(pp);
        C.free(tailp);
      }
    }
    run(...args) {
      const stmt = stmtOf(this);
      start(stmt, args, false, true);
      const db = stmt.db.handle;
      const before = C.sqlite3_total_changes(db);
      C.sqlite3_step(stmt.handle);
      if (C.sqlite3_reset(stmt.handle) !== OK) fail(stmt);
      const changes = C.sqlite3_total_changes(db) === before ? 0 : C.sqlite3_changes(db);
      const id = BigInt.asIntN(64, BigInt(C.sqlite3_last_insert_rowid(db)));
      finish(stmt);
      return { changes, lastInsertRowid: stmt.safeInts ? id : Number(id) };
    }
    get(...args) {
      const stmt = stmtOf(this);
      start(stmt, args, true, false);
      const status = C.sqlite3_step(stmt.handle);
      if (status === ROW) {
        const row = rowOf(stmt.handle, stmt.safeInts, stmt.mode);
        C.sqlite3_reset(stmt.handle);
        finish(stmt);
        return row;
      }
      C.sqlite3_reset(stmt.handle);
      if (status === DONE) {
        finish(stmt);
        return undefined;
      }
      return fail(stmt);
    }
    all(...args) {
      const stmt = stmtOf(this);
      start(stmt, args, true, false);
      const rows = [];
      while (C.sqlite3_step(stmt.handle) === ROW)
        rows.push(rowOf(stmt.handle, stmt.safeInts, stmt.mode));
      if (C.sqlite3_reset(stmt.handle) !== OK) return fail(stmt);
      finish(stmt);
      return rows;
    }
    iterate(...args) {
      privileged = [this, args];
      try {
        return new StatementIterator();
      } finally {
        privileged = null;
      }
    }
    bind(...args) {
      const stmt = stmtOf(this);
      if (stmt.bound) typeError("The bind() method can only be invoked once per statement object");
      requireOpen(stmt.db);
      requireNotBusy(stmt.db);
      if (stmt.locked) typeError("This statement is busy executing a query");
      tryBind(stmt, args);
      stmt.bound = true;
      return this;
    }
    pluck(...args) {
      return this.#mode("pluck", PLUCK, args);
    }
    expand(...args) {
      return this.#mode("expand", EXPAND, args);
    }
    raw(...args) {
      return this.#mode("raw", RAW, args);
    }
    #mode(name, mode, args) {
      const stmt = stmtOf(this);
      if (!stmt.returnsData)
        typeError(`The ${name}() method is only for statements that return data`);
      requireNotBusy(stmt.db);
      if (stmt.locked) typeError("This statement is busy executing a query");
      let use = true;
      if (args.length !== 0) {
        if (typeof args[0] !== "boolean") typeError("Expected first argument to be a boolean");
        use = args[0];
      }
      stmt.mode = use ? mode : stmt.mode === mode ? FLAT : stmt.mode;
      return this;
    }
    safeIntegers(...args) {
      const stmt = stmtOf(this);
      requireNotBusy(stmt.db);
      if (stmt.locked) typeError("This statement is busy executing a query");
      if (args.length === 0) stmt.safeInts = true;
      else {
        if (typeof args[0] !== "boolean") typeError("Expected first argument to be a boolean");
        stmt.safeInts = args[0];
      }
      return this;
    }
    columns() {
      const stmt = stmtOf(this);
      if (!stmt.returnsData)
        typeError("The columns() method is only for statements that return data");
      requireOpen(stmt.db);
      requireNotBusy(stmt.db);
      const h = stmt.handle;
      const out = [];
      const n = C.sqlite3_column_count(h);
      for (let i = 0; i < n; i++)
        out.push({
          name: cstring(C.sqlite3_column_name(h, i)),
          column: cstring(C.sqlite3_column_origin_name(h, i)),
          table: cstring(C.sqlite3_column_table_name(h, i)),
          database: cstring(C.sqlite3_column_database_name(h, i)),
          type: cstring(C.sqlite3_column_decltype(h, i)),
        });
      return out;
    }
    get busy() {
      const stmt = stmtOf(this);
      return stmt.alive && stmt.locked;
    }
  }

  // --- StatementIterator (objects/statement-iterator.cpp) ---
  const iterators = new WeakMap();
  class StatementIterator {
    constructor() {
      if (privileged === null) typeError("Disabled constructor");
      const [statement, args] = privileged;
      const stmt = stmtOf(statement);
      if (!stmt.returnsData) typeError("This statement does not return data. Use run() instead");
      const s = stmt.db;
      requireOpen(s);
      requireNotBusy(s);
      if (stmt.locked) typeError("This statement is busy executing a query");
      if (s.iterators === 65535) rangeError("Too many active database iterators");
      const bound = stmt.bound;
      if (!bound) tryBind(stmt, args);
      else if (args.length > 0) typeError("This statement already has bound parameters");
      stmt.locked = true;
      s.iterators += 1;
      iterators.set(this, {
        stmt,
        bound,
        safeInts: stmt.safeInts,
        mode: stmt.mode,
        alive: true,
        logged: s.logger === null,
      });
      frozen(this, "statement", statement);
    }
    next() {
      const it = iterators.get(this);
      requireNotBusy(it.stmt.db);
      if (!it.alive) return { value: undefined, done: true };
      const s = it.stmt.db;
      s.busy = true;
      if (!it.logged) {
        it.logged = true;
        try {
          log(s, it.stmt.handle);
        } catch (e) {
          s.busy = false;
          this.#cleanup(it);
          throw e;
        }
      }
      const status = C.sqlite3_step(it.stmt.handle);
      s.busy = false;
      if (status === ROW)
        return { value: rowOf(it.stmt.handle, it.safeInts, it.mode), done: false };
      this.#cleanup(it);
      if (status === DONE) return { value: undefined, done: true };
      return throwDatabaseError(s);
    }
    return() {
      const it = iterators.get(this);
      requireNotBusy(it.stmt.db);
      if (it.alive) this.#cleanup(it);
      return { value: undefined, done: true };
    }
    #cleanup(it) {
      it.alive = false;
      it.stmt.locked = false;
      it.stmt.db.iterators -= 1;
      C.sqlite3_reset(it.stmt.handle);
      if (!it.bound) C.sqlite3_clear_bindings(it.stmt.handle);
    }
    [Symbol.iterator]() {
      return this;
    }
  }

  // --- Database (objects/database.cpp) ---
  const argument = (args, at, ordinal, check, what) => {
    if (args.length <= at || !check(args[at]))
      typeError(`Expected ${ordinal} argument to be ${what}`);
    return args[at];
  };
  const isString = (v) => typeof v === "string";
  const isBoolean = (v) => typeof v === "boolean";
  const isInt32 = (v) => typeof v === "number" && (v | 0) === v && !Object.is(v, -0);
  class Database {
    constructor(...args) {
      const filename = argument(args, 0, "first", isString, "a string");
      const filenameGiven = argument(args, 1, "second", isString, "a string");
      const inMemory = argument(args, 2, "third", isBoolean, "a boolean");
      const readonly = argument(args, 3, "fourth", isBoolean, "a boolean");
      const mustExist = argument(args, 4, "fifth", isBoolean, "a boolean");
      const timeout = argument(args, 5, "sixth", isInt32, "a 32-bit signed integer");
      if (args.length <= 6) typeError("Expected a seventh argument");
      if (args.length <= 7) typeError("Expected a eighth argument");
      const logger = args[6];
      const buffer = args[7];
      const mask = readonly
        ? OPEN_READONLY
        : mustExist
          ? OPEN_READWRITE
          : OPEN_READWRITE | OPEN_CREATE;
      const name = place(utf8(filename));
      const pp = pointerOut();
      const status = C.sqlite3_open_v2(name, pp, mask, 0);
      const handle = pointerAt(pp);
      C.free(name);
      C.free(pp);
      if (status !== OK) {
        const message = cstring(C.sqlite3_errmsg(handle));
        const code = C.sqlite3_extended_errcode(handle);
        C.sqlite3_close(handle);
        throwSqliteError(message, code);
      }
      C.sqlite3_extended_result_codes(handle, 1);
      C.sqlite3_busy_timeout(handle, timeout);
      C.sqlite3_limit(handle, LIMIT_LENGTH, Math.min(MAX_BUFFER_SIZE, MAX_STRING_SIZE));
      C.sqlite3_limit(handle, LIMIT_SQL_LENGTH, MAX_STRING_SIZE);
      C.yk_bsq_db_config(handle, DBCONFIG_ENABLE_LOAD_EXTENSION, 1);
      C.yk_bsq_db_config(handle, DBCONFIG_DEFENSIVE, 1);
      if (ArrayBuffer.isView(buffer)) {
        const b = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const data = C.sqlite3_malloc64(BigInt(b.length));
        for (let i = 0; i < b.length; i++) C.store8(data + i, b[i]);
        const main = place(utf8("main"));
        // SQLITE_DESERIALIZE_FREEONCLOSE | RESIZEABLE (and READONLY).
        const flags = 1 | 2 | (readonly ? 4 : 0);
        const st = C.sqlite3_deserialize(
          handle,
          main,
          data,
          BigInt(b.length),
          BigInt(b.length),
          flags,
        );
        C.free(main);
        if (st !== OK) {
          const message =
            st === 1 ? "unable to deserialize database" : cstring(C.sqlite3_errstr(st));
          C.sqlite3_close(handle);
          throwSqliteError(message, st);
        }
      }
      states.set(this, {
        handle,
        open: true,
        busy: false,
        safeInts: false,
        unsafeMode: false,
        wasJsError: false,
        logger: typeof logger === "function" ? logger : null,
        iterators: 0,
        statements: new Set(),
      });
      frozen(this, "memory", inMemory);
      frozen(this, "readonly", readonly);
      frozen(this, "name", filenameGiven);
    }
    prepare(...args) {
      argument(args, 0, "first", isString, "a string");
      argument(
        args,
        1,
        "second",
        (v) => v !== null && (typeof v === "object" || typeof v === "function"),
        "an object",
      );
      argument(args, 2, "third", isBoolean, "a boolean");
      privileged = [this, args[0], args[1], args[2]];
      try {
        return new Statement();
      } finally {
        privileged = null;
      }
    }
    exec(...args) {
      const s = stateOf(this);
      const source = argument(args, 0, "first", isString, "a string");
      requireOpen(s);
      requireNotBusy(s);
      requireNoIteratorsUnlessUnsafe(s);
      s.busy = true;
      const sql = utf8(source);
      const base = place(sql);
      const pp = pointerOut();
      const tailp = pointerOut();
      let status = OK;
      let jsError;
      try {
        let at = base;
        for (;;) {
          while (isSkipped(C.load8(at))) at++;
          status = C.sqlite3_prepare_v2(s.handle, at, -1, pp, tailp);
          at = pointerAt(tailp);
          const handle = pointerAt(pp);
          if (handle === 0) break;
          if (s.logger !== null) {
            try {
              log(s, handle);
            } catch (e) {
              C.sqlite3_finalize(handle);
              jsError = { e };
              break;
            }
          }
          do status = C.sqlite3_step(handle);
          while (status === ROW);
          status = C.sqlite3_finalize(handle);
          if (status !== OK) break;
        }
      } finally {
        s.busy = false;
        C.free(base);
        C.free(pp);
        C.free(tailp);
      }
      if (jsError !== undefined) throw jsError.e;
      if (status !== OK) throwDatabaseError(s);
    }
    serialize(...args) {
      const s = stateOf(this);
      const attached = argument(args, 0, "first", isString, "a string");
      requireOpen(s);
      requireNotBusy(s);
      requireNoIterators(s);
      const name = place(utf8(attached));
      const lengthp = pointerOut();
      const data = C.sqlite3_serialize(s.handle, name, lengthp, 0);
      const length = Number(C.load64(lengthp));
      C.free(name);
      C.free(lengthp);
      if (data === 0 && length !== 0) throw new Error("Out of memory");
      const out = data === 0 ? Buffer.alloc(0) : bytesAt(data, Math.max(length, 0));
      if (data !== 0) C.sqlite3_free(data);
      return out;
    }
    loadExtension(...args) {
      const s = stateOf(this);
      const filename = argument(args, 0, "first", isString, "a string");
      if (args.length > 1) argument(args, 1, "second", isString, "a string");
      requireOpen(s);
      requireNotBusy(s);
      requireNoIterators(s);
      // An extension linked into the program (its init by name: C.extensions), else SQLite's own
      // loader (dlopen), which a native program has none to give.
      const init = C.extensions?.(filename, args[1]);
      if (init !== undefined) {
        const errp = pointerOut();
        const status = init(s.handle, errp);
        const err = pointerAt(errp);
        C.free(errp);
        if (status !== OK) {
          const message = cstring(err);
          if (err !== 0) C.sqlite3_free(err);
          throwSqliteError(message ?? "extension initialization failed", status);
        }
        return;
      }
      const file = place(utf8(filename));
      const entry = args.length > 1 ? place(utf8(args[1])) : 0;
      const errp = pointerOut();
      const status = C.sqlite3_load_extension(s.handle, file, entry, errp);
      const err = pointerAt(errp);
      C.free(file);
      if (entry !== 0) C.free(entry);
      C.free(errp);
      const message = cstring(err);
      if (err !== 0) C.sqlite3_free(err);
      if (status !== OK) throwSqliteError(message, status);
    }
    close() {
      const s = stateOf(this);
      if (s.open) {
        requireNotBusy(s);
        requireNoIterators(s);
        s.open = false;
        for (const stmt of s.statements)
          if (stmt.alive) {
            stmt.alive = false;
            C.sqlite3_finalize(stmt.handle);
          }
        s.statements.clear();
        C.sqlite3_close(s.handle);
      }
    }
    defaultSafeIntegers(...args) {
      const s = stateOf(this);
      if (args.length === 0) s.safeInts = true;
      else s.safeInts = argument(args, 0, "first", isBoolean, "a boolean");
    }
    unsafeMode(...args) {
      const s = stateOf(this);
      if (args.length === 0) s.unsafeMode = true;
      else s.unsafeMode = argument(args, 0, "first", isBoolean, "a boolean");
      C.yk_bsq_db_config(s.handle, DBCONFIG_DEFENSIVE, s.unsafeMode ? 0 : 1);
    }
    get open() {
      return stateOf(this).open;
    }
    get inTransaction() {
      const s = stateOf(this);
      return s.open && C.sqlite3_get_autocommit(s.handle) === 0;
    }
  }
  // Custom functions, aggregates, virtual tables and backups call JavaScript from C (a callback
  // through a function pointer): not given yet.
  for (const name of ["function", "aggregate", "table", "backup"])
    Database.prototype[name] = () => {
      const e = new Error(`Database.${name}() is not in the native runtime yet (#1361 P2)`);
      e.code = "ERR_NOT_SUPPORTED";
      throw e;
    };

  return {
    Database,
    Statement,
    StatementIterator,
    Backup: class Backup {
      constructor() {
        typeError("Disabled constructor");
      }
    },
    setErrorConstructor(...args) {
      if (args.length < 1 || typeof args[0] !== "function")
        typeError("Expected first argument to be a function");
      SqliteError = args[0];
    },
  };
};
