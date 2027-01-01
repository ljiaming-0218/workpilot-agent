"use strict";

const state = {
  result: null,
  trace: [],
  runs: [],
  historyTotal: 0,
  activeContent: "plan",
  activeData: "tickets",
  tickets: [],
  logs: [],
  knowledge: [],
  busy: false,
  importing: false,
  upgrading: false,
  user: null,
  teamId: null,
  authMode: "login",
  authOptions: null,
  collaboration: null,
  collaborationBusy: false,
  highlightEvidenceId: null,
  selectedCrossFilter: null,
};

const importExamples = {
  logs: {
    items: [
      {
        service_name: "payment-service",
        level: "ERROR",
        error_type: "DB_TIMEOUT",
        message: "Database connection timed out after 3000 ms",
        stack_trace: null,
        request_id: "external-log-001",
        created_at: new Date().toISOString(),
      },
      {
        service_name: "order-service",
        level: "ERROR",
        error_type: "REDIS_TIMEOUT",
        message: "Redis GET exceeded 1000 ms",
        stack_trace: null,
        request_id: "external-log-002",
        created_at: new Date().toISOString(),
      },
      {
        service_name: "auth-service",
        level: "WARNING",
        error_type: "CLOCK_SKEW",
        message: "JWT validation detected clock difference between instances",
        stack_trace: null,
        request_id: "external-log-003",
        created_at: new Date().toISOString(),
      },
    ],
  },
  knowledge: {
    items: [
      {
        title: "payment-service 数据库超时排查",
        content: "检查连接池占用、慢查询、长事务和数据库响应延迟。",
        category: "database",
        source: "external://runbooks/payment-db-timeout",
      },
      {
        title: "order-service Redis 超时排查",
        content: "检查 Redis P99 延迟、热点 Key、连接数和网络抖动。",
        category: "runbook",
        source: "external://runbooks/order-redis-timeout",
      },
      {
        title: "auth-service JWT 时钟偏差排查",
        content: "检查系统时间、NTP 同步、clock skew 和签名密钥版本。",
        category: "security",
        source: "external://runbooks/auth-clock-skew",
      },
    ],
  },
};

const ui = {
  loginScreen: document.querySelector("#login-screen"),
  loginForm: document.querySelector("#login-form"),
  loginUsername: document.querySelector("#login-username"),
  loginPassword: document.querySelector("#login-password"),
  loginError: document.querySelector("#login-error"),
  loginSubmit: document.querySelector("#login-submit"),
  guestLogin: document.querySelector("#guest-login"),
  authOptionsHint: document.querySelector("#auth-options-hint"),
  usernameHint: document.querySelector("#username-hint"),
  passwordHint: document.querySelector("#password-hint"),
  guestPill: document.querySelector("#guest-pill"),
  guestQuotaText: document.querySelector("#guest-quota-text"),
  openUpgrade: document.querySelector("#open-upgrade"),
  upgradeDialog: document.querySelector("#upgrade-dialog"),
  upgradeForm: document.querySelector("#upgrade-form"),
  upgradeUsername: document.querySelector("#upgrade-username"),
  upgradePassword: document.querySelector("#upgrade-password"),
  upgradeFeedback: document.querySelector("#upgrade-feedback"),
  submitUpgrade: document.querySelector("#submit-upgrade"),
  accountControls: document.querySelector("#account-controls"),
  accountName: document.querySelector("#account-name"),
  teamSelect: document.querySelector("#team-select"),
  logout: document.querySelector("#logout"),
  shell: document.querySelector(".app-shell"),
  form: document.querySelector("#agent-form"),
  query: document.querySelector("#agent-query"),
  queryCount: document.querySelector("#query-count"),
  runButton: document.querySelector("#run-agent"),
  runTitle: document.querySelector("#run-title"),
  runStatus: document.querySelector("#run-status"),
  runRisk: document.querySelector("#run-risk"),
  runId: document.querySelector("#run-id"),
  runIntent: document.querySelector("#run-intent"),
  runRouting: document.querySelector("#run-routing"),
  runSteps: document.querySelector("#run-steps"),
  pipelineBar: document.querySelector("#pipeline-bar"),
  approvalPanel: document.querySelector("#approval-panel"),
  approvalReason: document.querySelector("#approval-reason"),
  planCount: document.querySelector("#plan-count"),
  evidenceCount: document.querySelector("#evidence-count"),
  contentView: document.querySelector("#content-view"),
  traceList: document.querySelector("#trace-list"),
  traceCount: document.querySelector("#trace-count"),
  traceLatency: document.querySelector("#trace-latency"),
  traceFilter: document.querySelector("#trace-filter"),
  dataList: document.querySelector("#data-list"),
  dataListTitle: document.querySelector("#data-list-title"),
  dataListMeta: document.querySelector("#data-list-meta"),
  ticketCount: document.querySelector("#ticket-count"),
  logCount: document.querySelector("#log-count"),
  knowledgeCount: document.querySelector("#knowledge-count"),
  serviceCount: document.querySelector("#service-count"),
  recentRuns: document.querySelector("#recent-runs"),
  runCount: document.querySelector("#run-count"),
  systemState: document.querySelector("#system-state"),
  systemStateLabel: document.querySelector("#system-state-label"),
  toast: document.querySelector("#toast"),
  importDialog: document.querySelector("#import-dialog"),
  importForm: document.querySelector("#import-form"),
  importType: document.querySelector("#import-type"),
  importKey: document.querySelector("#import-key"),
  importFile: document.querySelector("#import-file"),
  importJson: document.querySelector("#import-json"),
  importFeedback: document.querySelector("#import-feedback"),
  submitImport: document.querySelector("#submit-import"),
  logFields: document.querySelector("#log-import-fields"),
  knowledgeFields: document.querySelector("#knowledge-import-fields"),
  logServiceName: document.querySelector("#log-service-name"),
  logLevel: document.querySelector("#log-level"),
  logErrorType: document.querySelector("#log-error-type"),
  logRequestId: document.querySelector("#log-request-id"),
  logMessage: document.querySelector("#log-message"),
  logStackTrace: document.querySelector("#log-stack-trace"),
  knowledgeTitle: document.querySelector("#knowledge-title"),
  knowledgeCategory: document.querySelector("#knowledge-category"),
  knowledgeSource: document.querySelector("#knowledge-source"),
  knowledgeContent: document.querySelector("#knowledge-content"),
};

function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setBusy(busy, label = "Run Agent") {
  state.busy = busy;
  ui.runButton.disabled = busy;
  ui.teamSelect.disabled = busy;
  ui.logout.disabled = busy;
  ui.runButton.querySelector("span").textContent = busy ? "Running…" : label;
  document.querySelectorAll("[data-approval]").forEach((button) => {
    button.disabled = busy || !canApprove();
  });
}

