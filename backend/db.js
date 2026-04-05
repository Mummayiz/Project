import sqlite3 from "sqlite3";
import { open } from "sqlite";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const bundledDataDir = path.join(__dirname, "data");
const bundledDbPath = path.join(bundledDataDir, "app.db");
const isVercel = process.env.VERCEL === "1";
const dataDir = isVercel ? path.join("/tmp", "final-yr-proj-data") : bundledDataDir;
const dbPath = isVercel ? path.join(dataDir, "app.db") : bundledDbPath;

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

if (isVercel && fs.existsSync(bundledDbPath) && !fs.existsSync(dbPath)) {
  fs.copyFileSync(bundledDbPath, dbPath);
}

let dbPromise;

async function getDb() {
  if (!dbPromise) {
    dbPromise = open({
      filename: dbPath,
      driver: sqlite3.Database
    });
  }
  return dbPromise;
}

export async function initDb() {
  const db = await getDb();
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      role TEXT NOT NULL DEFAULT 'user'
    );
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      estimate_minutes INTEGER,
      actual_minutes INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS focus_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      minutes INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      content TEXT,
      mood INTEGER,
      word_count INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS habit_completions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      habit_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS finance_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  const columns = await db.all("PRAGMA table_info(users)");
  const hasRole = columns.some((col) => col.name === "role");
  if (!hasRole) {
    await db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  }

  const journalColumns = await db.all("PRAGMA table_info(journal_entries)");
  const hasJournalContent = journalColumns.some((col) => col.name === "content");
  if (!hasJournalContent) {
    await db.exec("ALTER TABLE journal_entries ADD COLUMN content TEXT");
  }

  // Normalize legacy task statuses if any exist
  await db.exec("UPDATE tasks SET status = 'completed' WHERE status = 'done'");
  await db.exec("UPDATE tasks SET status = 'pending' WHERE status = 'open'");
}

export async function addMessage(role, content, userId = null) {
  const db = await getDb();
  await db.run(
    "INSERT INTO messages (user_id, role, content, created_at) VALUES (?, ?, ?, ?)",
    [userId, role, content, new Date().toISOString()]
  );
}

export async function getRecentMessages(limit = 50) {
  const db = await getDb();
  const rows = await db.all(
    "SELECT role, content FROM messages ORDER BY id DESC LIMIT ?",
    [limit]
  );
  return rows.reverse();
}

export async function getRecentMessagesByUser(userId, limit = 50) {
  const db = await getDb();
  const rows = await db.all(
    "SELECT role, content FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?",
    [userId, limit]
  );
  return rows.reverse();
}

export async function getUserByIdentity(identity) {
  const db = await getDb();
  return db.get(
    "SELECT id, username, email, password_hash, role FROM users WHERE username = ? OR email = ?",
    [identity, identity]
  );
}

export async function getUserByEmail(email) {
  const db = await getDb();
  return db.get(
    "SELECT id, username, email, password_hash, role FROM users WHERE email = ?",
    [email]
  );
}

export async function getUserByUsername(username) {
  const db = await getDb();
  return db.get(
    "SELECT id, username, email, password_hash, role FROM users WHERE username = ?",
    [username]
  );
}

export async function getUserById(id) {
  const db = await getDb();
  return db.get(
    "SELECT id, username, email, password_hash, role FROM users WHERE id = ?",
    [id]
  );
}

export async function createUser({ username, email, password_hash, role = "user" }) {
  const db = await getDb();
  const result = await db.run(
    "INSERT INTO users (username, email, password_hash, created_at, role) VALUES (?, ?, ?, ?, ?)",
    [username, email, password_hash, new Date().toISOString(), role]
  );
  return result.lastID;
}

export async function getMessageStats(userId = null) {
  const db = await getDb();
  if (Number.isFinite(userId) && userId > 0) {
    const row = await db.get(
      `
      SELECT
        COUNT(id) AS total_messages,
        COUNT(DISTINCT date(created_at)) AS active_days
      FROM messages
      WHERE user_id = ?
      `,
      [userId]
    );
    return row || { total_messages: 0, active_days: 0 };
  }

  const row = await db.get(
    `
    SELECT
      COUNT(id) AS total_messages,
      COUNT(DISTINCT date(created_at)) AS active_days
    FROM messages
    `
  );
  return row || { total_messages: 0, active_days: 0 };
}

