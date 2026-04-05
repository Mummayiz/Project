const state = {
  user: null,
  adminToken: "",
  dashboard: null,
  insights: null,
  history: [],
  tasks: [],
  journal: [],
  expenses: [],
  adminOverview: null,
  adminUsers: [],
  activeTab: "overview"
};

const storageKeys = {
  user: "routine-command-user",
  admin: "routine-command-admin-token"
};

const els = {
  authFeedback: document.getElementById("auth-feedback"),
  globalFeedback: document.getElementById("global-feedback"),
  workspaceTitle: document.getElementById("workspace-title"),
  sessionPill: document.getElementById("session-pill"),
  refreshButton: document.getElementById("refresh-button"),
  logoutButton: document.getElementById("logout-button"),
  loginForm: document.getElementById("login-form"),
  registerForm: document.getElementById("register-form"),
  chatForm: document.getElementById("chat-form"),
  taskForm: document.getElementById("task-form"),
  journalForm: document.getElementById("journal-form"),
  expenseForm: document.getElementById("expense-form"),
  adminForm: document.getElementById("admin-form"),
  statsGrid: document.getElementById("stats-grid"),
  trendChart: document.getElementById("trend-chart"),
  insightCopy: document.getElementById("insight-copy"),
  riskChart: document.getElementById("risk-chart"),
  chatHistory: document.getElementById("chat-history"),
  taskList: document.getElementById("task-list"),
  journalList: document.getElementById("journal-list"),
  expenseSummary: document.getElementById("expense-summary"),
  expenseList: document.getElementById("expense-list"),
  adminStats: document.getElementById("admin-stats"),
  adminSeries: document.getElementById("admin-series"),
  adminUsers: document.getElementById("admin-users")
};

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2
});

const compactDate = new Intl.DateTimeFormat("en-IN", {
  month: "short",
  day: "numeric",
  year: "numeric"
});

init();

function init() {
  restoreSession();
  bindAuthTabs();
  bindMainTabs();
  bindJumpLinks();
  bindForms();
  renderSession();
  renderAll();
  if (state.user) loadWorkspace();
  if (state.adminToken) {
    loadAdminData().catch((error) => setGlobalFeedback(error.message, true));
  }
}

function restoreSession() {
  try {
    state.user = JSON.parse(localStorage.getItem(storageKeys.user) || "null");
  } catch {
    state.user = null;
  }
  state.adminToken = localStorage.getItem(storageKeys.admin) || "";
}

function bindAuthTabs() {
  document.querySelectorAll("[data-auth-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const view = button.dataset.authView;
      document.querySelectorAll("[data-auth-view]").forEach((tab) => {
        tab.classList.toggle("is-active", tab === button);
      });
      els.loginForm.classList.toggle("is-hidden", view !== "login");
      els.registerForm.classList.toggle("is-hidden", view !== "register");
      setAuthFeedback("");
    });
  });
}

function bindMainTabs() {
  document.querySelectorAll("[data-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      renderTabs();
    });
  });
}