function canApprove() {
  const team = (state.user?.teams || []).find((item) => String(item.id) === String(state.teamId));
  return team?.role === "approver" || team?.role === "admin";
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(state.teamId ? {"X-WorkPilot-Team-Id": String(state.teamId)} : {}),
      ...(options.headers || {}),
    },
  });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`服务返回了无法解析的响应（HTTP ${response.status}）`);
  }
  if (!response.ok || body.success === false) {
    if (response.status === 401 && !path.startsWith("/auth/")) showLogin();
    const message = body.error?.message || body.detail || `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return body.data ?? body;
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll(".auth-mode-tab").forEach((tab) => {
    const active = tab.dataset.authMode === mode;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  const isRegister = mode === "register";
  ui.usernameHint.hidden = !isRegister;
  ui.passwordHint.hidden = !isRegister;
  ui.loginPassword.autocomplete = isRegister ? "new-password" : "current-password";
  ui.loginSubmit.textContent = isRegister ? "注册并开通沙箱" : "登录进入控制台";
  ui.loginError.textContent = "";
}

async function loadAuthOptions() {
  try {
    const opts = await requestJson("/auth/options");
    state.authOptions = opts;
    ui.guestLogin.hidden = !opts.allow_guest_demo;
    const registerTab = document.querySelector('[data-auth-mode="register"]');
    if (registerTab) registerTab.hidden = !opts.allow_self_register;
    const parts = [];
    if (opts.allow_guest_demo) parts.push(`访客含 ${opts.guest_run_limit} 次实时运行额度`);
    parts.push(opts.llm_configured ? "已配置大模型网关" : "当前为规则/回退模式");
    ui.authOptionsHint.textContent = parts.join(" · ");
  } catch {
    ui.authOptionsHint.textContent = "支持访客沙箱体验与个人账号登录";
  }
}

function updateGuestBanner() {
  const user = state.user;
  if (!user || !user.is_guest) {
    ui.guestPill.hidden = true;
    return;
  }
  ui.guestPill.hidden = false;
  const used = user.run_quota_used ?? 0;
  const limit = user.run_quota_limit ?? 10;
  const remaining = Math.max(0, limit - used);
  ui.guestQuotaText.textContent = `访客沙箱 · 剩余 ${remaining}/${limit} 次运行`;
}

function showLogin() {
  state.user = null;
  state.teamId = null;
  ui.loginScreen.hidden = false;
  ui.accountControls.hidden = true;
  ui.guestPill.hidden = true;
  ui.loginPassword.value = "";
}

function resetTeamView() {
  state.result = null;
  state.collaboration = null;
  state.runs = [];
  state.trace = [];
  ui.runTitle.textContent = "等待执行任务";
  ui.runStatus.textContent = "IDLE";
  ui.runStatus.className = "status-badge idle";
  ui.runRisk.textContent = "—";
  ui.runRisk.className = "risk-badge";
  ui.runId.textContent = ui.runIntent.textContent = ui.runRouting.textContent = ui.runSteps.textContent = "—";
  ui.planCount.textContent = ui.evidenceCount.textContent = "0";
  ui.contentView.replaceChildren(emptyBlock("点击示例场景或从左侧打开运行记录，查看分支协作、跨服务关联与证据核验。"));
  ui.approvalPanel.hidden = true;
  if (ui.pipelineBar) {
    ui.pipelineBar.hidden = true;
    ui.pipelineBar.replaceChildren();
  }
  state.selectedCrossFilter = null;
  renderTrace([]);
  renderRecentRuns();
}

function acceptUser(user) {
  state.user = user;
  ui.accountName.textContent = user.is_guest ? `${user.username}（访客）` : user.username;
  ui.teamSelect.replaceChildren();
  for (const team of user.teams || []) {
    const option = document.createElement("option");
    option.value = String(team.id);
    option.textContent = team.name;
    ui.teamSelect.append(option);
  }
  state.teamId = ui.teamSelect.value || null;
  ui.accountControls.hidden = false;
  ui.loginScreen.hidden = true;
  ui.runButton.disabled = !state.teamId;
  updateGuestBanner();
  resetTeamView();
  if (state.teamId) {
    loadBusinessData();
    loadRunHistory();
  } else {
    ui.dataList.replaceChildren(createElement("p", "empty-copy", "当前账号尚未加入团队。"));
    showToast("当前账号尚未加入团队，请联系管理员。", true);
  }
}

async function refreshProfile() {
  try {
    const user = await requestJson("/auth/me");
    state.user = user;
    ui.accountName.textContent = user.is_guest ? `${user.username}（访客）` : user.username;
    updateGuestBanner();
  } catch {
    // Ignore transient refresh failures.
  }
}

async function restoreSession() {
  loadAuthOptions();
  try {
    acceptUser(await requestJson("/auth/me"));
  } catch {
    showLogin();
  }
}

ui.guestLogin.addEventListener("click", async () => {
  ui.guestLogin.disabled = true;
  ui.loginError.textContent = "";
  try {
    const user = await requestJson("/auth/guest", { method: "POST" });
    acceptUser(user);
    showToast("已为你开通独立访客沙箱，可立即查看示例并运行调查。");
  } catch (error) {
    ui.loginError.textContent = error.message;
  } finally {
    ui.guestLogin.disabled = false;
  }
});

ui.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  ui.loginSubmit.disabled = true;
  ui.loginError.textContent = "";
  const endpoint = state.authMode === "register" ? "/auth/register" : "/auth/login";
  try {
    const user = await requestJson(endpoint, {
      method: "POST",
      body: JSON.stringify({
        username: ui.loginUsername.value.trim(),
        password: ui.loginPassword.value,
      }),
    });
    ui.loginPassword.value = "";
    acceptUser(user);
    if (state.authMode === "register") {
      showToast("注册成功，已自动开通你的个人沙箱团队。");
    }
  } catch (error) {
    ui.loginError.textContent = error.message;
  } finally {
    ui.loginSubmit.disabled = false;
  }
});

ui.logout.addEventListener("click", async () => {
  try {
    await requestJson("/auth/logout", { method: "POST" });
    resetTeamView();
    showLogin();
  } catch (error) {
    showToast(error.message, true);
  }
});

ui.teamSelect.addEventListener("change", () => {
  state.teamId = ui.teamSelect.value || null;
  resetTeamView();
  loadBusinessData();
  loadRunHistory();
});

ui.openUpgrade.addEventListener("click", () => {
  ui.upgradeFeedback.textContent = "";
  ui.upgradeFeedback.className = "import-feedback";
  ui.upgradeUsername.value = "";
  ui.upgradePassword.value = "";
  ui.upgradeDialog.showModal();
});

document.querySelector("#close-upgrade").addEventListener("click", () => {
  if (!state.upgrading) ui.upgradeDialog.close();
});
document.querySelector("#cancel-upgrade").addEventListener("click", () => {
  if (!state.upgrading) ui.upgradeDialog.close();
});

ui.upgradeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.upgrading) return;
  state.upgrading = true;
  ui.submitUpgrade.disabled = true;
  ui.upgradeFeedback.textContent = "正在绑定正式账号…";
  ui.upgradeFeedback.className = "import-feedback";
  try {
    const user = await requestJson("/auth/upgrade", {
      method: "POST",
      body: JSON.stringify({
        username: ui.upgradeUsername.value.trim(),
        password: ui.upgradePassword.value,
      }),
    });
    state.user = user;
    ui.accountName.textContent = user.username;
    updateGuestBanner();
    const option = ui.teamSelect.querySelector(`option[value="${state.teamId}"]`);
    if (option && user.teams?.[0]) option.textContent = user.teams[0].name;
    ui.upgradeDialog.close();
    showToast(`已升级为正式账号 ${user.username}，当前沙箱记录已保留。`);
  } catch (error) {
    ui.upgradeFeedback.textContent = error.message;
    ui.upgradeFeedback.className = "import-feedback error";
  } finally {
    state.upgrading = false;
    ui.submitUpgrade.disabled = false;
  }
});

async function checkHealth() {
  try {
    const health = await requestJson("/health");
    const connected = health.status === "ok" && health.database === "connected";
    ui.systemState.className = `system-state ${connected ? "connected" : "disconnected"}`;
    ui.systemStateLabel.textContent = connected ? "Operational" : "Database unavailable";
  } catch {
    ui.systemState.className = "system-state disconnected";
    ui.systemStateLabel.textContent = "Service unavailable";
  }
}

function setImportExample() {
  ui.importJson.value = JSON.stringify(importExamples[ui.importType.value], null, 2);
  const isLogs = ui.importType.value === "logs";
  ui.logFields.hidden = !isLogs;
  ui.knowledgeFields.hidden = isLogs;
  ui.logFields.querySelectorAll("input, select, textarea").forEach((field) => { field.disabled = !isLogs; });
  ui.knowledgeFields.querySelectorAll("input, select, textarea").forEach((field) => { field.disabled = isLogs; });
  ui.importFeedback.textContent = "";
  ui.importFeedback.className = "import-feedback";
}

function openImportDialog() {
  const uniqueSuffix = Date.now();
  ui.logRequestId.value = `manual-log-${uniqueSuffix}`;
  ui.knowledgeSource.value = `manual://knowledge/${uniqueSuffix}`;
  setImportExample();
  ui.importDialog.showModal();
}

function closeImportDialog() {
  if (!state.importing) ui.importDialog.close();
}

async function loadImportFile() {
  const file = ui.importFile.files?.[0];
  if (!file) return;
  try {
    ui.importJson.value = await file.text();
    ui.importFeedback.textContent = `已读取 ${file.name}`;
    ui.importFeedback.className = "import-feedback";
  } catch {
    ui.importFeedback.textContent = "无法读取所选文件。";
    ui.importFeedback.className = "import-feedback error";
  }
}

async function submitImport(event) {
  event.preventDefault();
  if (state.importing) return;
  let payload;
  try {
    if (event.submitter?.dataset.importMode === "batch") {
      payload = JSON.parse(ui.importJson.value);
      if (Array.isArray(payload)) payload = { items: payload };
      if (!payload || !Array.isArray(payload.items)) {
        throw new Error("JSON 顶层必须是数组，或包含 items 数组的对象。");
      }
    } else if (ui.importType.value === "logs") {
      payload = { items: [{
        service_name: ui.logServiceName.value,
        level: ui.logLevel.value,
        error_type: ui.logErrorType.value || null,
        message: ui.logMessage.value,
        stack_trace: ui.logStackTrace.value || null,
        request_id: ui.logRequestId.value,
        created_at: new Date().toISOString(),
      }] };
    } else {
      payload = { items: [{
        title: ui.knowledgeTitle.value,
        category: ui.knowledgeCategory.value || null,
        source: ui.knowledgeSource.value,
        content: ui.knowledgeContent.value,
      }] };
    }
  } catch (error) {
    ui.importFeedback.textContent = error.message;
    ui.importFeedback.className = "import-feedback error";
    return;
  }

  state.importing = true;
  document.querySelectorAll("[data-import-mode]").forEach((button) => { button.disabled = true; });
  ui.submitImport.querySelector("span").textContent = "Importing…";
  ui.importFeedback.textContent = "正在校验并写入数据库…";
  ui.importFeedback.className = "import-feedback";
  try {
    const result = await requestJson(`/ingestion/${ui.importType.value}`, {
      method: "POST",
      headers: { "X-Ingestion-Key": ui.importKey.value },
      body: JSON.stringify(payload),
    });
    ui.importFeedback.textContent = `完成：新建 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`;
    showToast(ui.importFeedback.textContent);
    await loadBusinessData(ui.importType.value === "logs" ? "logs" : "knowledge");
  } catch (error) {
    ui.importFeedback.textContent = error.message;
    ui.importFeedback.className = "import-feedback error";
  } finally {
    state.importing = false;
    document.querySelectorAll("[data-import-mode]").forEach((button) => { button.disabled = false; });
    ui.submitImport.querySelector("span").textContent = "添加这条数据";
  }
}

