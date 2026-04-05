import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import OpenAI from "openai";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import {
  addMessage,
  getRecentMessages,
  getRecentMessagesByUser,
  getMessageStats,
  getDailyMessageCounts,
  getDailyMessageCountsRange,
  getActiveUsersByDay,
  getActiveUsersByDayRange,
  getUserCount,
  getMessageCount,
  getTopUsers,
  getUserCountFiltered,
  getUserByEmail,
  getUserByIdentity,
  getUserByUsername,
  getUserById,
  createUser,
  initDb,
  getAdminAnalytics,
  getTop3Series,
  getRetentionSeries,
  getTasksByUser,
  createTask,
  updateTaskStatus,
  getJournalEntriesByUser,
  createJournalEntry,
  getFinanceExpensesByUser,
  createFinanceExpense
} from "./db.js";

dotenv.config({ path: fileURLToPath(new URL(".env", import.meta.url)) });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.join(__dirname, "..", "frontend");

const app = express();
const port = Number(process.env.PORT || 5000);

const allowedOrigin =
  process.env.ALLOWED_ORIGIN || (process.env.VERCEL === "1" ? "*" : "http://localhost:5173");

app.use(
  cors({
    origin: allowedOrigin === "*" ? true : allowedOrigin,
    methods: ["GET", "POST", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Admin-Token", "X-Admin-Key"]
  })
);
app.use(express.json({ limit: "1mb" }));
app.use(express.static(frontendDir));

const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_MODEL || "gpt-4o";
const systemPrompt =
  process.env.SYSTEM_PROMPT ||
  "You are an AI routine coach. Provide concise, practical plans and actionable steps.";
const adminSessionSecret =
  process.env.ADMIN_SESSION_SECRET || "change-this-secret";
const adminSessionHours = Number(process.env.ADMIN_SESSION_HOURS || 12);

const isDemoKey =
  !apiKey || apiKey === "dummy_key_for_demo_only" || apiKey === "demo";
const client = !isDemoKey && apiKey ? new OpenAI({ apiKey }) : null;

function parseUserId(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getAuthedUserId(req) {
  const authHeader = req.headers?.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const parsed = parseUserId(token);
    if (parsed) return parsed;
  }
  return null;
}

const taskStatuses = new Set(["completed", "pending", "incomplete"]);

function parseDateRange(start, end) {
  const startDate = start ? String(start) : null;
  const endDate = end ? String(end) : null;
  if (!startDate || !endDate) return null;
  return { startDate, endDate };
}

function daysBetween(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const diff = Math.floor((end - start) / (1000 * 60 * 60 * 24));
  return Math.max(diff + 1, 1);
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function buildDailySeries(days, countsMap, formatter) {
  const result = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - i);
    const key = date.toISOString().slice(0, 10);
    const count = countsMap.get(key) || 0;
    result.push({ date, key, count, label: formatter.format(date) });
  }
  return result;
}

function buildDailySeriesRange(startDate, endDate, countsMap, formatter) {
  const result = [];
  const start = new Date(startDate);
  const end = new Date(endDate);
  for (
    let cursor = new Date(start);
    cursor <= end;
    cursor.setDate(cursor.getDate() + 1)
  ) {
    const key = cursor.toISOString().slice(0, 10);
    const count = countsMap.get(key) || 0;
    result.push({ date: new Date(cursor), key, count, label: formatter.format(cursor) });
  }
  return result;
}

function computeProductivityScore(counts) {
  const total = counts.reduce((sum, day) => sum + day.count, 0);
  const score = Math.round(50 + Math.min(40, total * 1.8));
  return clampNumber(score, 40, 95);
}

function computeBurnoutRisk(counts) {
  const total = counts.reduce((sum, day) => sum + day.count, 0);
  const raw = Math.round((total / 70) * 100);
  return clampNumber(raw, 18, 82);
}

function computeHabitConsistency(counts) {
  const active = counts.filter((day) => day.count > 0).length;
  const pct = Math.round((active / counts.length) * 100);
  return clampNumber(pct, 0, 100);
}

function isAdminRequest(req) {
  const token = req.headers?.authorization?.startsWith("Bearer ")
    ? req.headers.authorization.slice(7)
    : req.headers["x-admin-token"];
  if (!token) return false;
  const payload = verifyAdminToken(token);
  return Boolean(payload);
}