function bindJumpLinks() {
  document.querySelectorAll("[data-jump]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = document.getElementById(button.dataset.jump);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function bindForms() {
  els.refreshButton.addEventListener("click", () => {
    if (!state.user) {
      setGlobalFeedback("Sign in first to load your data.", true);
      return;
    }
    loadWorkspace();
  });

  els.logoutButton.addEventListener("click", () => {
    state.user = null;
    state.adminToken = "";
    localStorage.removeItem(storageKeys.user);
    localStorage.removeItem(storageKeys.admin);
    setAuthFeedback("Logged out.");
    setGlobalFeedback("Session cleared.");
    renderSession();
    renderAll();
  });

  els.loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: {
          identity: form.get("identity"),
          password: form.get("password")
        }
      });
      state.user = data.user;
      persistUser();
      setAuthFeedback(`Welcome back, ${data.user.username}.`);
      renderSession();
      await loadWorkspace();
    } catch (error) {
      setAuthFeedback(error.message, true);
    }
  });

  els.registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api("/api/auth/register", {
        method: "POST",
        body: {
          username: form.get("username"),
          email: form.get("email"),
          password: form.get("password")
        }
      });
      state.user = data.user;
      persistUser();
      setAuthFeedback(`Account created for ${data.user.username}.`);
      renderSession();
      await loadWorkspace();
    } catch (error) {
      setAuthFeedback(error.message, true);
    }
  });

  els.chatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireUser()) return;
    const form = new FormData(event.currentTarget);
    const message = String(form.get("message") || "").trim();
    if (!message) return;
    setGlobalFeedback("Sending message to the coach...");
    try {
      await api("/api/chat", {
        method: "POST",
        body: {
          message,
          userId: state.user.id
        }
      });
      event.currentTarget.reset();
      await Promise.all([loadHistory(), loadDashboard()]);
      renderCoach();
      renderOverview();
      setGlobalFeedback("Coach replied.");
      state.activeTab = "coach";
      renderTabs();
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });

  els.taskForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireUser()) return;
    const form = new FormData(event.currentTarget);
    try {
      await api("/api/tasks", {
        method: "POST",
        auth: "user",
        body: {
          title: form.get("title"),
          status: form.get("status"),
          priority: form.get("priority"),
          estimateMinutes: form.get("estimateMinutes"),
          userId: state.user.id
        }
      });
      event.currentTarget.reset();
      await loadTasks();
      renderTasks();
      setGlobalFeedback("Task created.");
      state.activeTab = "tasks";
      renderTabs();
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });

  els.taskList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-task-status]");
    if (!button || !requireUser()) return;
    try {
      await api(`/api/tasks/${button.dataset.taskId}`, {
        method: "PATCH",
        auth: "user",
        body: { status: button.dataset.taskStatus }
      });
      await loadTasks();
      renderTasks();
      setGlobalFeedback("Task updated.");
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });

  els.journalForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireUser()) return;
    const form = new FormData(event.currentTarget);
    try {
      await api("/api/journal", {
        method: "POST",
        auth: "user",
        body: {
          content: form.get("content"),
          mood: form.get("mood"),
          userId: state.user.id
        }
      });
      event.currentTarget.reset();
      await loadJournal();
      renderJournal();
      setGlobalFeedback("Journal entry saved.");
      state.activeTab = "journal";
      renderTabs();
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });

  els.expenseForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireUser()) return;
    const form = new FormData(event.currentTarget);
    try {
      await api("/api/finance/expenses", {
        method: "POST",
        auth: "user",
        body: {
          amount: form.get("amount"),
          category: form.get("category"),
          note: form.get("note"),
          userId: state.user.id
        }
      });
      event.currentTarget.reset();
      await loadExpenses();
      renderFinance();
      setGlobalFeedback("Expense added.");
      state.activeTab = "finance";
      renderTabs();
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });

  els.adminForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        body: {
          username: form.get("username"),
          password: form.get("password")
        }
      });
      state.adminToken = data.token;
      localStorage.setItem(storageKeys.admin, state.adminToken);
      await loadAdminData();
      renderAdmin();
      setGlobalFeedback("Admin session unlocked.");
      state.activeTab = "admin";
      renderTabs();
    } catch (error) {
      setGlobalFeedback(error.message, true);
    }
  });
}

function renderSession() {
  if (state.user) {
    els.workspaceTitle.textContent = `${state.user.username}'s workspace`;
    els.sessionPill.textContent = state.user.email;
  } else {
    els.workspaceTitle.textContent = "Sign in to load your workspace";
    els.sessionPill.textContent = "Guest mode";
  }
}

function renderTabs() {
  document.querySelectorAll("[data-tab]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.tab === state.activeTab);
  });
  document.querySelectorAll("[data-view]").forEach((panel) => {
    panel.classList.toggle("is-active", panel.dataset.view === state.activeTab);
  });
}

function renderAll() {
  renderTabs();
  renderOverview();
  renderCoach();
  renderTasks();
  renderJournal();
  renderFinance();
  renderAdmin();
}