async function runAgent(event) {
  event.preventDefault();
  const query = ui.query.value.trim();
  if (!query || state.busy) return;

  setBusy(true);
  ui.runTitle.textContent = "正在执行 Agent…";
  ui.runStatus.textContent = "RUNNING";
  ui.runStatus.className = "status-badge idle";
  ui.approvalPanel.hidden = true;
  state.trace = [];
  renderTrace([]);
  let submitted = false;
  try {
    const accepted = await requestJson("/agent/runs/async", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ query }),
    });
    submitted = true;
    acceptResult({
      run_id: accepted.run_id,
      request_id: accepted.request_id,
      intent: null,
      status: accepted.status,
      queue_status: accepted.queue_status,
      final_answer: null,
      plan: [],
      evidence: [],
      routing_source: null,
      routing_confidence: null,
      planner_source: null,
      risk_level: null,
      risk_reasons: [],
      steps_executed: 0,
      mode: "multi",
      cross_service_links: [],
      cross_service_summary: null,
    }, query);
    const result = await streamAgentRun(accepted, query);
    await loadRunHistory();
    await refreshProfile();
    showToast(`Agent Run #${result.run_id} 已返回 ${result.status} 状态。`);
  } catch (error) {
    if (!submitted) ui.runTitle.textContent = "任务提交失败";
    ui.runStatus.textContent = submitted ? "进度中断 · 请刷新任务" : "提交失败";
    ui.runStatus.className = "status-badge failed";
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

function streamAgentRun(accepted, query) {
  return new Promise((resolve, reject) => {
    const eventsUrl = new URL(accepted.events_url, window.location.origin);
    if (state.teamId) eventsUrl.searchParams.set("team_id", state.teamId);
    const source = new EventSource(eventsUrl);
    let settled = false;

    if (accepted.queue_status === "queued") {
      ui.runStatus.textContent = "QUEUED";
    }
    source.addEventListener("attempt", () => {
      if (state.result?.run_id !== accepted.run_id) return;
      state.trace = [];
      renderPipeline();
      renderTrace();
    });

    source.addEventListener("progress", (event) => {
      const progress = JSON.parse(event.data);
      if (state.result?.run_id !== accepted.run_id) return;
      state.trace.push(progress);
      renderPipeline();
      renderTrace();
    });

    source.addEventListener("terminal", async (event) => {
      if (settled) return;
      settled = true;
      source.close();
      try {
        const terminal = JSON.parse(event.data);
        let result = terminal.result;
        if (!result && terminal.error) {
          throw new Error(`Agent 后台执行失败：${terminal.error}`);
        }
        if (!result) {
          const detail = await requestJson(`/agent/runs/${accepted.run_id}`);
          result = resultFromRunDetail(detail);
        }
        acceptResult(result, query);
        await loadTrace(accepted.run_id);
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });

    source.onerror = () => {
      if (settled) return;
      settled = true;
      source.close();
      reject(new Error("实时进度连接中断，请从运行历史查看任务终态。"));
    };
  });
}

function acceptResult(result, query) {
  state.result = result;
  state.collaboration = null;
  state.selectedCrossFilter = null;
  state.activeContent = "plan";
  const existing = state.runs.findIndex((item) => (item.result?.run_id || item.summary?.id) === result.run_id);
  const runEntry = { query, result, trace: [], summary: { id: result.run_id, status: result.status, intent: result.intent } };
  if (existing >= 0) state.runs.splice(existing, 1);
  state.runs.unshift(runEntry);
  state.runs = state.runs.slice(0, 8);
  renderResult();
  renderRecentRuns();
}

function renderResult() {
  const result = state.result;
  if (!result) return;

  const currentRun = state.runs.find((item) => (item.result?.run_id || item.summary?.id) === result.run_id);
  ui.runTitle.textContent = currentRun?.query || `Agent Run #${result.run_id}`;
  const reviewState = result.verifier?.status !== "completed" && result.verifier
    ? "REVIEW UNAVAILABLE"
    : result.verifier?.claims?.some((claim) => claim.support === "unsupported")
      ? "REVIEW ISSUES" : null;
  ui.runStatus.textContent = [result.queue_status || result.status, result.investigation_status === "partial" ? "PARTIAL" : null, reviewState]
    .filter(Boolean).join(" · ").replaceAll("_", " ").toUpperCase();
  ui.runStatus.className = `status-badge ${statusClass(result.status)}`;
  ui.runRisk.textContent = `${result.risk_level || "—"} RISK`;
  ui.runRisk.className = `risk-badge ${(result.risk_level || "").toLowerCase()}`;
  ui.runId.textContent = result.run_id;
  ui.runIntent.textContent = `${result.intent || "—"} · ${result.mode || "multi"}`;
  ui.runRouting.textContent = `${result.routing_source || "—"} · ${formatConfidence(result.routing_confidence)}`;
  ui.runSteps.textContent = `${result.steps_executed || 0} / ${(result.plan || []).length}`;
  ui.planCount.textContent = (result.plan || []).length;
  ui.evidenceCount.textContent = (result.evidence || []).length;

  const waiting = result.status === "waiting_approval";
  ui.approvalPanel.hidden = !waiting;
  if (waiting) {
    const reasons = result.risk_reasons || [];
    ui.approvalReason.textContent = reasons.length
      ? reasons.join("；")
      : "高风险计划尚未执行任何工具。";
    if (!canApprove()) ui.approvalReason.textContent += " 请联系本团队审批人处理。";
    document.querySelectorAll("[data-approval]").forEach((button) => {
      button.disabled = state.busy || !canApprove();
    });
  }
  document.querySelectorAll(".content-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.content === state.activeContent);
    button.setAttribute("aria-selected", String(button.dataset.content === state.activeContent));
  });
  renderPipeline();
  renderRunContent();
}

const PIPELINE_STAGES = [
  { id: "route", label: "路由 & 风控", short: "Route" },
  { id: "dispatch", label: "Supervisor 拆分", short: "Dispatch" },
  { id: "investigate", label: "并发分支取证", short: "Branches" },
  { id: "correlate", label: "跨服务关联", short: "Correlate" },
  { id: "verify", label: "独立证据核验", short: "Verify" },
  { id: "synthesize", label: "结论发布", short: "Answer" },
];

function computePipelineState(result, events) {
  const status = String(result?.status || "").toLowerCase();
  const isRunning = ["running", "queued"].includes(status);
  const isWaiting = status === "waiting_approval";
  const isFailed = ["failed", "rejected", "cancelled"].includes(status);
  const isDone = ["completed", "partial"].includes(status);

  const hasEvent = (pred) => events.some(pred);
  const routeDone = hasEvent((e) => ["intent_router", "planner", "risk_checker"].includes(e.node)) || Boolean(result?.intent);
  const dispatchDone = hasEvent((e) => ["tasks_dispatched", "specialist_dispatched"].includes(e.event_type)) || (result?.agent_tasks || []).length > 0;
  const investigateDone = hasEvent((e) => e.node === "service_investigator" || e.event_type === "tool_completed" || e.event_type === "specialist_result")
    || (result?.evidence || []).length > 0;
  const hasHandoff = hasEvent((e) => ["branch_handoff_dispatched", "followup_dispatched"].includes(e.event_type))
    || (result?.agent_tasks || []).some((t) => String(t.task_id || "").startsWith("handoff-"));
  const correlateDone = hasEvent((e) => ["cross_service_correlated", "branch_handoff_dispatched"].includes(e.event_type))
    || (result?.cross_service_links || []).length > 0 || Boolean(result?.cross_service_summary);
  const verifyDone = hasEvent((e) => ["review_completed", "review_failed"].includes(e.event_type) || e.node === "evidence_verifier")
    || Boolean(result?.verifier);
  const synthDone = hasEvent((e) => e.event_type === "results_merged") || (isDone && Boolean(result?.final_answer));

  const flags = {
    route: routeDone,
    dispatch: dispatchDone,
    investigate: investigateDone,
    correlate: correlateDone,
    verify: verifyDone,
    synthesize: synthDone,
  };

  let activeId = null;
  if (isRunning) {
    if (!routeDone) activeId = "route";
    else if (!dispatchDone) activeId = "dispatch";
    else if (!correlateDone && !verifyDone) activeId = investigateDone ? "investigate" : "investigate";
    else if (correlateDone && !verifyDone) activeId = hasHandoff ? "correlate" : "verify";
    else if (verifyDone && !synthDone) activeId = "synthesize";
    else activeId = "synthesize";
  }

  const stageStates = PIPELINE_STAGES.map((stage) => {
    let stateName = "pending";
    if (isWaiting) {
      if (stage.id === "route") stateName = "done";
      else if (stage.id === "dispatch") stateName = "waiting";
    } else if (isRunning) {
      if (stage.id === activeId) stateName = "active";
      else if (flags[stage.id]) stateName = "done";
    } else if (isDone) {
      if (stage.id === "correlate" && !correlateDone) stateName = "skipped";
      else if (stage.id === "verify" && result?.verifier?.status && result.verifier.status !== "completed") stateName = "warning";
      else if (flags[stage.id] || stage.id === "synthesize" || stage.id === "route") stateName = "done";
      else stateName = "skipped";
    } else if (isFailed) {
      if (flags[stage.id]) stateName = "done";
      else if (!activeId) {
        activeId = stage.id;
        stateName = "failed";
      }
    }
    return { ...stage, stateName, hasHandoff: stage.id === "correlate" && hasHandoff };
  });

  const lastEvent = events.length ? events[events.length - 1] : null;
  return { stageStates, isRunning, isWaiting, lastEvent };
}

function renderPipeline() {
  if (!ui.pipelineBar) return;
  const result = state.result;
  if (!result) {
    ui.pipelineBar.hidden = true;
    ui.pipelineBar.replaceChildren();
    return;
  }
  ui.pipelineBar.hidden = false;
  ui.pipelineBar.replaceChildren();

  const events = state.trace || [];
  const { stageStates, isRunning, isWaiting, lastEvent } = computePipelineState(result, events);

  const track = createElement("div", "pipeline-track");
  stageStates.forEach((stage, idx) => {
    const step = createElement("div", `pipeline-step ${stage.stateName}`);
    const dot = createElement("span", "pipeline-dot", stage.stateName === "done" ? "✓" : stage.stateName === "failed" ? "!" : String(idx + 1));
    const label = createElement("span", "pipeline-label", stage.hasHandoff ? "关联 + Handoff" : stage.label);
    step.append(dot, label);
    track.append(step);
  });
  ui.pipelineBar.append(track);

  if (isRunning) {
    const ticker = createElement("div", "pipeline-ticker");
    const pulse = createElement("span", "ticker-pulse");
    const detailText = lastEvent
      ? `正在执行：${humanize(lastEvent.node)} · ${lastEvent.event_type}${lastEvent.tool_name ? ` (${lastEvent.tool_name})` : ""} · 已接收 ${events.length} 条实时事件`
      : (result.queue_status === "queued" ? "任务已进入异步队列，等待 Worker 认领执行…" : "正在初始化 Multi-Agent 编排流水线…");
    ticker.append(pulse, createElement("span", "", detailText));
    ui.pipelineBar.append(ticker);
  } else if (isWaiting) {
    const ticker = createElement("div", "pipeline-ticker waiting");
    ticker.append(createElement("span", "", "流水线已暂停在风险审批节点，批准后将自动继续执行。"));
    ui.pipelineBar.append(ticker);
  }
}

function renderRunContent() {
  ui.contentView.replaceChildren();
  const result = state.result;
  if (!result) return;

  if (state.activeContent === "plan") {
    renderPlan(
      result.plan || [],
      result.agent_tasks || [],
      result.tool_budget,
      result.verifier,
      result.cross_service_links || [],
      result.cross_service_summary,
      result.model_budget,
    );
  } else if (state.activeContent === "evidence") {
    renderEvidence(result.evidence || []);
  } else if (state.activeContent === "collaboration") {
    renderCollaboration();
  } else {
    renderAnswer(result.final_answer);
  }
}

function jumpToEvidence(evidenceId) {
  state.activeContent = "evidence";
  state.highlightEvidenceId = evidenceId;
  renderResult();
  requestAnimationFrame(() => {
    const target = document.getElementById(`evidence-card-${evidenceId}`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("flash-highlight");
      setTimeout(() => target.classList.remove("flash-highlight"), 2200);
    }
  });
}

function makeEvidencePill(evidenceId) {
  const pill = createElement("button", "evidence-pill", evidenceId);
  pill.type = "button";
  pill.title = "点击查看对应原始证据";
  pill.addEventListener("click", () => jumpToEvidence(evidenceId));
  return pill;
}

function appendBudgetBar(container, label, used, limit) {
  const row = createElement("div", "budget-meter");
  const header = createElement("div", "budget-meter-head");
  header.append(createElement("span", "", label), createElement("strong", "", `${used} / ${limit}`));
  const track = createElement("div", "budget-track");
  const fill = createElement("div", "budget-fill");
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  fill.style.width = `${pct}%`;
  if (pct >= 90) fill.classList.add("high");
  track.append(fill);
  row.append(header, track);
  container.append(row);
}

const relationLabels = {
  shared_request_id: "共享 request_id",
  dependency_mention: "上下游依赖提及",
  temporal_overlap: "时间窗重合",
  handoff_followup: "跨分支协同补查",
};

const confidenceLabels = {
  confirmed_link: "已确认关联",
  suspected_link: "疑似依赖",
  temporal_coincidence: "时间共现",
};

function buildCrossServiceGraph(crossLinks, tasks, onSelectFilter) {
  const serviceMap = new Map();
  const ensureService = (name) => {
    if (!name) return;
    if (!serviceMap.has(name)) {
      serviceMap.set(name, { name, status: "completed", evidenceCount: 0, hasHandoff: false });
    }
    return serviceMap.get(name);
  };

  tasks.forEach((task) => {
    const svc = ensureService(task.service);
    if (!svc) return;
    svc.evidenceCount += (task.evidence_ids || []).length;
    if (String(task.task_id || "").startsWith("handoff-")) svc.hasHandoff = true;
    if (task.status === "failed") svc.status = "failed";
    else if (task.status === "partial" && svc.status !== "failed") svc.status = "partial";
  });
  crossLinks.forEach((link) => {
    ensureService(link.source_service);
    ensureService(link.target_service);
  });

  const nodes = [...serviceMap.values()];
  if (nodes.length < 2) return null;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}, text = null) => {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    if (text !== null) el.textContent = text;
    return el;
  };

  const pairTotals = new Map();
  crossLinks.forEach((link) => {
    if (!link.source_service || !link.target_service || link.source_service === link.target_service) return;
    const pairKey = [link.source_service, link.target_service].sort().join("::");
    pairTotals.set(pairKey, (pairTotals.get(pairKey) || 0) + 1);
  });
  const maxPairTotal = Math.max(1, ...pairTotals.values());

  const width = 720;
  const height = nodes.length === 2
    ? Math.max(204, 108 + maxPairTotal * 44)
    : nodes.length === 3
      ? Math.max(256, 176 + maxPairTotal * 32)
      : 268;
  const nodeW = 178;
  const nodeH = 56;
  const positions = new Map();

  if (nodes.length === 2) {
    positions.set(nodes[0].name, { x: 145, y: height / 2 });
    positions.set(nodes[1].name, { x: width - 145, y: height / 2 });
  } else if (nodes.length === 3) {
    positions.set(nodes[0].name, { x: 135, y: 74 });
    positions.set(nodes[1].name, { x: width - 135, y: 74 });
    positions.set(nodes[2].name, { x: width / 2, y: 184 });
  } else {
    const cols = Math.min(3, Math.ceil(nodes.length / 2));
    nodes.forEach((node, idx) => {
      const row = Math.floor(idx / cols);
      const col = idx % cols;
      const countInRow = row === 0 ? cols : nodes.length - cols;
      const spacing = (width - 140) / Math.max(1, countInRow);
      const x = 70 + spacing * (col + 0.5);
      const y = row === 0 ? 72 : 186;
      positions.set(node.name, { x, y });
    });
  }

  const wrap = createElement("div", "causal-graph-wrap");
  const svg = svgEl("svg", {
    class: "causal-graph-svg",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "跨服务因果与分支协同关系图",
  });

  const defs = svgEl("defs");
  const markerSpecs = [
    ["arrow-confirmed", "#42d99b"],
    ["arrow-suspected", "#4cb8ff"],
    ["arrow-temporal", "#f4bd62"],
    ["arrow-handoff", "#5aa8ff"],
  ];
  markerSpecs.forEach(([id, color]) => {
    const marker = svgEl("marker", {
      id,
      viewBox: "0 0 10 10",
      refX: "8.5",
      refY: "5",
      markerWidth: "6",
      markerHeight: "6",
      orient: "auto-start-reverse",
    });
    marker.append(svgEl("path", { d: "M 0 1.2 L 9 5 L 0 8.8 z", fill: color }));
    defs.append(marker);
  });
  svg.append(defs);

  const pairCounts = new Map();
  crossLinks.forEach((link, idx) => {
    const a = positions.get(link.source_service);
    const b = positions.get(link.target_service);
    if (!a || !b || link.source_service === link.target_service) return;

    const [canonFrom, canonTo] = [link.source_service, link.target_service].sort();
    const pairKey = `${canonFrom}::${canonTo}`;
    const seen = pairCounts.get(pairKey) || 0;
    pairCounts.set(pairKey, seen + 1);
    const total = pairTotals.get(pairKey) || 1;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    const ca = positions.get(canonFrom);
    const cb = positions.get(canonTo);
    const cdx = cb.x - ca.x;
    const cdy = cb.y - ca.y;
    const cdist = Math.hypot(cdx, cdy) || 1;
    const nx = -cdy / cdist;
    const ny = cdx / cdist;

    const laneStep = total >= 3 ? 84 : 72;
    const offset = (seen - (total - 1) / 2) * laneStep;
    const anchorShift = Math.max(-18, Math.min(18, offset * 0.22));

    const padStart = Math.abs(ux) > 0.65 ? nodeW / 2 + 6 : nodeH / 2 + 8;
    const padEnd = padStart + 6;
    const sx = a.x + ux * padStart + nx * anchorShift;
    const sy = a.y + uy * padStart + ny * anchorShift;
    const ex = b.x - ux * padEnd + nx * anchorShift;
    const ey = b.y - uy * padEnd + ny * anchorShift;

    const mx = (sx + ex) / 2 + nx * offset;
    const my = (sy + ey) / 2 + ny * offset;

    const isHandoff = link.relation_type === "handoff_followup";
    const styleKind = isHandoff
      ? "handoff"
      : link.confidence === "confirmed_link"
        ? "confirmed"
        : link.confidence === "suspected_link"
          ? "suspected"
          : "temporal";

    const isSelected = state.selectedCrossFilter?.type === "edge" && state.selectedCrossFilter.index === idx;
    const edgeGroup = svgEl("g", {
      class: `graph-edge ${styleKind}${isSelected ? " selected" : ""}`,
      tabindex: "0",
      role: "button",
      "aria-label": `${link.source_service} 到 ${link.target_service}：${relationLabels[link.relation_type] || link.relation_type}`,
    });

    edgeGroup.append(svgEl("path", {
      class: "graph-edge-hit",
      d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    }));
    const directed = isDirectedLink(link);
    const edgePathAttrs = {
      class: "graph-edge-path",
      d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    };
    if (directed) edgePathAttrs["marker-end"] = `url(#arrow-${styleKind})`;
    edgeGroup.append(svgEl("path", edgePathAttrs));
    if (!directed) {
      const dotColor = styleKind === "confirmed" ? "#42d99b" : "#f4bd62";
      edgeGroup.append(svgEl("circle", { cx: sx.toFixed(1), cy: sy.toFixed(1), r: 3.2, fill: dotColor }));
      edgeGroup.append(svgEl("circle", { cx: ex.toFixed(1), cy: ey.toFixed(1), r: 3.2, fill: dotColor }));
    }

    const lx = (sx + 2 * mx + ex) / 4;
    const ly = (sy + 2 * my + ey) / 4;
    const labelText = relationLabels[link.relation_type] || link.relation_type;
    const cjkCount = (labelText.match(/[\u4e00-\u9fff]/g) || []).length;
    const asciiCount = labelText.length - cjkCount;
    const textWidth = cjkCount * 12 + asciiCount * 7.2;
    const pillW = Math.max(88, Math.round(textWidth + 24));
    edgeGroup.append(svgEl("rect", {
      class: "graph-edge-pill",
      x: (lx - pillW / 2).toFixed(1),
      y: (ly - 12).toFixed(1),
      width: pillW,
      height: 24,
      rx: 12,
    }));
    edgeGroup.append(svgEl("text", {
      class: "graph-edge-label",
      x: lx.toFixed(1),
      y: ly.toFixed(1),
      "text-anchor": "middle",
      "dominant-baseline": "central",
    }, labelText));

    const toggleEdge = () => {
      const sep = isDirectedLink(link) ? "→" : "↔";
      const next = isSelected ? null : { type: "edge", index: idx, label: `${link.source_service} ${sep} ${link.target_service}` };
      onSelectFilter(next);
    };
    edgeGroup.addEventListener("click", toggleEdge);
    edgeGroup.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleEdge();
      }
    });
    svg.append(edgeGroup);
  });

  nodes.forEach((node) => {
    const pos = positions.get(node.name);
    if (!pos) return;
    const isSelected = state.selectedCrossFilter?.type === "service" && state.selectedCrossFilter.service === node.name;
    const g = svgEl("g", {
      class: `graph-node ${node.status}${isSelected ? " selected" : ""}`,
      transform: `translate(${(pos.x - nodeW / 2).toFixed(1)}, ${(pos.y - nodeH / 2).toFixed(1)})`,
      tabindex: "0",
      role: "button",
      "aria-label": `筛选与 ${node.name} 相关的线索`,
    });

    g.append(svgEl("rect", {
      class: "graph-node-box",
      width: nodeW,
      height: nodeH,
      rx: 10,
    }));
    g.append(svgEl("circle", {
      class: `graph-node-dot ${node.status}`,
      cx: 16,
      cy: 20,
      r: 4.5,
    }));
    const displayName = node.name.length > 20 ? `${node.name.slice(0, 19)}…` : node.name;
    g.append(svgEl("text", {
      class: "graph-node-title",
      x: 28,
      y: 24,
    }, displayName));
    const subText = `EV ×${node.evidenceCount}${node.hasHandoff ? " · 协同补查" : ""}`;
    g.append(svgEl("text", {
      class: "graph-node-sub",
      x: 28,
      y: 42,
    }, subText));

    const toggleNode = () => {
      const next = isSelected ? null : { type: "service", service: node.name, label: node.name };
      onSelectFilter(next);
    };
    g.addEventListener("click", toggleNode);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleNode();
      }
    });
    svg.append(g);
  });

  wrap.append(svg);

  const legend = createElement("div", "causal-graph-legend");
  legend.append(
    createElement("span", "legend-item confirmed", "无向实线 · 共享 request_id"),
    createElement("span", "legend-item suspected", "有向虚线 · 显式依赖提及"),
    createElement("span", "legend-item temporal", "无向点线 · 时间共现"),
    createElement("span", "legend-item handoff", "有向蓝线 · Handoff 协同补查"),
  );
  if (state.selectedCrossFilter) {
    const clearBtn = createElement("button", "graph-clear-btn", `已筛选：${state.selectedCrossFilter.label} ×`);
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => onSelectFilter(null));
    legend.append(clearBtn);
  }
  wrap.append(legend);
  return wrap;
}