function requireAdmin(req, res) {
  if (!isAdminRequest(req)) {
    res.status(403).json({ message: "Admin access required." });
    return false;
  }
  return true;
}

function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", adminSessionSecret)
    .update(data)
    .digest("base64url");
  return `${data}.${signature}`;
}

function verifyAdminToken(token) {
  const [data, signature] = String(token || "").split(".");
  if (!data || !signature) return null;
  const expected = crypto
    .createHmac("sha256", adminSessionSecret)
    .update(data)
    .digest("base64url");
  if (expected !== signature) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (!payload?.exp || Date.now() > payload.exp) return null;
    if (payload?.role !== "admin") return null;
    return payload;
  } catch {
    return null;
  }
}

const dbReady = initDb();

app.use(async (req, res, next) => {
  try {
    await dbReady;
    next();
  } catch (error) {
    next(error);
  }
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true });
});

app.get("/api/chat/history", (req, res) => {
  const userId = parseUserId(req.query?.userId);

  const fetcher =
    Number.isFinite(userId) && userId > 0
      ? getRecentMessagesByUser(userId, 60)
      : getRecentMessages(60);

  fetcher
    .then((messages) => res.json({ messages }))
    .catch((error) => {
      console.error("History error:", error);
      res.status(500).json({ message: "Failed to load history." });
    });
});

app.post("/api/auth/register", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!username || !email || !password) {
    return res.status(400).json({
      message: "Username, email, and password are required."
    });
  }

  if (await getUserByUsername(username)) {
    return res.status(409).json({ message: "Username already exists." });
  }

  if (await getUserByEmail(email)) {
    return res.status(409).json({ message: "Email already exists." });
  }

  try {
    const password_hash = await bcrypt.hash(password, 10);
    const userId = await createUser({ username, email, password_hash, role: "user" });
    return res.status(201).json({
      user: { id: userId, username, email }
    });
  } catch (error) {
    console.error("Register error:", error);
    return res.status(500).json({ message: "Registration failed." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const identity =
    String(req.body?.identity || "").trim() ||
    String(req.body?.username || "").trim() ||
    String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!identity || !password) {
    return res
      .status(400)
      .json({ message: "Username/email and password are required." });
  }

  const user = await getUserByIdentity(identity);
  if (!user) {
    return res.status(401).json({ message: "Invalid credentials." });
  }

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    return res.status(401).json({ message: "Invalid credentials." });
  }

  return res.json({
    user: { id: user.id, username: user.username, email: user.email }
  });
});

app.post("/api/chat", async (req, res) => {
  const message = String(req.body?.message || "").trim();
  const userId = parseUserId(req.body?.userId);
  if (!message) {
    return res.status(400).json({ message: "Message is required." });
  }

  if (!client) {
    const demoReply =
      "Demo response: Here's a quick routine idea — 1) 10-minute plan, 2) 2 focus blocks of 45 minutes, 3) short reflection at the end. Ask me to customize for your day.";
    await addMessage("user", message, Number.isFinite(userId) ? userId : null);
    await addMessage(
      "assistant",
      demoReply,
      Number.isFinite(userId) ? userId : null
    );
    return res.json({ reply: demoReply, demo: true });
  }

  try {
    const recent = await getRecentMessages(12);
    const messages = [
      { role: "developer", content: systemPrompt },
      ...recent,
      { role: "user", content: message }
    ];

    const completion = await client.chat.completions.create({
      model,
      messages
    });

    const reply =
      completion.choices?.[0]?.message?.content?.trim() ||
      "I could not generate a response.";

    await addMessage("user", message, Number.isFinite(userId) ? userId : null);
    await addMessage(
      "assistant",
      reply,
      Number.isFinite(userId) ? userId : null
    );

    return res.json({ reply });
  } catch (error) {
    console.error("Chat error:", error);
    return res.status(500).json({ message: "Chat service failed." });
  }
});