function renderOverview() {
  if (!state.dashboard) {
    els.statsGrid.innerHTML = emptyState("Sign in to see productivity metrics.");
    els.trendChart.innerHTML = emptyState("No trend data yet.");
    els.insightCopy.innerHTML = emptyState("Insights will appear after activity starts.");
    els.riskChart.innerHTML = emptyState("Risk trend will appear here.");
    return;
  }

  const stats = state.dashboard.stats;
  const insights = state.insights?.stats;
  els.statsGrid.innerHTML = [
    statBlock("Total messages", stats.totalMessages, "Messages tracked in the coach."),
    statBlock("Active days", stats.activeDays, "Days with recorded activity."),
    statBlock("Productivity score", stats.productivityScore, "Derived from your recent routine activity."),
    statBlock("Focus minutes", stats.focusMinutes, "Estimated from your recent interactions."),
    statBlock("Habit consistency", `${stats.habitConsistency}%`, "How often your week shows non-zero activity."),
    statBlock("Cognitive load", insights?.cognitiveLoad || "Unknown", "Signal generated from the 28-day pattern.")
  ].join("");

  els.trendChart.innerHTML = renderBarChart(
    state.dashboard.trend.map((item) => ({
      label: item.day,
      value: item.score,
      max: 100,
      suffix: ""
    }))
  );

  els.insightCopy.innerHTML = `
    <p>${escapeHtml(state.insights?.insight || "No insight available yet.")}</p>
    <div class="stats-grid">
      ${statBlock("Correlation", formatNumber(insights?.correlation), "Workload and pattern relationship.")}
      ${statBlock("Stability", formatNumber(insights?.stabilityIndex), "Consistency across the last four weeks.")}
      ${statBlock("Drift", `${formatNumber(insights?.drift)}%`, "Relative movement from week one to week four.")}
    </div>
  `;

  els.riskChart.innerHTML = renderBarChart(
    (state.insights?.riskTrend || []).map((item) => ({
      label: item.week,
      value: Math.round((item.risk || 0) * 100),
      max: 100,
      suffix: "%"
    }))
  );
}

function renderCoach() {
  if (!state.user) {
    els.chatHistory.innerHTML = emptyState("Sign in to chat with the routine coach.");
    return;
  }
  if (!state.history.length) {
    els.chatHistory.innerHTML = emptyState("No messages yet. Ask the coach for a study or productivity plan.");
    return;
  }
  els.chatHistory.innerHTML = state.history
    .map(
      (item) => `
        <article class="chat-bubble">
          <span class="chat-role">${escapeHtml(item.role)}</span>
          <div class="chat-text">${escapeHtml(item.content)}</div>
        </article>
      `
    )
    .join("");
}

function renderTasks() {
  if (!state.user) {
    els.taskList.innerHTML = emptyState("Sign in to manage your tasks.");
    return;
  }
  if (!state.tasks.length) {
    els.taskList.innerHTML = emptyState("No tasks yet. Add your first priority on the right.");
    return;
  }
  els.taskList.innerHTML = state.tasks
    .map(
      (task) => `
        <article class="task-row">
          <div class="task-main">
            <strong>${escapeHtml(task.title)}</strong>
            <span class="task-meta">
              ${escapeHtml(task.created_at ? compactDate.format(new Date(task.created_at)) : "No date")}
              ${task.estimate_minutes ? ` · ${task.estimate_minutes} min estimate` : ""}
            </span>
            <div class="hero-actions">
              <span class="pill ${escapeHtml(task.status)}">${escapeHtml(task.status)}</span>
              <span class="pill priority-${escapeHtml(task.priority)}">${escapeHtml(task.priority)} priority</span>
            </div>
          </div>
          <div class="task-actions">
            ${["pending", "completed", "incomplete"]
              .map(
                (status) => `
                  <button class="status-button" type="button" data-task-id="${task.id}" data-task-status="${status}">
                    ${status}
                  </button>
                `
              )
              .join("")}
          </div>
        </article>
      `
    )
    .join("");
}