function isDirectedLink(link) {
  if (typeof link?.details?.directed === "boolean") return link.details.directed;
  return ["dependency_mention", "handoff_followup"].includes(link?.relation_type);
}

function summarizeAnswerPreview(rawText) {
  if (!rawText) return "";
  const lines = String(rawText)
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,4}\s*/, "").replace(/^[-*]\s+/, "").replace(/\*\*/g, "").trim())
    .filter((line) => line && !(line.endsWith("：") && line.length <= 24));
  const snippet = lines.slice(0, 2).join(" ");
  return snippet.length > 180 ? `${snippet.slice(0, 179)}…` : snippet;
}

function renderPlan(
  plan,
  tasks = [],
  budget = null,
  verifier = null,
  crossLinks = [],
  crossSummary = null,
  modelBudget = null,
) {
  if (state.result?.final_answer) {
    const banner = createElement("section", "conclusion-banner");
    const head = createElement("div", "conclusion-banner-head");
    const left = createElement("div", "conclusion-banner-title");
    left.append(createElement("span", "eyebrow", "EXECUTIVE SUMMARY"), createElement("strong", "", "排查结论速览"));
    const actions = createElement("div", "conclusion-banner-actions");
    if (verifier?.claims?.length) {
      const supported = verifier.claims.filter((c) => c.support === "supported").length;
      const unverified = verifier.claims.filter((c) => c.support === "unverified").length;
      const unsupported = verifier.claims.filter((c) => c.support === "unsupported").length;
      actions.append(createElement("span", "badge-tag confirmed_link", `${supported} 已支持`));
      if (unverified) actions.append(createElement("span", "badge-tag temporal_coincidence", `${unverified} 待核验`));
      if (unsupported) actions.append(createElement("span", "claim-support unsupported", `${unsupported} 未支持`));
    }
    const openAns = createElement("button", "secondary-button compact-btn", "查看完整报告 →");
    openAns.type = "button";
    openAns.addEventListener("click", () => {
      state.activeContent = "answer";
      renderResult();
    });
    actions.append(openAns);
    head.append(left, actions);
    const preview = createElement("p", "conclusion-banner-copy");
    appendRichInline(preview, summarizeAnswerPreview(state.result.final_answer));
    banner.append(head, preview);
    ui.contentView.append(banner);
  }

  if (budget || modelBudget) {
    const meters = createElement("div", "budget-strip");
    if (budget) appendBudgetBar(meters, "Tool Budget", budget.used, budget.limit);
    if (modelBudget) appendBudgetBar(meters, "Model Calls", modelBudget.used, modelBudget.limit);
    ui.contentView.append(meters);
  }

  if (crossSummary || crossLinks.length) {
    const box = createElement("section", "section-card cross-card");
    const head = createElement("div", "section-card-head");
    head.append(createElement("strong", "", "跨服务因果图与分支交互"));
    head.append(createElement("span", "count-pill", `${crossLinks.length} 条线索`));
    box.append(head);
    if (crossSummary) {
      box.append(createElement("p", "cross-summary", crossSummary));
    }

    const graph = buildCrossServiceGraph(crossLinks, tasks, (nextFilter) => {
      state.selectedCrossFilter = nextFilter;
      renderRunContent();
    });
    if (graph) box.append(graph);

    if (crossLinks.length) {
      const list = createElement("div", "cross-links-list");
      const filter = state.selectedCrossFilter;
      const visibleLinks = crossLinks
        .map((link, idx) => ({ link, idx }))
        .filter(({ link, idx }) => {
          if (!filter) return true;
          if (filter.type === "edge") return idx === filter.index;
          if (filter.type === "service") {
            return link.source_service === filter.service || link.target_service === filter.service;
          }
          return true;
        });

      visibleLinks.forEach(({ link }) => {
        const card = createElement("article", `cross-link-item ${link.confidence || ""}${filter ? " highlighted" : ""}`);
        const top = createElement("div", "cross-link-top");
        top.append(
          createElement("span", "cross-route", `${link.source_service} ${isDirectedLink(link) ? "──▶" : "↔"} ${link.target_service}`),
          createElement("span", `badge-tag ${link.confidence || ""}`, `${relationLabels[link.relation_type] || link.relation_type} · ${confidenceLabels[link.confidence] || link.confidence}`),
        );
        card.append(top, createElement("p", "cross-link-body", link.summary));
        if ((link.evidence_ids || []).length) {
          const refs = createElement("div", "pill-row");
          link.evidence_ids.forEach((eid) => refs.append(makeEvidencePill(eid)));
          card.append(refs);
        }
        list.append(card);
      });
      box.append(list);
    }
    ui.contentView.append(box);
  }

  if (tasks.length) {
    const section = createElement("section", "section-card");
    const head = createElement("div", "section-card-head");
    head.append(createElement("strong", "", "分支 Agent 执行状态"));
    head.append(createElement("span", "count-pill", `${tasks.length} 个任务`));
    section.append(head);

    const grid = createElement("div", "branch-grid");
    tasks.forEach((task) => {
      const card = createElement("article", `branch-card ${statusClass(task.status)}`);
      const isHandoff = String(task.task_id || "").startsWith("handoff-");
      const top = createElement("div", "branch-top");
      top.append(createElement("strong", "", task.service));
      const tag = createElement("span", `status-badge ${statusClass(task.status)}`, task.status.toUpperCase());
      top.append(tag);
      card.append(top);

      const meta = createElement("div", "branch-meta");
      meta.append(createElement("span", "", `${task.agent_id} (${task.task_id})${isHandoff ? " · 协同补查" : ""}`));
      meta.append(createElement("span", "", `证据 ${task.evidence_ids.length} · 尝试 ${task.attempts_used} 次 · ${task.stop_reason}`));
      card.append(meta);

      if (task.summary) {
        card.append(createElement("p", "branch-summary", task.summary));
      }
      if ((task.gaps || []).length) {
        card.append(createElement("p", "branch-note warning", `缺口：${task.gaps.join("；")}`));
      }
      if ((task.errors || []).length) {
        card.append(createElement("p", "branch-note danger", `错误：${task.errors.join(", ")}`));
      }
      grid.append(card);
    });
    section.append(grid);
    ui.contentView.append(section);
  }

  if (verifier) {
    const section = createElement("section", "section-card");
    const head = createElement("div", "section-card-head");
    head.append(createElement("strong", "", "Evidence Verifier 独立核验"));
    head.append(createElement("span", `status-badge ${verifier.status === "completed" ? "completed" : "failed"}`, verifier.status.toUpperCase()));
    section.append(head);
    if (verifier.error) section.append(createElement("p", "branch-note danger", verifier.error));
    if ((verifier.claims || []).length) {
      const list = createElement("div", "verifier-grid");
      const typeLabel = { fact: "事实", hypothesis: "假设", recommendation: "建议" };
      const supportLabel = { supported: "SUPPORTED", unverified: "UNVERIFIED", unsupported: "UNSUPPORTED" };
      verifier.claims.forEach((claim) => {
        const card = createElement("article", `claim-card ${claim.support}`);
        const top = createElement("div", "claim-top");
        top.append(
          createElement("span", `claim-support ${claim.support}`, supportLabel[claim.support] || claim.support),
          createElement("span", "claim-type", typeLabel[claim.claim_type] || claim.claim_type),
          createElement("span", "claim-id", claim.claim_id),
        );
        card.append(top, createElement("p", "claim-text", claim.text));
        if (claim.reason) card.append(createElement("p", "claim-reason", `核验说明：${claim.reason}`));
        if ((claim.evidence_ids || []).length) {
          const refs = createElement("div", "pill-row");
          claim.evidence_ids.forEach((eid) => refs.append(makeEvidencePill(eid)));
          card.append(refs);
        }
        list.append(card);
      });
      section.append(list);
    }
    ui.contentView.append(section);
  }

  if (!plan.length) {
    ui.contentView.append(emptyBlock(state.result?.status === "running"
      ? "任务排队或执行中，计划在结果发布后显示。"
      : "当前没有已发布的工具计划。"));
    return;
  }

  const planSection = createElement("section", "section-card");
  const head = createElement("div", "section-card-head");
  head.append(createElement("strong", "", "工具执行轨迹"));
  head.append(createElement("span", "count-pill", `${plan.length} 步`));
  planSection.append(head);

  const list = createElement("ol", "plan-list");
  plan.forEach((step, index) => {
    const item = createElement("li", "plan-step");
    item.append(createElement("span", "step-number", String(index + 1)));
    const body = createElement("div", "step-body");
    body.append(createElement("strong", "", humanize(step.tool)));
    body.append(createElement("div", "json-preview", JSON.stringify(step.inputs || {})));
    item.append(body);
    list.append(item);
  });
  planSection.append(list);
  ui.contentView.append(planSection);
}