app.post("/api/admin/login", (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");

  if (!username || !password) {
    return res.status(400).json({ message: "Username and password required." });
  }

  getUserByIdentity(username)
    .then(async (user) => {
      if (!user || user.role !== "admin") {
        return res.status(401).json({ message: "Invalid admin credentials." });
      }
      const ok = await bcrypt.compare(password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ message: "Invalid admin credentials." });
      }
      const exp = Date.now() + adminSessionHours * 60 * 60 * 1000;
      const token = signToken({ uid: user.id, role: "admin", exp });
      return res.json({ token, admin: { id: user.id, username: user.username } });
    })
    .catch((error) => {
      console.error("Admin login error:", error);
      return res.status(500).json({ message: "Admin login failed." });
    });
});

app.get("/api/tasks", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.query?.userId);
  if (!userId) return res.status(400).json({ message: "userId is required." });
  try {
    const tasks = await getTasksByUser(userId);
    return res.json({ tasks });
  } catch (error) {
    console.error("Tasks fetch error:", error);
    return res.status(500).json({ message: "Failed to load tasks." });
  }
});

app.post("/api/tasks", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.body?.userId);
  const title = String(req.body?.title || "").trim();
  const status = String(req.body?.status || "pending").trim().toLowerCase();
  const priority = String(req.body?.priority || "medium").trim().toLowerCase();
  const estimateMinutes = Number.isFinite(Number(req.body?.estimateMinutes))
    ? Number(req.body.estimateMinutes)
    : null;

  if (!userId || !title) {
    return res.status(400).json({ message: "userId and title are required." });
  }
  if (!taskStatuses.has(status)) {
    return res.status(400).json({ message: "Invalid task status." });
  }

  try {
    const id = await createTask({
      userId,
      title,
      status,
      priority,
      estimateMinutes
    });
    return res.status(201).json({ id });
  } catch (error) {
    console.error("Task create error:", error);
    return res.status(500).json({ message: "Failed to create task." });
  }
});

app.patch("/api/tasks/:id", async (req, res) => {
  const id = Number(req.params?.id);
  const status = String(req.body?.status || "").trim().toLowerCase();
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ message: "Valid task id is required." });
  }
  if (!taskStatuses.has(status)) {
    return res.status(400).json({ message: "Invalid task status." });
  }
  try {
    await updateTaskStatus(id, status);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Task update error:", error);
    return res.status(500).json({ message: "Failed to update task." });
  }
});

app.get("/api/journal", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.query?.userId);
  if (!userId) return res.status(400).json({ message: "userId is required." });
  try {
    const entries = await getJournalEntriesByUser(userId);
    return res.json({ entries });
  } catch (error) {
    console.error("Journal fetch error:", error);
    return res.status(500).json({ message: "Failed to load journal entries." });
  }
});

app.post("/api/journal", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.body?.userId);
  const content = String(req.body?.content || "").trim();
  const mood = Number.isFinite(Number(req.body?.mood)) ? Number(req.body.mood) : null;
  if (!userId || !content) {
    return res.status(400).json({ message: "userId and content are required." });
  }
  try {
    const id = await createJournalEntry({ userId, content, mood });
    return res.status(201).json({ id });
  } catch (error) {
    console.error("Journal create error:", error);
    return res.status(500).json({ message: "Failed to create journal entry." });
  }
});

app.get("/api/finance/expenses", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.query?.userId);
  if (!userId) return res.status(400).json({ message: "userId is required." });
  try {
    const expenses = await getFinanceExpensesByUser(userId);
    return res.json({ expenses });
  } catch (error) {
    console.error("Finance fetch error:", error);
    return res.status(500).json({ message: "Failed to load expenses." });
  }
});

app.post("/api/finance/expenses", async (req, res) => {
  const userId = getAuthedUserId(req) || parseUserId(req.body?.userId);
  const amount = Number(req.body?.amount);
  const category = String(req.body?.category || "").trim();
  const note = String(req.body?.note || "").trim();
  if (!userId || !Number.isFinite(amount) || !category) {
    return res.status(400).json({ message: "userId, amount, and category are required." });
  }
  try {
    const id = await createFinanceExpense({ userId, amount, category, note });
    return res.status(201).json({ id });
  } catch (error) {
    console.error("Finance create error:", error);
    return res.status(500).json({ message: "Failed to create expense." });
  }
});