function renderJournal() {
  if (!state.user) {
    els.journalList.innerHTML = emptyState("Sign in to record journal entries.");
    return;
  }
  if (!state.journal.length) {
    els.journalList.innerHTML = emptyState("No journal entries yet. Capture your first reflection.");
    return;
  }
  els.journalList.innerHTML = state.journal
    .map(
      (entry) => `
        <article class="journal-entry">
          <strong>${entry.mood ? `Mood ${escapeHtml(String(entry.mood))}/10` : "Reflection"}</strong>
          <span class="entry-meta">${escapeHtml(
            entry.created_at ? compactDate.format(new Date(entry.created_at)) : "No date"
          )}</span>
          <p class="chat-text">${escapeHtml(entry.content || "")}</p>
        </article>
      `
    )
    .join("");
}

function renderFinance() {
  if (!state.user) {
    els.expenseSummary.innerHTML = emptyState("Sign in to manage expenses.");
    els.expenseList.innerHTML = "";
    return;
  }
  const total = state.expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const categories = new Set(state.expenses.map((item) => item.category).filter(Boolean));
  els.expenseSummary.innerHTML = `
    <div><span class="meta-line">Total spend</span><strong>${currency.format(total || 0)}</strong></div>
    <div><span class="meta-line">Entries</span><strong>${state.expenses.length}</strong></div>
    <div><span class="meta-line">Categories</span><strong>${categories.size}</strong></div>
  `;

  if (!state.expenses.length) {
    els.expenseList.innerHTML = emptyState("No expenses yet. Add a record on the right.");
    return;
  }

  els.expenseList.innerHTML = state.expenses
    .map(
      (item) => `
        <article class="expense-row">
          <div class="expense-main">
            <strong>${escapeHtml(item.category)}</strong>
            <span class="expense-meta">
              ${currency.format(Number(item.amount || 0))}
              · ${escapeHtml(item.created_at ? compactDate.format(new Date(item.created_at)) : "No date")}
            </span>
            <p class="chat-text">${escapeHtml(item.note || "No note")}</p>
          </div>
        </article>
      `
    )
    .join("");
}

function renderAdmin() {
  if (!state.adminOverview) {
    els.adminStats.innerHTML = emptyState("Admin metrics appear after a successful admin login.");
    els.adminSeries.innerHTML = "";
    els.adminUsers.innerHTML = emptyState("No admin user data loaded.");
    return;
  }

  els.adminStats.innerHTML = [
    statBlock("Users", state.adminOverview.stats.users, "Registered users in the system."),
    statBlock("Messages", state.adminOverview.stats.messages, "All recorded coach messages."),
    statBlock("Avg messages/user", state.adminOverview.stats.avgMessagesPerUser, "Average engagement across users."),
    statBlock("Window", `${state.adminOverview.days} days`, "Current analytics range.")
  ].join("");

  els.adminSeries.innerHTML = renderBarChart(
    (state.adminOverview.messageSeries || []).map((item) => ({
      label: item.day,
      value: item.count,
      max: maxValue(state.adminOverview.messageSeries, "count"),
      suffix: ""
    }))
  );

  if (!state.adminUsers.length) {
    els.adminUsers.innerHTML = emptyState("No users returned from admin search.");
    return;
  }

  els.adminUsers.innerHTML = state.adminUsers
    .map(
      (user) => `
        <article class="table-row">
          <div class="table-cell">
            <strong>${escapeHtml(user.username || "Unknown")}</strong>
            <span class="meta-line">${escapeHtml(user.email || "No email")}</span>
          </div>
          <div class="table-cell">
            <strong>${escapeHtml(String(user.total_messages || 0))}</strong>
            <span class="meta-line">messages</span>
          </div>
          <div class="table-cell">
            <strong>${escapeHtml(String(user.active_days || 0))}</strong>
            <span class="meta-line">active days</span>
          </div>
          <div class="table-cell">
            <strong>${escapeHtml(user.signup_date || "N/A")}</strong>
            <span class="meta-line">signup</span>
          </div>
        </article>
      `
    )
    .join("");
}