function appendRichInline(parent, text) {
  const tokenPattern = /\[(?:证据[:：\s]+([^\]]+)|(EV-[A-Za-z0-9_-]+))\]|`([^`]+)`|\*\*([^*]+)\*\*/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    if (match[1] || match[2]) {
      const rawIds = match[1] || match[2];
      const ids = rawIds.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
      const wrap = createElement("span", "inline-citations");
      ids.forEach((id) => wrap.append(makeEvidencePill(id)));
      parent.append(wrap);
    } else if (match[3]) {
      parent.append(createElement("code", "inline-code", match[3]));
    } else if (match[4]) {
      const strong = createElement("strong");
      appendRichInline(strong, match[4]);
      parent.append(strong);
    }
    lastIndex = tokenPattern.lastIndex;
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)));
  }
}

function buildMarkdownReport(result, rawAnswer) {
  const currentRun = state.runs.find((item) => (item.result?.run_id || item.summary?.id) === result?.run_id);
  const lines = [
    `# WorkPilot 故障排查报告 #${result?.run_id ?? "—"}`,
    "",
    `- **任务描述**：${currentRun?.query || "—"}`,
    `- **状态 / 风险**：${result?.status || "—"} / ${result?.risk_level || "—"}`,
    `- **路由 / 模式**：${result?.intent || "—"} (${result?.mode || "multi"})`,
    `- **导出时间**：${formatBeijing(new Date().toISOString())}`,
    "",
  ];
  const verifier = result?.verifier;
  if (verifier && (
    verifier.status !== "completed"
    || !verifier.claims?.length
    || verifier.claims.every((c) => c.support === "unsupported")
  )) {
    lines.push("> 注意：本次独立证据核验未完成或未通过，未输出未核验的模型因果推断，请以原始证据为准。", "");
  }
  if (result?.cross_service_summary || (result?.cross_service_links || []).length) {
    lines.push("## 跨服务关联摘要", "");
    if (result.cross_service_summary) lines.push(result.cross_service_summary, "");
    (result.cross_service_links || []).forEach((link) => {
      const sep = isDirectedLink(link) ? "→" : "↔";
      lines.push(`- **${link.source_service} ${sep} ${link.target_service}** (${relationLabels[link.relation_type] || link.relation_type} · ${confidenceLabels[link.confidence] || link.confidence})：${link.summary} [${(link.evidence_ids || []).join(", ")}]`);
    });
    lines.push("");
  }
  lines.push("## 最终排查结论", "", String(rawAnswer || ""), "");
  if (result?.verifier?.claims?.length) {
    lines.push("## Evidence Verifier 核验清单", "");
    result.verifier.claims.forEach((claim) => {
      lines.push(`- [${String(claim.support || "").toUpperCase()}] (${claim.claim_id}) ${claim.text}${claim.evidence_ids?.length ? ` — 证据: ${claim.evidence_ids.join(", ")}` : ""}`);
    });
    lines.push("");
  }
  if ((result?.evidence || []).length) {
    lines.push("## 原始证据索引", "");
    result.evidence.forEach((ev, idx) => {
      const eid = ev.evidence_id || `Evidence-${idx + 1}`;
      const count = (ev.output?.items || []).length;
      lines.push(`- **${eid}** · ${ev.service || "unknown"} · ${ev.tool || ev.source || "result"}（${count} 条记录）`);
    });
    lines.push("");
  }
  return lines.join("\n");
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderAnswer(rawText) {
  if (!rawText) {
    ui.contentView.append(emptyBlock("当前没有最终回答。"));
    return;
  }

  const toolbar = createElement("div", "answer-toolbar");
  const stats = createElement("div", "answer-toolbar-stats");
  const verifier = state.result?.verifier;
  if (verifier?.claims?.length) {
    const supported = verifier.claims.filter((c) => c.support === "supported").length;
    const unverified = verifier.claims.filter((c) => c.support === "unverified").length;
    const unsupported = verifier.claims.filter((c) => c.support === "unsupported").length;
    stats.append(createElement("span", "badge-tag confirmed_link", `核验支持 ${supported}`));
    if (unverified) stats.append(createElement("span", "badge-tag temporal_coincidence", `待核验 ${unverified}`));
    if (unsupported) stats.append(createElement("span", "claim-support unsupported", `未支持 ${unsupported}`));
  }
  stats.append(createElement("span", "count-pill", `证据 ${(state.result?.evidence || []).length} 条`));

  const actions = createElement("div", "answer-toolbar-actions");
  const copyBtn = createElement("button", "secondary-button compact-btn", "复制回答");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(String(rawText));
      showToast("已复制最终回答到剪贴板。");
    } catch {
      showToast("浏览器未允许访问剪贴板。", true);
    }
  });
  const exportBtn = createElement("button", "secondary-button compact-btn");
  exportBtn.type = "button";
  const dlIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const dlUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
  dlUse.setAttribute("href", "#icon-download");
  dlIcon.append(dlUse);
  exportBtn.append(dlIcon, createElement("span", "", "导出报告 (.md)"));
  exportBtn.addEventListener("click", () => {
    const md = buildMarkdownReport(state.result, rawText);
    downloadTextFile(`workpilot-run-${state.result?.run_id || "report"}.md`, md);
    showToast("已导出 Markdown 排查报告。");
  });
  actions.append(copyBtn, exportBtn);
  toolbar.append(stats, actions);
  ui.contentView.append(toolbar);

  const container = createElement("div", "answer-structured");
  const lines = String(rawText).split(/\r?\n/);
  let currentCard = null;
  let currentList = null;
  let currentListTag = null;
  let inCodeBlock = false;
  let codeLines = [];

  const ensureCard = (heading) => {
    currentList = null;
    currentListTag = null;
    currentCard = createElement("section", "answer-section");
    if (heading) currentCard.append(createElement("h3", "answer-heading", heading));
    container.append(currentCard);
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        if (!currentCard) ensureCard("调查结论摘要");
        currentList = null;
        currentListTag = null;
        const pre = createElement("pre", "answer-code");
        pre.append(createElement("code", "", codeLines.join("\n")));
        currentCard.append(pre);
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }
    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }
    if (!trimmed) {
      currentList = null;
      currentListTag = null;
      continue;
    }

    const mdHeading = trimmed.match(/^#{1,4}\s+(.+)$/);
    const isColonHeading = trimmed.endsWith("：") && !trimmed.startsWith("-") && !trimmed.startsWith("*") && !/^\d+\.\s/.test(trimmed) && trimmed.length <= 28;
    if (mdHeading) {
      ensureCard(mdHeading[1].replace(/\*\*/g, "").trim());
      continue;
    }
    if (isColonHeading) {
      ensureCard(trimmed.slice(0, -1));
      continue;
    }
    if (!currentCard) ensureCard("调查结论摘要");

    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      const wantTag = olMatch ? "ol" : "ul";
      if (!currentList || currentListTag !== wantTag) {
        currentList = createElement(wantTag, `answer-list${olMatch ? " ordered" : ""}`);
        currentListTag = wantTag;
        currentCard.append(currentList);
      }
      const li = createElement("li");
      appendRichInline(li, (ulMatch || olMatch)[1]);
      currentList.append(li);
    } else if (trimmed.startsWith("> ")) {
      currentList = null;
      currentListTag = null;
      const quote = createElement("blockquote", "answer-quote");
      appendRichInline(quote, trimmed.slice(2));
      currentCard.append(quote);
    } else {
      currentList = null;
      currentListTag = null;
      const p = createElement("p", "answer-para");
      appendRichInline(p, trimmed);
      currentCard.append(p);
    }
  }
  if (inCodeBlock && codeLines.length) {
    if (!currentCard) ensureCard("调查结论摘要");
    const pre = createElement("pre", "answer-code");
    pre.append(createElement("code", "", codeLines.join("\n")));
    currentCard.append(pre);
  }
  ui.contentView.append(container);
}