export async function getDailyMessageCounts(days = 7, userId = null) {
  const db = await getDb();
  const offset = `-${Math.max(days - 1, 0)} days`;
  if (Number.isFinite(userId) && userId > 0) {
    const rows = await db.all(
      `
      SELECT date(created_at) AS day, COUNT(*) AS count
      FROM messages
      WHERE date(created_at) >= date('now', ?)
        AND user_id = ?
      GROUP BY day
      ORDER BY day
      `,
      [offset, userId]
    );
    return rows;
  }

  const rows = await db.all(
    `
    SELECT date(created_at) AS day, COUNT(*) AS count
    FROM messages
    WHERE date(created_at) >= date('now', ?)
    GROUP BY day
    ORDER BY day
    `,
    [offset]
  );
  return rows;
}

export async function getDailyMessageCountsRange(startDate, endDate, userId = null) {
  const db = await getDb();
  if (Number.isFinite(userId) && userId > 0) {
    const rows = await db.all(
      `
      SELECT date(created_at) AS day, COUNT(*) AS count
      FROM messages
      WHERE date(created_at) >= date(?)
        AND date(created_at) <= date(?)
        AND user_id = ?
      GROUP BY day
      ORDER BY day
      `,
      [startDate, endDate, userId]
    );
    return rows;
  }

  const rows = await db.all(
    `
    SELECT date(created_at) AS day, COUNT(*) AS count
    FROM messages
    WHERE date(created_at) >= date(?)
      AND date(created_at) <= date(?)
    GROUP BY day
    ORDER BY day
    `,
    [startDate, endDate]
  );
  return rows;
}

export async function getUserCount(search = "") {
  const db = await getDb();
  const term = String(search || "").trim();
  if (!term) {
    const row = await db.get("SELECT COUNT(*) AS total FROM users");
    return row?.total || 0;
  }
  const like = `%${term}%`;
  const row = await db.get(
    "SELECT COUNT(*) AS total FROM users WHERE username LIKE ? OR email LIKE ?",
    [like, like]
  );
  return row?.total || 0;
}

export async function getMessageCount(userId = null) {
  const db = await getDb();
  if (Number.isFinite(userId) && userId > 0) {
    const row = await db.get(
      "SELECT COUNT(*) AS total FROM messages WHERE user_id = ?",
      [userId]
    );
    return row?.total || 0;
  }
  const row = await db.get("SELECT COUNT(*) AS total FROM messages");
  return row?.total || 0;
}

export async function getActiveUsersByDay(days = 7) {
  const db = await getDb();
  const offset = `-${Math.max(days - 1, 0)} days`;
  const rows = await db.all(
    `
    SELECT date(created_at) AS day, COUNT(DISTINCT user_id) AS count
    FROM messages
    WHERE user_id IS NOT NULL
      AND date(created_at) >= date('now', ?)
    GROUP BY day
    ORDER BY day
    `,
    [offset]
  );
  return rows;
}

export async function getActiveUsersByDayRange(startDate, endDate) {
  const db = await getDb();
  const rows = await db.all(
    `
    SELECT date(created_at) AS day, COUNT(DISTINCT user_id) AS count
    FROM messages
    WHERE user_id IS NOT NULL
      AND date(created_at) >= date(?)
      AND date(created_at) <= date(?)
    GROUP BY day
    ORDER BY day
    `,
    [startDate, endDate]
  );
  return rows;
}