async function loadWorkspace() {
  if (!state.user) return;
  setGlobalFeedback("Loading workspace...");
  try {
    await Promise.all([
      loadDashboard(),
      loadInsights(),
      loadHistory(),
      loadTasks(),
      loadJournal(),
      loadExpenses()
    ]);
    renderAll();
    setGlobalFeedback("Workspace loaded.");
  } catch (error) {
    renderAll();
    setGlobalFeedback(error.message, true);
  }
}

async function loadDashboard() {
  state.dashboard = await api(`/api/analytics/dashboard?userId=${state.user.id}`);
}

async function loadInsights() {
  state.insights = await api(`/api/analytics/insights?userId=${state.user.id}`);
}

async function loadHistory() {
  const data = await api(`/api/chat/history?userId=${state.user.id}`);
  state.history = data.messages || [];
}

async function loadTasks() {
  const data = await api(`/api/tasks?userId=${state.user.id}`, { auth: "user" });
  state.tasks = (data.tasks || []).sort(sortNewestFirst);
}

async function loadJournal() {
  const data = await api(`/api/journal?userId=${state.user.id}`, { auth: "user" });
  state.journal = (data.entries || []).sort(sortNewestFirst);
}

async function loadExpenses() {
  const data = await api(`/api/finance/expenses?userId=${state.user.id}`, { auth: "user" });
  state.expenses = (data.expenses || []).sort(sortNewestFirst);
}

async function loadAdminData() {
  if (!state.adminToken) return;
  const [overview, users] = await Promise.all([
    api("/api/admin/overview?days=7", { auth: "admin" }),
    api("/api/admin/users?limit=8&offset=0", { auth: "admin" })
  ]);
  state.adminOverview = overview;
  state.adminUsers = users.users || [];
  renderAdmin();
}

async function api(url, options = {}) {
  const config = {
    method: options.method || "GET",
    headers: {}
  };

  if (options.body) {
    config.headers["Content-Type"] = "application/json";
    config.body = JSON.stringify(options.body);
  }

  if (options.auth === "user" && state.user?.id) {
    config.headers.Authorization = `Bearer ${state.user.id}`;
  }
  if (options.auth === "admin" && state.adminToken) {
    config.headers.Authorization = `Bearer ${state.adminToken}`;
  }

  const response = await fetch(url, config);
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message = typeof payload === "string" ? payload : payload?.message || `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

function requireUser() {
  if (state.user) return true;
  setGlobalFeedback("Please sign in first.", true);
  return false;
}

function persistUser() {
  localStorage.setItem(storageKeys.user, JSON.stringify(state.user));
}

function setAuthFeedback(message, isError = false) {
  els.authFeedback.textContent = message;
  els.authFeedback.style.color = isError ? "var(--danger)" : "var(--muted)";
}

function setGlobalFeedback(message, isError = false) {
  els.globalFeedback.textContent = message;
  els.globalFeedback.style.color = isError ? "var(--danger)" : "var(--muted)";
}

function statBlock(label, value, detail) {
  return `
    <div class="stat-block">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(String(value ?? "0"))}</strong>
      <span class="meta-line">${escapeHtml(detail)}</span>
    </div>
  `;
}

function renderBarChart(rows) {
  if (!rows.length) return emptyState("No chart data available yet.");
  return rows
    .map((row) => {
      const max = row.max || maxValue(rows, "value") || 1;
      const pct = Math.max(8, Math.round((Number(row.value || 0) / max) * 100));
      return `
        <div class="bar-row">
          <span class="bar-label">${escapeHtml(String(row.label))}</span>
          <div class="bar-track"><span class="bar-fill" style="width:${pct}%"></span></div>
          <span class="bar-value">${escapeHtml(String(row.value))}${escapeHtml(row.suffix || "")}</span>
        </div>
      `;
    })
    .join("");
}

function emptyState(message) {
  return `<p class="empty-state">${escapeHtml(message)}</p>`;
}

function sortNewestFirst(a, b) {
  return new Date(b.created_at || 0) - new Date(a.created_at || 0);
}

function maxValue(rows, key) {
  return rows.reduce((max, row) => Math.max(max, Number(row[key] || 0)), 1);
}

function formatNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(2).replace(/\.00$/, "") : "0";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