function renderEvidence(evidence) {
  if (!evidence.length) {
    ui.contentView.append(emptyBlock("这次运行没有产生可展示的证据。"));
    return;
  }
  const list = createElement("div", "evidence-list");
  evidence.forEach((item, index) => {
    const eid = item.evidence_id || `Evidence-${index + 1}`;
    const card = createElement("article", "evidence-item");
    card.id = `evidence-card-${eid}`;
    if (state.highlightEvidenceId === eid) card.classList.add("flash-highlight");

    const head = createElement("div", "evidence-head");
    head.append(
      createElement("strong", "", `${eid}`),
      createElement("span", "evidence-badges", `${item.service || "unknown"} · ${humanize(item.tool || item.source || "result")}`),
    );
    card.append(head);

    const items = item.output?.items || [];
    const ids = item.source_record_ids || items.map((r) => r.id ?? r.document_id).filter((id) => id != null);
    card.append(createElement("p", "evidence-source", `原始记录 ID：${ids.join(", ") || "无"} · 状态：${item.result_status || (items.length ? "success_with_data" : "empty_success")}`));

    if (!items.length) {
      card.append(createElement("p", "evidence-empty-note", "0 条匹配记录（空结果仅代表未检索到，不代表服务健康）。"));
    } else {
      const preview = createElement("div", "evidence-preview-list");
      items.slice(0, 4).forEach((rec) => {
        const row = createElement("div", "evidence-record");
        if (item.tool === "query_error_logs") {
          const top = createElement("div", "evidence-record-top");
          top.append(
            createElement("span", `level-pill level-${String(rec.level || "info").toLowerCase()}`, rec.level || "LOG"),
            createElement("code", "", rec.error_type || "ERROR"),
            createElement("code", "req-chip", rec.request_id || "no-request-id"),
          );
          row.append(top, createElement("p", "", rec.message || ""), createElement("small", "", formatBeijing(rec.created_at)));
        } else if (item.tool === "search_tickets") {
          const top = createElement("div", "evidence-record-top");
          top.append(
            createElement("strong", "", `#${rec.id} ${rec.title || ""}`),
            createElement("span", "req-chip", `${rec.priority || ""} · ${rec.status || ""}`),
          );
          row.append(top, createElement("p", "", rec.content || ""));
          if (rec.resolution) row.append(createElement("small", "resolution-line", `处置方案：${rec.resolution}`));
        } else if (item.tool === "search_knowledge") {
          const top = createElement("div", "evidence-record-top");
          top.append(
            createElement("strong", "", rec.title || "知识文档"),
            createElement("span", "req-chip", `${rec.category || "doc"} · score ${rec.score ?? "—"}`),
          );
          row.append(top, createElement("p", "", rec.excerpt || rec.content || ""));
        } else {
          row.append(createElement("p", "", prettyJson(rec)));
        }
        preview.append(row);
      });
      card.append(preview);
    }

    const rawDetails = createElement("details", "evidence-raw");
    rawDetails.append(createElement("summary", "", "查看原始结构化 JSON"), createElement("pre", "", prettyJson(item)));
    card.append(rawDetails);
    list.append(card);
  });
  ui.contentView.append(list);
}