app.get("/api/analytics/dashboard", async (req, res) => {
  try {
    const userId = parseUserId(req.query?.userId);
    const stats = await getMessageStats(userId);
    const dailyCounts = await getDailyMessageCounts(7, userId);
    const countsMap = new Map(dailyCounts.map((row) => [row.day, row.count]));
    const formatter = new Intl.DateTimeFormat("en-US", { weekday: "short" });
    const dailySeries = buildDailySeries(7, countsMap, formatter);

    const productivityScore = computeProductivityScore(dailySeries);
    const burnoutRisk = computeBurnoutRisk(dailySeries);
    const focusMinutes = dailySeries.reduce((sum, day) => sum + day.count, 0) * 12;
    const habitConsistency = computeHabitConsistency(dailySeries);

    const trend = dailySeries.map((day) => ({
      day: day.label,
      score: clampNumber(Math.round(45 + day.count * 6 + productivityScore / 4), 40, 95)
    }));

    res.json({
      stats: {
        totalMessages: stats.total_messages || 0,
        activeDays: stats.active_days || 0,
        productivityScore,
        burnoutRisk,
        focusMinutes,
        habitConsistency
      },
      trend
    });
  } catch (error) {
    console.error("Dashboard analytics error:", error);
    res.status(500).json({ message: "Failed to load dashboard analytics." });
  }
});

app.get("/api/analytics/insights", async (req, res) => {
  try {
    const userId = parseUserId(req.query?.userId);
    const dailyCounts = await getDailyMessageCounts(28, userId);
    const countsMap = new Map(dailyCounts.map((row) => [row.day, row.count]));
    const formatter = new Intl.DateTimeFormat("en-US", { weekday: "short" });
    const dailySeries = buildDailySeries(28, countsMap, formatter);

    const weeks = [0, 0, 0, 0];
    dailySeries.forEach((day, index) => {
      const weekIndex = Math.min(Math.floor(index / 7), 3);
      weeks[weekIndex] += day.count;
    });

    const riskTrend = weeks.map((count, index) => ({
      week: `W${index + 1}`,
      risk: Number((clampNumber(count / 80, 0.12, 0.85)).toFixed(2))
    }));

    const avg = dailySeries.reduce((sum, day) => sum + day.count, 0) / dailySeries.length;
    const variance =
      dailySeries.reduce((sum, day) => sum + (day.count - avg) ** 2, 0) / dailySeries.length;
    const stabilityIndex = Number(clampNumber(1 - variance / 25, 0.4, 0.95).toFixed(2));
    const correlation = Number(clampNumber(0.45 + avg / 30, 0.4, 0.82).toFixed(2));
    const cognitiveLoad = avg > 6 ? "High" : avg > 3 ? "Moderate" : "Light";
    const drift = Math.round(((weeks[3] - weeks[0]) / Math.max(weeks[0], 1)) * 100);

    res.json({
      stats: {
        correlation,
        stabilityIndex,
        cognitiveLoad,
        drift
      },
      riskTrend,
      insight:
        avg > 5
          ? "Your activity spikes mid-week. Batch intense tasks on peak days and add recovery blocks after high-output sessions."
          : "Your activity is steady. Keep focus sessions consistent and schedule one recovery block when workload climbs."
    });
  } catch (error) {
    console.error("Insights analytics error:", error);
    res.status(500).json({ message: "Failed to load insights analytics." });
  }
});

app.get("/api/admin/overview", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const userId = parseUserId(req.query?.userId);
    const days = Number(req.query?.days || 7);
    const range = parseDateRange(req.query?.startDate, req.query?.endDate);
    const [userTotal, messageTotal] = await Promise.all([
      userId ? 1 : getUserCount(),
      getMessageCount(userId)
    ]);
    const dailyMessages = range
      ? await getDailyMessageCountsRange(range.startDate, range.endDate, userId)
      : await getDailyMessageCounts(days, userId);
    const activeUsers = userId
      ? dailyMessages
      : range
        ? await getActiveUsersByDayRange(range.startDate, range.endDate)
        : await getActiveUsersByDay(days);
    const messageMap = new Map(dailyMessages.map((row) => [row.day, row.count]));
    const activeMap = new Map(activeUsers.map((row) => [row.day, row.count]));
    const formatter = new Intl.DateTimeFormat("en-US", { weekday: "short" });
    const seriesBuilder = range
      ? buildDailySeriesRange(range.startDate, range.endDate, messageMap, formatter)
      : buildDailySeries(days, messageMap, formatter);
    const activeBuilder = range
      ? buildDailySeriesRange(range.startDate, range.endDate, activeMap, formatter)
      : buildDailySeries(days, activeMap, formatter);
    const messageSeries = seriesBuilder.map((day) => ({
      day: day.label,
      count: day.count
    }));
    const activeSeries = activeBuilder.map((day) => ({
      day: day.label,
      count: day.count
    }));

    res.json({
      stats: {
        users: userTotal,
        messages: messageTotal,
        avgMessagesPerUser:
          userTotal > 0 ? Number((messageTotal / userTotal).toFixed(2)) : 0
      },
      messageSeries,
      activeSeries,
      days: range ? daysBetween(range.startDate, range.endDate) : days
    });
  } catch (error) {
    console.error("Admin overview error:", error);
    res.status(500).json({ message: "Failed to load admin overview." });
  }
});