export async function getTopUsers(
  limit = 20,
  offset = 0,
  search = "",
  minMessages = null,
  maxMessages = null,
  signupFrom = null,
  signupTo = null,
  lastFrom = null,
  lastTo = null,
  userId = null
) {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(limit, 200));
  const safeOffset = Math.max(0, offset);
  const term = String(search || "").trim();
  const like = `%${term}%`;
  const whereParts = [];
  const params = [];
  if (term) {
    whereParts.push("u.username LIKE ? OR u.email LIKE ?");
    params.push(like, like);
  }
  if (Number.isFinite(userId) && userId > 0) {
    whereParts.push("u.id = ?");
    params.push(userId);
  }
  if (signupFrom) {
    whereParts.push("date(u.created_at) >= date(?)");
    params.push(signupFrom);
  }
  if (signupTo) {
    whereParts.push("date(u.created_at) <= date(?)");
    params.push(signupTo);
  }
  const whereClause = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";
  const havingParts = [];
  if (Number.isFinite(minMessages)) {
    havingParts.push("COUNT(m.id) >= ?");
    params.push(minMessages);
  }
  if (Number.isFinite(maxMessages)) {
    havingParts.push("COUNT(m.id) <= ?");
    params.push(maxMessages);
  }
  if (lastFrom) {
    havingParts.push("MAX(m.created_at) >= ?");
    params.push(lastFrom);
  }
  if (lastTo) {
    havingParts.push("MAX(m.created_at) <= ?");
    params.push(lastTo);
  }
  const havingClause = havingParts.length ? `HAVING ${havingParts.join(" AND ")}` : "";
  const rows = await db.all(
    `
    SELECT
      u.id,
      u.username,
      u.email,
      u.created_at AS signup_date,
      COUNT(m.id) AS total_messages,
      COUNT(DISTINCT date(m.created_at)) AS active_days,
      MAX(m.created_at) AS last_message
    FROM users u
    LEFT JOIN messages m ON m.user_id = u.id
    ${whereClause}
    GROUP BY u.id
    ${havingClause}
    ORDER BY total_messages DESC, last_message DESC
    LIMIT ? OFFSET ?;
    `,
    [...params, safeLimit, safeOffset]
  );
  return rows;
}

export async function getUserCountFiltered(
  search = "",
  minMessages = null,
  maxMessages = null,
  signupFrom = null,
  signupTo = null,
  lastFrom = null,
  lastTo = null,
  userId = null
) {
  const db = await getDb();
  const term = String(search || "").trim();
  const like = `%${term}%`;
  const whereParts = [];
  const params = [];
  if (term) {
    whereParts.push("u.username LIKE ? OR u.email LIKE ?");
    params.push(like, like);
  }
  if (Number.isFinite(userId) && userId > 0) {
    whereParts.push("u.id = ?");
    params.push(userId);
  }
  if (signupFrom) {
    whereParts.push("date(u.created_at) >= date(?)");
    params.push(signupFrom);
  }
  if (signupTo) {
    whereParts.push("date(u.created_at) <= date(?)");
    params.push(signupTo);
  }
  const whereClause = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";
  const havingParts = [];
  if (Number.isFinite(minMessages)) {
    havingParts.push("COUNT(m.id) >= ?");
    params.push(minMessages);
  }
  if (Number.isFinite(maxMessages)) {
    havingParts.push("COUNT(m.id) <= ?");
    params.push(maxMessages);
  }
  if (lastFrom) {
    havingParts.push("MAX(m.created_at) >= ?");
    params.push(lastFrom);
  }
  if (lastTo) {
    havingParts.push("MAX(m.created_at) <= ?");
    params.push(lastTo);
  }
  const havingClause = havingParts.length ? `HAVING ${havingParts.join(" AND ")}` : "";
  const row = await db.get(
    `
    SELECT COUNT(*) AS total FROM (
      SELECT u.id
      FROM users u
      LEFT JOIN messages m ON m.user_id = u.id
      ${whereClause}
      GROUP BY u.id
      ${havingClause}
    ) sub;
    `,
    params
  );
  return row?.total || 0;
}

export async function getTasksByUser(userId) {
  const db = await getDb();
  return db.all(
    `
    SELECT id, title, status, priority, estimate_minutes, actual_minutes, created_at, completed_at
    FROM tasks
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC
    `,
    [userId]
  );
}