async function submitApproval(action) {
  if (!state.result || state.busy) return;
  setBusy(true);
  try {
    const result = await requestJson(`/agent/runs/${state.result.run_id}/approval`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    const entry = state.runs.find((item) => (item.result?.run_id || item.summary?.id) === result.run_id);
    const query = entry?.query || ui.query.value.trim();
    acceptResult(result, query);
    await loadTrace(result.run_id);
    await loadRunHistory();
    showToast(`审批动作 ${action} 已处理。`);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function loadTrace(runId) {
  try {
    const trace = await requestJson(`/agent/runs/${runId}/trace`);
    if (state.result?.run_id !== runId) return;
    state.trace = trace.events || [];
    const entry = state.runs.find((item) => (item.result?.run_id || item.summary?.id) === runId);
    if (entry) entry.trace = state.trace;
    renderPipeline();
    renderTrace();
  } catch (error) {
    state.trace = [];
    renderTrace();
    showToast(`Trace 加载失败：${error.message}`, true);
  }
}

async function loadRunHistory() {
  try {
    const page = await requestJson("/agent/runs?page=1&page_size=8");
    state.historyTotal = page.total;
    state.runs = page.items.map((summary) => {
      const previous = state.runs.find((entry) => (entry.result?.run_id || entry.summary?.id) === summary.id);
      return { query: summary.user_query, summary, result: previous?.result || null, trace: previous?.trace || [] };
    });
    renderRecentRuns();
    const linkedRun = new URLSearchParams(window.location.search).get("run_id");
    if (!state.result && /^[1-9]\d*$/.test(linkedRun || "")) {
      await openHistoricRun({ summary: { id: Number(linkedRun) } });
    } else if (!state.result && state.runs.length > 0) {
      await openHistoricRun(state.runs[0]);
    }
  } catch (error) {
    renderRecentRuns();
    showToast(`运行历史加载失败：${error.message}`, true);
  }
}

async function openHistoricRun(entry) {
  const runId = entry.summary.id;
  try {
    const detail = await requestJson(`/agent/runs/${runId}`);
    const result = resultFromRunDetail(detail);
    entry.result = result;
    entry.query = detail.user_query;
    state.result = result;
    state.collaboration = null;
    state.activeContent = "plan";
    renderResult();
    renderRecentRuns();
    setMobileView("workspace");
    await loadTrace(runId);
  } catch (error) {
    showToast(`运行详情加载失败：${error.message}`, true);
  }
}

function resultFromRunDetail(detail) {
  return {
    run_id: detail.id,
    request_id: detail.request_id,
    intent: detail.intent,
    status: detail.status,
    queue_status: detail.queue_status,
    final_answer: detail.final_answer,
    plan: detail.plan,
    evidence: detail.evidence,
    routing_source: detail.routing_source,
    routing_confidence: detail.routing_confidence,
    planner_source: detail.planner_source,
    risk_level: detail.risk_level,
    risk_reasons: detail.risk_reasons,
    steps_executed: detail.steps_executed,
    mode: detail.mode,
    agent_tasks: detail.agent_tasks,
    investigation_status: detail.investigation_status,
    tool_budget: detail.tool_budget,
    verifier: detail.verifier,
    model_budget: detail.model_budget,
    cross_service_links: detail.cross_service_links || [],
    cross_service_summary: detail.cross_service_summary || null,
  };
}

const handlingLabels = { open: "待认领", in_progress: "处理中", resolved: "已处理" };
const feedbackLabels = { unreviewed: "待人工核实", supported: "人工认为证据支持", needs_correction: "需要修正", inconclusive: "证据不足" };
const originLabels = { synthetic: "合成案例", local_test: "本地真实测试", external: "外部数据", unspecified: "未标记来源" };

async function loadCollaboration() {
  const runId = state.result?.run_id;
  const teamId = state.teamId;
  if (!runId) return;
  try {
    const data = await requestJson(`/agent/runs/${runId}/collaboration`);
    if (state.teamId !== teamId || state.result?.run_id !== runId) return;
    state.collaboration = data;
    if (state.activeContent === "collaboration") renderRunContent();
  } catch (error) {
    if (state.teamId !== teamId || state.result?.run_id !== runId) return;
    if (state.activeContent !== "collaboration") return;
    ui.contentView.replaceChildren(emptyBlock(`协作记录加载失败：${error.message}`));
  }
}

function reviewSelect(id, values, selected) {
  const select = createElement("select");
  select.id = id;
  for (const [value, text] of Object.entries(values)) {
    const option = createElement("option", "", text);
    option.value = value;
    option.selected = String(selected ?? "") === value;
    select.append(option);
  }
  return select;
}

function renderCollaboration() {
  const data = state.collaboration;
  const section = createElement("section", "collaboration");
  ui.contentView.append(section);
  section.append(createElement("strong", "", "团队调查与交接"),
    createElement("p", "review-hint", `执行状态：${state.result.queue_status || state.result.status}。人工处理状态独立保存，任务完成不代表根因已经确认。`));
  const refresh = createElement("button", "secondary-button", "刷新任务与协作");
  refresh.type = "button";
  refresh.addEventListener("click", async () => {
    const runId = state.result.run_id;
    const teamId = state.teamId;
    refresh.disabled = true;
    try {
      const detail = await requestJson(`/agent/runs/${runId}`);
      if (state.teamId !== teamId || state.result?.run_id !== runId) return;
      state.result = resultFromRunDetail(detail);
      await loadCollaboration();
      await loadTrace(runId);
      await loadRunHistory();
      renderResult();
    } catch (error) { showToast(error.message, true); }
    finally { refresh.disabled = false; }
  });
  section.append(refresh);
  if (!data) {
    section.append(createElement("p", "", "正在加载负责人、反馈和备注…"));
    return;
  }
  const incident = data.incident;
  section.append(createElement("p", "review-origin", incident
    ? `告警来源：${incident.source} / ${incident.event_id} · ${originLabels[incident.source_kind]}（提交方声明） · ${incident.payload.alert_name}`
    : "此任务没有告警来源标记；不计入真实案例。"));

  const issues = [];
  if (data.feedback === "unreviewed") issues.push("调查结论尚待人工核实。");
  for (const task of state.result.agent_tasks || []) {
    if (task.status !== "completed") issues.push(`${task.service}：${task.status}；${(task.errors || []).join("，") || task.stop_reason || "请核对证据缺口"}`);
  }
  if (state.result.verifier?.status !== "completed") issues.push("未取得完整核验结果，请核对原始记录。");
  for (const claim of state.result.verifier?.claims || []) {
    if (claim.support !== "supported") issues.push(`${claim.support}：${claim.text}`);
  }
  const pending = createElement("div", "review-pending");
  pending.append(createElement("strong", "", "待确认事项"));
  for (const issue of issues.length ? issues : ["当前无自动标出的缺口；人工反馈不等于独立根因验证。"]) {
    pending.append(createElement("p", "", issue));
  }
  section.append(pending);

  const form = createElement("form", "review-form");
  const memberChoices = { "": "未分配" };
  for (const member of data.members) memberChoices[member.id] = member.username;
  if (data.owner_user_id && !data.members.some((member) => member.id === data.owner_user_id)) {
    memberChoices[data.owner_user_id] = `原负责人 #${data.owner_user_id}（已离开团队，请重新分配）`;
  }
  const owner = reviewSelect("review-owner", memberChoices, data.owner_user_id);
  const handling = reviewSelect("review-status", handlingLabels, data.handling_status);
  const feedback = reviewSelect("review-feedback", feedbackLabels, data.feedback);
  for (const [title, control] of [["负责人", owner], ["人工处理状态", handling], ["结果反馈", feedback]]) {
    const label = createElement("label", "", title);
    label.append(control);
    form.append(label);
  }
  const claim = createElement("button", "secondary-button", "由我认领");
  claim.type = "button";
  claim.addEventListener("click", () => { owner.value = String(state.user.id); handling.value = "in_progress"; });
  const noteLabel = createElement("label", "", "处理说明 / 新备注");
  const note = createElement("textarea");
  note.id = "review-note";
  note.rows = 3;
  note.maxLength = 4000;
  note.placeholder = "记录已核对的事实、需要补查的事项或交接说明";
  noteLabel.append(note);
  const save = createElement("button", "primary-button", "保存协作记录");
  save.type = "submit";
  save.disabled = state.collaborationBusy;
  form.append(claim, noteLabel, save);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.collaborationBusy) return;
    const runId = data.run_id;
    const teamId = state.teamId;
    state.collaborationBusy = true;
    save.disabled = true;
    try {
      const updated = await requestJson(`/agent/runs/${runId}/collaboration`, {
        method: "PATCH", body: JSON.stringify({
          expected_version: data.version,
          owner_user_id: owner.value ? Number(owner.value) : null,
          handling_status: handling.value,
          feedback: feedback.value,
          note: note.value.trim(),
        }),
      });
      if (state.teamId !== teamId || state.result?.run_id !== runId) return;
      state.collaboration = updated;
      state.collaborationBusy = false;
      renderRunContent();
      showToast("协作记录已保存。");
    } catch (error) { showToast(error.message, true); }
    finally { state.collaborationBusy = false; save.disabled = false; }
  });
  section.append(form);
  const history = createElement("div", "review-history");
  history.append(createElement("strong", "", `交接记录（最近 ${data.notes.length} / ${data.notes_total} 条）`));
  const nameFor = (id) => data.members.find((member) => member.id === id)?.username || `用户 #${id}`;
  for (const item of data.notes) {
    const row = createElement("article");
    row.append(createElement("small", "", `v${item.version} · ${nameFor(item.actor_user_id)} · ${formatBeijing(item.created_at)}`),
      createElement("p", "", `${handlingLabels[item.handling_status]} · ${feedbackLabels[item.feedback]} · 负责人：${item.owner_user_id ? nameFor(item.owner_user_id) : "未分配"}`),
      createElement("p", "review-note", item.note || "（仅更新状态）"));
    history.append(row);
  }
  section.append(history);
  const stats = createElement("details", "review-statistics");
  stats.append(createElement("summary", "", "团队案例统计（按提交方声明来源分组）"));
  stats.addEventListener("toggle", async () => {
    if (!stats.open || stats.dataset.loaded) return;
    try {
      const summary = await requestJson("/investigations/summary");
      stats.dataset.loaded = "true";
      stats.append(createElement("p", "review-hint", "仅统计执行状态和人工反馈；不计算根因准确率。未标记任务单独统计。"));
      for (const group of summary.groups) stats.append(createElement("p", "", `${originLabels[group.source_kind]} · ${group.execution_status} · ${feedbackLabels[group.feedback]}：${group.count}`));
    } catch (error) { showToast(error.message, true); }
  });
  section.append(stats);
}

function renderTrace(events = state.trace) {
  const filter = ui.traceFilter.value;
  const filtered = events.filter((event) => traceMatches(event, filter));
  ui.traceList.replaceChildren();
  ui.traceCount.textContent = events.length;
  ui.traceLatency.textContent = events.reduce((total, event) => total + (event.latency_ms || 0), 0);

  if (!filtered.length) {
    const empty = createElement("div", "trace-empty");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#icon-trace");
    icon.append(use);
    empty.append(icon, createElement("strong", "", events.length ? "没有匹配的事件" : "Trace 尚未生成"));
    empty.append(createElement("p", "", events.length
      ? "切换筛选条件查看其他 Trace。"
      : "运行 Agent 后可查看节点、分支交接、工具、SQL、检索与 LLM 事件。"));
    ui.traceList.append(empty);
    return;
  }

  filtered.forEach((event) => ui.traceList.append(buildTraceEvent(event)));
  ui.traceList.scrollTop = ui.traceList.scrollHeight;
}

function buildTraceEvent(event) {
  const isCross = ["cross_service_correlated", "branch_handoff_dispatched"].includes(event.event_type)
    || String(event.input_json?.task_id || "").startsWith("handoff-");
  const details = createElement("details", `trace-event ${statusClass(event.status)}${isCross ? " cross-event" : ""}`);
  if (["failed", "interrupted"].includes(event.status)) details.open = true;
  const summary = document.createElement("summary");
  summary.append(
    createElement("span", "trace-step", String(event.step)),
    createElement("span", "trace-node", humanize(event.node)),
    createElement("span", "trace-type", event.event_type),
    createElement("span", "trace-time", `${event.latency_ms} ms`),
  );
  const detail = createElement("div", "trace-detail");
  const facts = createElement("div", "trace-facts");
  appendFact(facts, "Status", event.status);
  appendFact(facts, "Intent", event.intent || "—");
  appendFact(facts, "Tool", event.tool_name || "—");
  appendFact(facts, "Model", event.model || "—");
  appendFact(facts, "北京时间", formatBeijing(event.created_at));
  detail.append(facts);
  if (event.error) detail.append(createElement("div", "trace-error", event.error));

  const payload = compactObject({
    input: event.input_json,
    output: event.output_json,
    tool_input: event.tool_input,
    tool_output_summary: event.tool_output_summary,
    sql: event.sql,
    sql_guard_result: event.sql_guard_result,
    retrieval_result: event.retrieval_result,
    tokens: event.tokens_json,
    created_at_utc: event.created_at,
  });
  detail.append(createElement("pre", "trace-json", prettyJson(payload)));
  details.append(summary, detail);
  return details;
}

function appendFact(container, label, value) {
  const item = document.createElement("div");
  item.append(createElement("span", "", label), createElement("code", "", String(value)));
  container.append(item);
}

function traceMatches(event, filter) {
  if (filter === "all") return true;
  if (filter === "failed") return event.status === "failed";
  if (filter === "cross_service") {
    return ["cross_service_correlated", "branch_handoff_dispatched"].includes(event.event_type)
      || String(event.input_json?.task_id || "").startsWith("handoff-");
  }
  if (filter === "tool") return event.event_type.startsWith("tool_") || event.node === "mcp_client";
  return event.event_type === filter || event.node === filter;
}