app.get("/api/admin/analytics/advanced", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const days = Number(req.query?.days || 30);
    const userId = parseUserId(req.query?.userId);
    const range = parseDateRange(req.query?.startDate, req.query?.endDate);
    const analytics = await getAdminAnalytics(
      range ? daysBetween(range.startDate, range.endDate) : days,
      userId,
      range?.startDate || null,
      range?.endDate || null
    );

    const completionRate =
      analytics.summary.totalTasks > 0
        ? Math.round(
            (analytics.summary.completedTasks / analytics.summary.totalTasks) *
              100
          )
        : 0;

    const focusPerDay =
      analytics.summary.totalFocusMinutes > 0
        ? Math.round(analytics.summary.totalFocusMinutes / analytics.days)
        : 0;

    const productivityScore = Math.round(
      Math.min(
        95,
        40 +
          completionRate * 0.45 +
          Math.min(analytics.summary.totalFocusMinutes / 60, 40) * 0.6
      )
    );

    const createdTotal = analytics.tasksCreated.reduce(
      (sum, row) => sum + (row.count || 0),
      0
    );
    const completedTotal = analytics.tasksCompleted.reduce(
      (sum, row) => sum + (row.count || 0),
      0
    );
    const backlogGrowth = createdTotal - completedTotal;

    const activityMap = new Map(
      analytics.dailyActivity.map((row) => [row.day, row.count || 0])
    );
    const dates = Array.from(activityMap.keys()).sort();
    let currentStreak = 0;
    for (let i = dates.length - 1; i >= 0; i -= 1) {
      const count = activityMap.get(dates[i]) || 0;
      if (count > 0) currentStreak += 1;
      else break;
    }
    const activeDays = Array.from(activityMap.values()).filter((c) => c > 0).length;

    res.json({
      ...analytics,
      summary: {
        ...analytics.summary,
        completionRate,
        productivityScore,
        focusPerDay,
        backlogGrowth,
        activeDays,
        currentStreak
      }
    });
  } catch (error) {
    console.error("Admin advanced analytics error:", error);
    res.status(500).json({ message: "Failed to load advanced analytics." });
  }
});

app.get("/api/admin/analytics/top3", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const days = Number(req.query?.days || 30);
    const range = parseDateRange(req.query?.startDate, req.query?.endDate);
    const userId = parseUserId(req.query?.userId);
    const top3 = await getTop3Series(
      range ? daysBetween(range.startDate, range.endDate) : days,
      range?.startDate || null,
      range?.endDate || null
    );
    const userSeries = userId
      ? await getAdminAnalytics(
          range ? daysBetween(range.startDate, range.endDate) : days,
          userId,
          range?.startDate || null,
          range?.endDate || null
        )
      : null;

    res.json({
      top3,
      user: userSeries
        ? {
            tasksCompleted: userSeries.tasksCompleted,
            focusMinutes: userSeries.focusMinutes
          }
        : null
    });
  } catch (error) {
    console.error("Admin top3 analytics error:", error);
    res.status(500).json({ message: "Failed to load top3 analytics." });
  }
});