export async function createTask({
  userId,
  title,
  status = "pending",
  priority = "medium",
  estimateMinutes = null
}) {
  const db = await getDb();
  const normalizedStatus = String(status || "pending");
  const completedAt = normalizedStatus === "completed" ? new Date().toISOString() : null;
  const result = await db.run(
    `
    INSERT INTO tasks (user_id, title, status, priority, estimate_minutes, created_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    [
      userId,
      title,
      normalizedStatus,
      priority,
      estimateMinutes,
      new Date().toISOString(),
      completedAt
    ]
  );
  return result.lastID;
}

export async function updateTaskStatus(id, status) {
  const db = await getDb();
  const normalizedStatus = String(status || "pending");
  const completedAt = normalizedStatus === "completed" ? new Date().toISOString() : null;
  await db.run("UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?", [
    normalizedStatus,
    completedAt,
    id
  ]);
}

export async function getJournalEntriesByUser(userId) {
  const db = await getDb();
  return db.all(
    `
    SELECT id, content, mood, word_count, created_at
    FROM journal_entries
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC
    `,
    [userId]
  );
}

export async function createJournalEntry({ userId, content, mood = null }) {
  const db = await getDb();
  const safeContent = String(content || "").trim();
  const wordCount = safeContent ? safeContent.split(/\s+/).length : 0;
  const result = await db.run(
    `
    INSERT INTO journal_entries (user_id, content, mood, word_count, created_at)
    VALUES (?, ?, ?, ?, ?)
    `,
    [userId, safeContent, mood, wordCount, new Date().toISOString()]
  );
  return result.lastID;
}

export async function getFinanceExpensesByUser(userId) {
  const db = await getDb();
  return db.all(
    `
    SELECT id, amount, category, note, created_at
    FROM finance_expenses
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC
    `,
    [userId]
  );
}

export async function createFinanceExpense({ userId, amount, category, note = "" }) {
  const db = await getDb();
  const result = await db.run(
    `
    INSERT INTO finance_expenses (user_id, amount, category, note, created_at)
    VALUES (?, ?, ?, ?, ?)
    `,
    [userId, amount, category, note, new Date().toISOString()]
  );
  return result.lastID;
}

export async function getAdminAnalytics(
  days = 30,
  userId = null,
  startDate = null,
  endDate = null
) {
  const db = await getDb();
  const safeDays = Math.max(7, Math.min(days, 90));
  const offset = `-${safeDays - 1} days`;
  const userFilter = Number.isFinite(userId) && userId > 0 ? userId : null;
  const useRange = Boolean(startDate && endDate);
  const createdFilter = useRange
    ? "date(created_at) >= date(?) AND date(created_at) <= date(?)"
    : "date(created_at) >= date('now', ?)";
  const completedFilter = useRange
    ? "date(completed_at) >= date(?) AND date(completed_at) <= date(?)"
    : "date(completed_at) >= date('now', ?)";

  const [
    tasksCreated,
    tasksCompleted,
    avgCompletion,
    focusMinutes,
    journals,
    habitCompletions,
    priorityDistribution,
    completionBuckets,
    dailyActivity
  ] = await Promise.all([
    db.all(
      `
      SELECT date(created_at) AS day, COUNT(*) AS count
      FROM tasks
      WHERE ${createdFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT date(completed_at) AS day, COUNT(*) AS count
      FROM tasks
      WHERE completed_at IS NOT NULL
        AND ${completedFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT date(completed_at) AS day, AVG(actual_minutes) AS avg_minutes
      FROM tasks
      WHERE completed_at IS NOT NULL
        AND ${completedFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT date(created_at) AS day, SUM(minutes) AS total_minutes
      FROM focus_sessions
      WHERE ${createdFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT date(created_at) AS day, COUNT(*) AS count
      FROM journal_entries
      WHERE ${createdFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT date(created_at) AS day, COUNT(*) AS count
      FROM habit_completions
      WHERE ${createdFilter}
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [startDate, endDate, userFilter]
          : [offset, userFilter]
        : useRange
          ? [startDate, endDate]
          : [offset]
    ),
    db.all(
      `
      SELECT priority AS label, COUNT(*) AS count
      FROM tasks
      ${userFilter ? "WHERE user_id = ?" : ""}
      GROUP BY priority
      ORDER BY count DESC
      `,
      userFilter ? [userFilter] : []
    ),
    db.all(
      `
      SELECT
        CASE
          WHEN actual_minutes <= 30 THEN '0-30'
          WHEN actual_minutes <= 60 THEN '31-60'
          WHEN actual_minutes <= 90 THEN '61-90'
          WHEN actual_minutes <= 120 THEN '91-120'
          ELSE '120+'
        END AS label,
        COUNT(*) AS count
      FROM tasks
      WHERE actual_minutes IS NOT NULL
        ${userFilter ? "AND user_id = ?" : ""}
      GROUP BY label
      ORDER BY count DESC
      `,
      userFilter ? [userFilter] : []
    ),
    db.all(
      `
      SELECT day, SUM(count) AS count
      FROM (
        SELECT date(created_at) AS day, COUNT(*) AS count
        FROM tasks
        WHERE ${createdFilter}
          ${userFilter ? "AND user_id = ?" : ""}
        GROUP BY day
        UNION ALL
        SELECT date(completed_at) AS day, COUNT(*) AS count
        FROM tasks
        WHERE completed_at IS NOT NULL
          AND ${completedFilter}
          ${userFilter ? "AND user_id = ?" : ""}
        GROUP BY day
        UNION ALL
        SELECT date(created_at) AS day, COUNT(*) AS count
        FROM focus_sessions
        WHERE ${createdFilter}
          ${userFilter ? "AND user_id = ?" : ""}
        GROUP BY day
        UNION ALL
        SELECT date(created_at) AS day, COUNT(*) AS count
        FROM journal_entries
        WHERE ${createdFilter}
          ${userFilter ? "AND user_id = ?" : ""}
        GROUP BY day
        UNION ALL
        SELECT date(created_at) AS day, COUNT(*) AS count
        FROM habit_completions
        WHERE ${createdFilter}
          ${userFilter ? "AND user_id = ?" : ""}
        GROUP BY day
      ) combined
      GROUP BY day
      ORDER BY day
      `,
      userFilter
        ? useRange
          ? [
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter
            ]
          : [
              offset,
              userFilter,
              offset,
              userFilter,
              offset,
              userFilter,
              offset,
              userFilter,
              offset,
              userFilter
            ]
        : useRange
          ? [startDate, endDate, startDate, endDate, startDate, endDate, startDate, endDate, startDate, endDate]
          : [offset, offset, offset, offset, offset]
    )
  ]);

  const summary = userFilter
    ? await db.get(
        `
        SELECT
          (SELECT COUNT(*) FROM tasks WHERE user_id = ?
            ${useRange ? "AND date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_tasks,
          (SELECT COUNT(*) FROM tasks WHERE user_id = ? AND completed_at IS NOT NULL
            ${useRange ? "AND date(completed_at) >= date(?) AND date(completed_at) <= date(?)" : ""}) AS completed_tasks,
          (SELECT AVG(actual_minutes) FROM tasks WHERE user_id = ? AND completed_at IS NOT NULL
            ${useRange ? "AND date(completed_at) >= date(?) AND date(completed_at) <= date(?)" : ""}) AS avg_completion_minutes,
          (SELECT SUM(minutes) FROM focus_sessions WHERE user_id = ?
            ${useRange ? "AND date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_focus_minutes,
          (SELECT COUNT(*) FROM journal_entries WHERE user_id = ?
            ${useRange ? "AND date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_journals,
          (SELECT COUNT(*) FROM habit_completions WHERE user_id = ?
            ${useRange ? "AND date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_habits
        `,
        useRange
          ? [
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate,
              userFilter,
              startDate,
              endDate
            ]
          : [userFilter, userFilter, userFilter, userFilter, userFilter, userFilter]
      )
    : await db.get(
        `
        SELECT
          (SELECT COUNT(*) FROM tasks
            ${useRange ? "WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_tasks,
          (SELECT COUNT(*) FROM tasks WHERE completed_at IS NOT NULL
            ${useRange ? "AND date(completed_at) >= date(?) AND date(completed_at) <= date(?)" : ""}) AS completed_tasks,
          (SELECT AVG(actual_minutes) FROM tasks WHERE completed_at IS NOT NULL
            ${useRange ? "AND date(completed_at) >= date(?) AND date(completed_at) <= date(?)" : ""}) AS avg_completion_minutes,
          (SELECT SUM(minutes) FROM focus_sessions
            ${useRange ? "WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_focus_minutes,
          (SELECT COUNT(*) FROM journal_entries
            ${useRange ? "WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_journals,
          (SELECT COUNT(*) FROM habit_completions
            ${useRange ? "WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)" : ""}) AS total_habits
        `,
        useRange
          ? [
              startDate,
              endDate,
              startDate,
              endDate,
              startDate,
              endDate,
              startDate,
              endDate,
              startDate,
              endDate,
              startDate,
              endDate
            ]
          : []
      );

  return {
    days: safeDays,
    tasksCreated,
    tasksCompleted,
    avgCompletion,
    focusMinutes,
    journals,
    habitCompletions,
    priorityDistribution,
    completionBuckets,
    dailyActivity,
    summary: {
      totalTasks: summary?.total_tasks || 0,
      completedTasks: summary?.completed_tasks || 0,
      avgCompletionMinutes: summary?.avg_completion_minutes
        ? Number(summary.avg_completion_minutes.toFixed(1))
        : 0,
      totalFocusMinutes: summary?.total_focus_minutes || 0,
      totalJournals: summary?.total_journals || 0,
      totalHabits: summary?.total_habits || 0
    }
  };
}

export async function getTopUserIds(limit = 3) {
  const db = await getDb();
  const rows = await db.all(
    `
    SELECT u.id
    FROM users u
    LEFT JOIN messages m ON m.user_id = u.id
    GROUP BY u.id
    ORDER BY COUNT(m.id) DESC
    LIMIT ?;
    `,
    [limit]
  );
  return rows.map((row) => row.id);
}

export async function getTop3Series(days = 30, startDate = null, endDate = null) {
  const db = await getDb();
  const userIds = await getTopUserIds(3);
  if (!userIds.length) {
    return { userIds: [], tasksCompleted: [], focusMinutes: [] };
  }
  const safeDays = Math.max(7, Math.min(days, 90));
  const offset = `-${safeDays - 1} days`;
  const useRange = Boolean(startDate && endDate);
  const createdFilter = useRange
    ? "date(created_at) >= date(?) AND date(created_at) <= date(?)"
    : "date(created_at) >= date('now', ?)";
  const completedFilter = useRange
    ? "date(completed_at) >= date(?) AND date(completed_at) <= date(?)"
    : "date(completed_at) >= date('now', ?)";
  const placeholders = userIds.map(() => "?").join(",");

  const tasksCompleted = await db.all(
    `
    SELECT date(completed_at) AS day, COUNT(*) AS count
    FROM tasks
    WHERE completed_at IS NOT NULL
      AND ${completedFilter}
      AND user_id IN (${placeholders})
    GROUP BY day
    ORDER BY day
    `,
    useRange ? [startDate, endDate, ...userIds] : [offset, ...userIds]
  );

  const focusMinutes = await db.all(
    `
    SELECT date(created_at) AS day, SUM(minutes) AS total_minutes
    FROM focus_sessions
    WHERE ${createdFilter}
      AND user_id IN (${placeholders})
    GROUP BY day
    ORDER BY day
    `,
    useRange ? [startDate, endDate, ...userIds] : [offset, ...userIds]
  );

  return {
    userIds,
    tasksCompleted,
    focusMinutes
  };
}

export async function getRetentionSeries(days = 30, startDate = null, endDate = null) {
  const db = await getDb();
  const safeDays = Math.max(7, Math.min(days, 90));
  const offset = `-${safeDays - 1} days`;
  const useRange = Boolean(startDate && endDate);

  const baseWhere = useRange
    ? "date(m.created_at) >= date(?) AND date(m.created_at) <= date(?)"
    : "date(m.created_at) >= date('now', ?)";

  const params = useRange ? [startDate, endDate] : [offset];

  const rows = await db.all(
    `
    WITH first_msg AS (
      SELECT user_id, MIN(date(created_at)) AS first_day
      FROM messages
      WHERE user_id IS NOT NULL
      GROUP BY user_id
    )
    SELECT
      date(m.created_at) AS day,
      SUM(CASE WHEN fm.first_day = date(m.created_at) THEN 1 ELSE 0 END) AS new_users,
      SUM(CASE WHEN fm.first_day < date(m.created_at) THEN 1 ELSE 0 END) AS returning_users
    FROM messages m
    JOIN first_msg fm ON fm.user_id = m.user_id
    WHERE ${baseWhere}
    GROUP BY day
    ORDER BY day
    `,
    params
  );

  return rows;
}