async function loadBusinessData(type = state.activeData) {
  state.activeData = type;
  document.querySelectorAll(".data-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.dataType === type);
  });
  ui.dataList.replaceChildren(createElement("p", "loading-copy", "正在读取业务数据…"));
  try {
    if (type === "tickets") {
      const page = await requestJson("/tickets?page=1&page_size=20");
      state.tickets = page.items || [];
      ui.ticketCount.textContent = page.total;
      renderTickets(page);
    } else if (type === "logs") {
      const page = await requestJson("/logs?page=1&page_size=20&sort_by=added");
      state.logs = page.items || [];
      ui.logCount.textContent = page.total;
      renderLogs(page);
    } else if (type === "knowledge") {
      const page = await requestJson("/knowledge?page=1&page_size=20");
      state.knowledge = page.items || [];
      ui.knowledgeCount.textContent = page.total;
      renderKnowledge(page);
    } else if (type === "services") {
      await renderServices();
    }
  } catch (error) {
    ui.dataList.replaceChildren(createElement("p", "empty-copy", `读取失败：${error.message}`));
  }
}

function renderTickets(page) {
  ui.dataListTitle.textContent = "最近工单";
  ui.dataListMeta.textContent = `${page.total} total`;
  ui.dataList.replaceChildren();
  if (!page.items.length) {
    ui.dataList.append(createElement("p", "empty-copy", "数据库中还没有工单。"));
    return;
  }
  page.items.forEach((ticket) => {
    const row = createElement("details", "data-row knowledge-row");
    const summary = document.createElement("summary");
    summary.append(createElement("strong", "", `#${ticket.id} ${ticket.title}`));
    const meta = createElement("span", "row-meta");
    meta.append(createElement("span", "", ticket.service_name || ticket.category));
    meta.append(createElement("span", "", `${ticket.priority} · ${ticket.status}`));
    summary.append(meta, createElement("span", "row-time", formatBeijing(ticket.created_at)));
    row.append(summary);

    const detail = createElement("div", "knowledge-detail");
    detail.append(createElement("p", "", ticket.content));
    if (ticket.resolution) detail.append(createElement("small", "", `处理结论：${ticket.resolution}`));
    const askBtn = createElement("button", "secondary-button", "带入工作区排查");
    askBtn.type = "button";
    askBtn.addEventListener("click", () => useBusinessQuery(`分析工单 #${ticket.id}（${ticket.service_name || "未知服务"}）：${ticket.title}`));
    detail.append(askBtn);
    row.append(detail);
    ui.dataList.append(row);
  });
}

function renderLogs(page) {
  ui.dataListTitle.textContent = "最近添加的日志";
  ui.dataListMeta.textContent = `${page.total} total`;
  ui.dataList.replaceChildren();
  if (!page.items.length) {
    ui.dataList.append(createElement("p", "empty-copy", "数据库中还没有日志。"));
    return;
  }
  page.items.forEach((log) => {
    const row = createElement("details", "data-row log-row knowledge-row");
    const summary = document.createElement("summary");
    summary.append(createElement("strong", `level-${String(log.level).toLowerCase()}`, `${log.level} · ${log.service_name} · ${log.error_type || "LOG"}`));
    summary.append(createElement("span", "row-message", log.message));
    summary.append(createElement("span", "row-time", `${log.request_id || "无请求 ID"} · ${formatBeijing(log.created_at)}`));
    row.append(summary);

    const detail = createElement("div", "knowledge-detail");
    if (log.stack_trace) detail.append(createElement("small", "", `Stack: ${log.stack_trace}`));
    const askBtn = createElement("button", "secondary-button", "排查此服务日志");
    askBtn.type = "button";
    askBtn.addEventListener("click", () => useBusinessQuery(`分析 ${log.service_name} 的 ${log.error_type || log.level} 日志（request_id=${log.request_id || "未知"}）并给出排查方案`));
    detail.append(askBtn);
    row.append(detail);
    ui.dataList.append(row);
  });
}

async function renderServices() {
  if (!state.tickets.length || !state.logs.length) {
    const [ticketPage, logPage] = await Promise.all([
      requestJson("/tickets?page=1&page_size=100"),
      requestJson("/logs?page=1&page_size=100"),
    ]);
    state.tickets = ticketPage.items || [];
    state.logs = logPage.items || [];
    ui.ticketCount.textContent = ticketPage.total;
    ui.logCount.textContent = logPage.total;
  }
  const services = new Map();
  state.tickets.forEach((ticket) => {
    if (ticket.service_name) services.set(ticket.service_name, (services.get(ticket.service_name) || 0) + 1);
  });
  state.logs.forEach((log) => {
    services.set(log.service_name, (services.get(log.service_name) || 0) + 1);
  });
  ui.dataListTitle.textContent = "已发现服务";
  ui.dataListMeta.textContent = `${services.size} services`;
  ui.serviceCount.textContent = services.size;
  ui.dataList.replaceChildren();
  if (!services.size) {
    ui.dataList.append(createElement("p", "empty-copy", "当前业务数据中没有服务名称。"));
    return;
  }
  [...services.entries()].sort((a, b) => b[1] - a[1]).forEach(([service, count]) => {
    const row = createElement("button", "data-row");
    row.type = "button";
    row.append(createElement("strong", "", service));
    row.append(createElement("span", "", `${count} 条关联记录`));
    row.addEventListener("click", () => useBusinessQuery(`分析 ${service} 最近的故障，结合日志、工单和知识库给出结论`));
    ui.dataList.append(row);
  });
}

function renderKnowledge(page) {
  ui.dataListTitle.textContent = "知识文档";
  ui.dataListMeta.textContent = `${page.total} total`;
  ui.dataList.replaceChildren();
  if (!page.items.length) {
    ui.dataList.append(createElement("p", "empty-copy", "数据库中还没有知识文档。"));
    return;
  }
  page.items.forEach((doc) => {
    const row = createElement("details", "data-row knowledge-row");
    const summary = document.createElement("summary");
    summary.append(createElement("strong", "", doc.title));
    summary.append(createElement("span", "row-time", `${doc.category || "未分类"} · ${formatBeijing(doc.updated_at)}`));
    row.append(summary);
    const content = createElement("div", "knowledge-detail");
    content.append(createElement("p", "", doc.content));
    content.append(createElement("small", "", `来源：${doc.source || "未设置"}`));
    const searchButton = createElement("button", "secondary-button", "用 Agent 检索");
    searchButton.type = "button";
    searchButton.addEventListener("click", () => useBusinessQuery(`检索知识库中的 ${doc.title}`));
    content.append(searchButton);
    row.append(content);
    ui.dataList.append(row);
  });
}

function useBusinessQuery(query) {
  ui.query.value = query;
  updateQueryCount();
  setMobileView("workspace");
  ui.query.focus();
}

function renderRecentRuns() {
  ui.runCount.textContent = state.historyTotal || state.runs.length;
  ui.recentRuns.replaceChildren();
  if (!state.runs.length) {
    ui.recentRuns.append(createElement("p", "empty-copy", "数据库中还没有 Agent 运行记录。"));
    return;
  }
  state.runs.forEach((entry) => {
    const runId = entry.result?.run_id || entry.summary.id;
    const button = createElement("button", `recent-run${state.result?.run_id === runId ? " active" : ""}`);
    button.type = "button";
    button.append(createElement("strong", "", entry.query));
    button.append(createElement("span", "", `#${runId} · ${entry.summary.status} · ${entry.summary.intent || "—"} · ${formatBeijing(entry.summary.started_at)}`));
    button.addEventListener("click", () => openHistoricRun(entry));
    ui.recentRuns.append(button);
  });
}

function setMobileView(view) {
  ui.shell.dataset.mobileActive = view;
  document.querySelectorAll(".mobile-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.mobileView === view);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateQueryCount() {
  ui.queryCount.textContent = ui.query.value.length;
}

function emptyBlock(message) {
  const block = createElement("div", "empty-state");
  block.append(createElement("strong", "", message));
  return block;
}

function prettyJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function compactObject(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined));
}

function humanize(value) {
  return String(value || "—")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

const beijingDateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatBeijing(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : `${beijingDateTime.format(date)} 北京时间`;
}

function formatConfidence(value) {
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "—";
}

function statusClass(value) {
  const normalized = String(value || "").toLowerCase();
  return ["completed", "failed", "waiting_approval", "success", "interrupted", "partial"].includes(normalized)
    ? normalized
    : "idle";
}

let toastTimer;
function showToast(message, error = false) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.className = `toast visible${error ? " error" : ""}`;
  toastTimer = setTimeout(() => {
    ui.toast.className = "toast";
  }, 4200);
}

ui.form.addEventListener("submit", runAgent);
ui.importForm.addEventListener("submit", submitImport);
ui.importType.addEventListener("change", setImportExample);
ui.importFile.addEventListener("change", loadImportFile);
document.querySelector("#open-import").addEventListener("click", openImportDialog);
document.querySelector("#close-import").addEventListener("click", closeImportDialog);
document.querySelector("#cancel-import").addEventListener("click", closeImportDialog);
ui.query.addEventListener("input", updateQueryCount);
ui.query.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    ui.form.requestSubmit();
  }
});
ui.traceFilter.addEventListener("change", () => renderTrace());
document.querySelector("#refresh-data").addEventListener("click", () => loadBusinessData());
document.querySelector("#copy-run-id").addEventListener("click", async () => {
  if (!state.result) return;
  try {
    await navigator.clipboard.writeText(String(state.result.run_id));
    showToast("Run ID 已复制。");
  } catch {
    showToast("浏览器未允许访问剪贴板。", true);
  }
});
document.querySelectorAll(".auth-mode-tab").forEach((button) => {
  button.addEventListener("click", () => setAuthMode(button.dataset.authMode));
});
document.querySelectorAll(".scenario-chip").forEach((button) => {
  button.addEventListener("click", () => useBusinessQuery(button.dataset.scenario));
});
document.querySelectorAll(".data-tab").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".data-tab").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    loadBusinessData(button.dataset.dataType);
  });
});
document.querySelectorAll(".content-tab").forEach((button) => {
  button.addEventListener("click", () => {
    state.activeContent = button.dataset.content;
    renderResult();
    if (state.activeContent === "collaboration" && state.result) loadCollaboration();
  });
});
document.querySelectorAll("[data-approval]").forEach((button) => {
  button.addEventListener("click", () => submitApproval(button.dataset.approval));
});
document.querySelectorAll(".mobile-tab").forEach((button) => {
  button.addEventListener("click", () => setMobileView(button.dataset.mobileView));
});

updateQueryCount();
checkHealth();
restoreSession();