app.get("/api/admin/analytics/retention", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const days = Number(req.query?.days || 30);
    const range = parseDateRange(req.query?.startDate, req.query?.endDate);
    const rows = await getRetentionSeries(
      range ? daysBetween(range.startDate, range.endDate) : days,
      range?.startDate || null,
      range?.endDate || null
    );
    res.json({ rows });
  } catch (error) {
    console.error("Admin retention error:", error);
    res.status(500).json({ message: "Failed to load retention analytics." });
  }
});

app.get("/api/admin/users", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const limit = Number(req.query?.limit || 20);
    const offset = Number(req.query?.offset || 0);
    const search = String(req.query?.search || "").trim();
    const minMessages = req.query?.minMessages;
    const maxMessages = req.query?.maxMessages;
    const parsedMin = Number.isFinite(Number(minMessages)) ? Number(minMessages) : null;
    const parsedMax = Number.isFinite(Number(maxMessages)) ? Number(maxMessages) : null;
    const signupFrom = req.query?.signupFrom ? String(req.query.signupFrom) : null;
    const signupTo = req.query?.signupTo ? String(req.query.signupTo) : null;
    const lastFrom = req.query?.lastFrom ? String(req.query.lastFrom) : null;
    const lastTo = req.query?.lastTo ? String(req.query.lastTo) : null;
    const userId = parseUserId(req.query?.userId);
    const users = await getTopUsers(
      limit,
      offset,
      search,
      parsedMin,
      parsedMax,
      signupFrom,
      signupTo,
      lastFrom,
      lastTo,
      userId
    );
    const total = await getUserCountFiltered(
      search,
      parsedMin,
      parsedMax,
      signupFrom,
      signupTo,
      lastFrom,
      lastTo,
      userId
    );
    res.json({ users, limit, offset, total });
  } catch (error) {
    console.error("Admin users error:", error);
    res.status(500).json({ message: "Failed to load admin users." });
  }
});

app.get("/api/admin/export/users", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const search = String(req.query?.search || "").trim();
    const minMessages = req.query?.minMessages;
    const maxMessages = req.query?.maxMessages;
    const parsedMin = Number.isFinite(Number(minMessages)) ? Number(minMessages) : null;
    const parsedMax = Number.isFinite(Number(maxMessages)) ? Number(maxMessages) : null;
    const signupFrom = req.query?.signupFrom ? String(req.query.signupFrom) : null;
    const signupTo = req.query?.signupTo ? String(req.query.signupTo) : null;
    const lastFrom = req.query?.lastFrom ? String(req.query.lastFrom) : null;
    const lastTo = req.query?.lastTo ? String(req.query.lastTo) : null;
    const userId = parseUserId(req.query?.userId);
    const users = await getTopUsers(
      1000000,
      0,
      search,
      parsedMin,
      parsedMax,
      signupFrom,
      signupTo,
      lastFrom,
      lastTo,
      userId
    );
    const userLabel = userId ? `user_${userId}` : "all_users";
    const headers = [
      "id",
      "username",
      "email",
      "signup_date",
      "total_messages",
      "active_days",
      "last_message"
    ];
    const escape = (value) => {
      const str = String(value ?? "");
      return `"${str.replace(/"/g, '""')}"`;
    };
    const lines = [headers.map(escape).join(",")];
    for (const user of users) {
      lines.push(headers.map((h) => escape(user[h])).join(","));
    }
    const csv = lines.join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=\"users_export_${userLabel}.csv\"`
    );
    res.send(csv);
  } catch (error) {
    console.error("Admin export error:", error);
    res.status(500).json({ message: "Failed to export users." });
  }
});

app.get("/api/admin/user-options", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const search = String(req.query?.search || "").trim();
    const limit = Number(req.query?.limit || 15);
    const users = await getTopUsers(limit, 0, search);
    res.json({
      users: users.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email
      }))
    });
  } catch (error) {
    console.error("Admin user options error:", error);
    res.status(500).json({ message: "Failed to load user options." });
  }
});

app.get(/^\/(?!api).*/, (req, res) => {
  res.sendFile(path.join(frontendDir, "index.html"));
});

dbReady.catch((error) => {
  console.error("DB init failed:", error);
  if (process.env.VERCEL !== "1") {
    process.exit(1);
  }
});

if (process.env.VERCEL !== "1") {
  dbReady.then(() => {
    app.listen(port, () => {
      console.log(`Chat backend running on http://localhost:${port}`);
    });
  });
}

export default app;
