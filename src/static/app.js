const STATUS_LABELS = {
  planning: "规划中",
  in_progress: "进行中",
  blocked: "阻塞中",
  review: "待评审",
  paused: "已暂停",
  done: "已完成",
  cancelled: "已取消",
};

const CATEGORY_LABELS = {
  requirement: "需求开发",
  cr: "代码评审",
  oncall: "运维值班",
  analysis: "数据统计",
  unclassified: "待分类",
};

const EMPTY_FILTERS = {
  status: "", category: "", priority: "", stale: false, blocked: false, active: false, q: "",
};
const ACTIVE_STATUSES = new Set(["planning", "in_progress", "blocked", "review", "paused"]);
const searchText = new WeakMap();

const state = {
  view: "overview",
  boardMode: "kanban",
  snapshot: null,
  csrfToken: "",
  filters: { ...EMPTY_FILTERS },
  filteredTasks: [],
  selectedTaskIndex: -1,
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

async function fetchJson(url, opts) {
  const resp = await fetch(url, opts);
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

function applyTaskFilters(tasks) {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  return tasks.filter((t) => {
    if (f.status && t.status !== f.status) return false;
    if (f.category && t.category !== f.category) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.stale && !t.is_stale_7d) return false;
    if (f.blocked && !(t.status === "blocked" || (t.blockers && t.blockers.length > 0))) return false;
    if (f.active && !ACTIVE_STATUSES.has(t.status)) return false;
    if (q) {
      if (!searchText.has(t)) {
        searchText.set(t, [t.id, t.title, t.owner, t.goal, ...(t.components || [])].join(" ").toLowerCase());
      }
      if (!searchText.get(t).includes(q)) return false;
    }
    return true;
  });
}

function buildFilterQueryString() {
  const p = new URLSearchParams();
  const f = state.filters;
  if (f.status) p.set("status", f.status);
  if (f.category) p.set("category", f.category);
  if (f.priority) p.set("priority", f.priority);
  if (f.stale) p.set("stale", "1");
  if (f.blocked) p.set("blocked", "1");
  if (f.active) p.set("active", "1");
  if (f.q.trim()) p.set("q", f.q.trim());
  return p.toString();
}

function switchView(viewName, nextFilters) {
  state.view = viewName;
  if (nextFilters) state.filters = { ...EMPTY_FILTERS, ...nextFilters };
  document.querySelectorAll("#nav-tabs button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
    btn.setAttribute("aria-pressed", String(btn.dataset.view === viewName));
  });
  render();
}

function renderOverview(root, snap) {
  const ov = snap.overview || {};
  const cardsGrid = el("div", "grid-4");

  const metrics = [
    { label: "活跃任务", val: ov.active || 0, filter: { active: true } },
    { label: "阻塞中", val: ov.blocked || 0, filter: { blocked: true } },
    { label: "待评审", val: ov.review || 0, filter: { status: "review" } },
    { label: "满7天未更新待跟进", val: ov.stale_7d || 0, filter: { stale: true } },
  ];

  for (const m of metrics) {
    const card = el("button", "card metric-card");
    card.appendChild(el("div", "muted", m.label));
    card.appendChild(el("div", "metric-num", m.val));
    card.addEventListener("click", () => switchView("board", m.filter));
    cardsGrid.appendChild(card);
  }
  root.appendChild(cardsGrid);

  const distGrid = el("div", "grid-2");

  const catCard = el("div", "card");
  catCard.appendChild(el("h3", "", "任务主类分布"));
  const catEntries = Object.entries(ov.by_category || {});
  for (const [k, v] of catEntries) {
    const row = el("div", "");
    const btn = el("button", "", `${CATEGORY_LABELS[k] || k} (${k}): ${v}`);
    btn.style.margin = "4px 6px 4px 0";
    btn.addEventListener("click", () => switchView("board", { category: k }));
    row.appendChild(btn);
    catCard.appendChild(row);
  }
  distGrid.appendChild(catCard);

  const stCard = el("div", "card");
  stCard.appendChild(el("h3", "", "任务状态分布"));
  for (const [k, v] of Object.entries(ov.by_status || {})) {
    const btn = el("button", "", `${STATUS_LABELS[k] || k} (${k}): ${v}`);
    btn.style.margin = "4px 6px 4px 0";
    btn.addEventListener("click", () => switchView("board", { status: k }));
    stCard.appendChild(btn);
  }
  distGrid.appendChild(stCard);
  root.appendChild(distGrid);

  const issues = snap.data_issues || [];
  const issueCard = el("div", "card");
  issueCard.appendChild(el("h3", "", `数据问题清单 (${issues.length})`));
  if (issues.length === 0) {
    issueCard.appendChild(el("div", "muted", "当前采集未发现损坏或超限文件。"));
  } else {
    for (const iss of issues) {
      const box = el("div", "issue-box");
      box.appendChild(el("strong", "", `[${iss.code}] ${iss.file || iss.task_id || ""}`));
      box.appendChild(el("div", "", iss.message));
      issueCard.appendChild(box);
    }
  }
  root.appendChild(issueCard);
}

function appendTable(root, table) {
  const wrapper = el("div", "table-scroll");
  wrapper.appendChild(table);
  root.appendChild(wrapper);
}

function renderBoard(root, snap) {
  const tasks = snap.tasks || [];
  const bar = el("div", "toolbar");
  const summary = el("div", "board-summary");
  const count = el("span");
  count.setAttribute("role", "status");
  const results = el("div");
  const modeBtn = el("button");
  const resetBtn = el("button", "", "重置筛选");
  const csvBtn = el("button", "", "导出当前筛选 CSV");
  const qInput = el("input");
  const controls = new Map();
  const toggles = new Map();

  function update() {
    for (const [key, select] of controls) select.value = state.filters[key];
    for (const [key, button] of toggles) button.setAttribute("aria-pressed", String(state.filters[key]));
    modeBtn.textContent = state.boardMode === "kanban" ? "切换表格视图" : "切换看板视图";
    const filtered = applyTaskFilters(tasks);
    count.textContent = `显示 ${filtered.length} / ${tasks.length} 条任务`;
    csvBtn.disabled = !filtered.length;
    renderBoardResults(results, filtered, tasks.length);
  }

  qInput.type = "search";
  qInput.placeholder = "搜索 ID、标题、负责人、目标或组件";
  qInput.setAttribute("aria-label", "搜索任务");
  qInput.value = state.filters.q;
  qInput.addEventListener("input", () => {
    state.filters.q = qInput.value;
    update();
  });
  bar.appendChild(qInput);

  for (const [key, label, options] of [
    ["status", "状态", STATUS_LABELS],
    ["category", "主类", CATEGORY_LABELS],
    ["priority", "优先级", { P0: "P0", P1: "P1", P2: "P2", P3: "P3" }],
  ]) {
    const select = el("select");
    select.setAttribute("aria-label", label);
    select.add(new Option(`全部${label}`, ""));
    for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
    select.addEventListener("change", () => {
      state.filters[key] = select.value;
      update();
    });
    controls.set(key, select);
    bar.appendChild(select);
  }

  for (const [key, label] of [["active", "仅活跃"], ["blocked", "有阻塞"], ["stale", "7 天未更新"]]) {
    const button = el("button", "", label);
    button.addEventListener("click", () => {
      state.filters[key] = !state.filters[key];
      update();
    });
    toggles.set(key, button);
    bar.appendChild(button);
  }

  resetBtn.addEventListener("click", () => {
    state.filters = { ...EMPTY_FILTERS };
    qInput.value = "";
    update();
    qInput.focus();
  });
  modeBtn.addEventListener("click", () => {
    state.boardMode = state.boardMode === "kanban" ? "table" : "kanban";
    update();
  });
  csvBtn.addEventListener("click", () => {
    const qs = buildFilterQueryString();
    window.location.href = `/api/export.csv${qs ? "?" + qs : ""}`;
  });

  bar.appendChild(resetBtn);
  summary.append(count, modeBtn, csvBtn);
  root.append(bar, summary, results);
  update();
}

function renderBoardResults(root, filtered, total) {
  root.replaceChildren();
  state.filteredTasks = filtered;
  if (!filtered.length) {
    root.appendChild(el("div", "card", total
      ? "没有符合条件的任务。请调整关键词或重置筛选。"
      : "当前快照没有任务。用 wb new 创建任务后刷新快照。"));
    return;
  }

  if (state.boardMode === "kanban") {
    const kanban = el("div", "kanban");
    const columns = new Map(Object.keys(STATUS_LABELS).map((key) => [key, []]));
    for (const task of filtered) {
      if (!columns.has(task.status)) columns.set(task.status, []);
      columns.get(task.status).push(task);
    }
    state.filteredTasks = Array.from(columns.values()).flat();
    for (const [status, tasks] of columns) {
      if (!tasks.length) continue;
      const col = el("div", "kanban-col");
      col.dataset.status = status;
      const heading = el("h3");
      heading.append(el("span", "", STATUS_LABELS[status] || status), el("span", "muted", tasks.length));
      col.appendChild(heading);
      for (const t of tasks) {
        const card = el("button", "task-card");
        card.appendChild(el("strong", "", `${t.id} · ${t.title}`));
        card.appendChild(el("div", "muted", `${t.priority} | ${CATEGORY_LABELS[t.category] || t.category} | ${t.owner || "-"}`));
        if (t.is_stale_7d) card.appendChild(el("span", "pill pill-warn", `停滞 ${t.stale_days} 天`));
        if (t.blockers?.length) card.appendChild(el("span", "pill pill-danger", `阻塞 ${t.blockers.length}`));
        card.addEventListener("click", () => openTaskDrawerById(t.id));
        col.appendChild(card);
      }
      kanban.appendChild(col);
    }
    root.appendChild(kanban);
  } else {
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    for (const colName of ["ID", "标题", "状态", "优先级", "主类", "负责人", "停滞天数", "更新时间"]) {
      hr.appendChild(el("th", "", colName));
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el("tbody");
    for (const t of state.filteredTasks) {
      const tr = el("tr");
      tr.className = "task-row";
      const id = el("td");
      id.appendChild(el("button", "task-link", t.id));
      tr.appendChild(id);
      tr.appendChild(el("td", "", t.title));
      tr.appendChild(el("td", "", STATUS_LABELS[t.status] || t.status));
      tr.appendChild(el("td", "", t.priority));
      tr.appendChild(el("td", "", CATEGORY_LABELS[t.category] || t.category));
      tr.appendChild(el("td", "", t.owner || "-"));
      tr.appendChild(el("td", "", String(t.stale_days || 0)));
      tr.appendChild(el("td", "", t.updated_at || "-"));
      tr.addEventListener("click", () => openTaskDrawerById(t.id));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    appendTable(root, table);
  }
}

function renderSessions(root, snap) {
  const card = el("div", "card");
  const sessions = snap.sessions || [];
  card.appendChild(el("h3", "", `会话目录（按 session_id + host 去重，共 ${sessions.length} 条）`));

  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["会话标识", "主机", "分类", "标题", "关联任务", "操作"]) {
    hr.appendChild(el("th", "", h));
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const s of sessions) {
    const tr = el("tr");
    tr.appendChild(el("td", "", s.session_id));
    tr.appendChild(el("td", "", s.host));
    tr.appendChild(el("td", "", `${CATEGORY_LABELS[s.category] || s.category} (${s.category})`));
    tr.appendChild(el("td", "", s.title));
    tr.appendChild(el("td", "", (s.task_ids || []).join(", ") || "-"));
    const tdAct = el("td");
    const copyBtn = el("button", "", "复制会话引用");
    copyBtn.addEventListener("click", async () => {
      const refText = `${s.session_id}@${s.host} ${s.title}`;
      try {
        await navigator.clipboard.writeText(refText);
        copyBtn.textContent = "已复制";
      } catch {
        window.prompt("无法自动复制，请手动复制会话引用", refText);
        return;
      }
      setTimeout(() => {
        copyBtn.textContent = "复制会话引用";
      }, 1500);
    });
    tdAct.appendChild(copyBtn);
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  appendTable(card, table);
  root.appendChild(card);
}

function renderRepos(root, snap) {
  const card = el("div", "card");
  const repos = snap.repos || [];
  card.appendChild(el("h3", "", `仓库与评审汇总（共 ${repos.length} 项）`));

  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["任务", "交付项", "仓库 / Worktree", "声明分支", "实际分支", "未保存文件", "评审链接"]) {
    hr.appendChild(el("th", "", h));
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const r of repos) {
    const tr = el("tr");
    tr.appendChild(el("td", "", `${r.task_id} (${r.task_status})`));
    tr.appendChild(el("td", "", r.item_id));
    tr.appendChild(el("td", "", r.worktree ? `${r.repo} (${r.worktree})` : r.repo));
    tr.appendChild(el("td", "", `${r.source_branch} -> ${r.target_branch}`));
    const actualTd = el("td");
    actualTd.textContent = r.actual_branch || "未同步";
    if (r.branch_mismatch) {
      actualTd.appendChild(el("span", "pill pill-danger", "分支不一致"));
    }
    tr.appendChild(actualTd);
    tr.appendChild(el("td", "", String(r.dirty_file_count || 0)));
    const linksTd = el("td");
    if (r.links && r.links.length > 0) {
      for (const link of r.links) {
        linksTd.appendChild(el("div", "", link));
      }
    } else {
      linksTd.textContent = "-";
    }
    tr.appendChild(linksTd);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  appendTable(card, table);
  root.appendChild(card);
}

function renderTimeline(root, snap) {
  const entries = snap.timeline || [];
  const grouped = new Map();
  for (const item of entries) {
    const key = item.date || "未知日期";
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }

  if (grouped.size === 0) {
    const empty = el("div", "card", "暂无跨任务进展动态。");
    root.appendChild(empty);
    return;
  }

  for (const [dateKey, list] of grouped.entries()) {
    const card = el("div", "card");
    card.style.marginBottom = "12px";
    card.appendChild(el("h3", "", `${dateKey}（${list.length} 条进展）`));
    for (const item of list) {
      const row = el("div", "");
      row.style.padding = "6px 0";
      row.style.borderBottom = "1px solid #eef2f8";
      row.appendChild(el("strong", "", `[${item.task_id}] ${item.task_title} `));
      row.appendChild(el("span", "muted", `${item.timestamp} [${item.status}]`));
      row.appendChild(el("div", "", item.summary));
      card.appendChild(row);
    }
    root.appendChild(card);
  }
}

function openTaskDrawerById(taskId) {
  const idx = state.filteredTasks.findIndex((t) => t.id === taskId);
  if (idx >= 0) {
    state.selectedTaskIndex = idx;
    renderDrawer(state.filteredTasks[idx]);
  }
}

function renderDrawer(task) {
  const backdrop = document.getElementById("drawer-backdrop");
  const titleEl = document.getElementById("drawer-title");
  const bodyEl = document.getElementById("drawer-body");
  titleEl.textContent = `${task.id} · ${task.title}`;
  clear(bodyEl);

  bodyEl.appendChild(el("div", "muted", `状态: ${task.status} | 优先级: ${task.priority} | 主类: ${task.category} | 负责人: ${task.owner || "-"}`));
  bodyEl.appendChild(el("div", "section-title", "目标"));
  bodyEl.appendChild(el("div", "", task.goal || "（未填写）"));

  bodyEl.appendChild(el("div", "section-title", "阻塞项"));
  if (task.blockers && task.blockers.length > 0) {
    for (const b of task.blockers) bodyEl.appendChild(el("div", "pill pill-danger", b));
  } else {
    bodyEl.appendChild(el("div", "muted", "无阻塞项"));
  }

  bodyEl.appendChild(el("div", "section-title", "下一步动作"));
  if (task.next_steps && task.next_steps.length > 0) {
    task.next_steps.forEach((s, i) => bodyEl.appendChild(el("div", "", `${i + 1}. ${s}`)));
  } else {
    bodyEl.appendChild(el("div", "muted", "暂无"));
  }

  bodyEl.appendChild(el("div", "section-title", "动作确认与证据状态"));
  if (task.actions_status && task.actions_status.length > 0) {
    for (const act of task.actions_status) {
      const box = el("div", "");
      box.style.marginBottom = "6px";
      const cls = act.valid ? "pill pill-ok" : "pill pill-warn";
      box.appendChild(el("span", cls, act.valid ? "VALID" : act.status.toUpperCase()));
      box.appendChild(el("span", "", `${act.id} (${act.kind}): ${act.reason}`));
      bodyEl.appendChild(box);
    }
  } else {
    bodyEl.appendChild(el("div", "muted", "无交付动作"));
  }

  bodyEl.appendChild(el("div", "section-title", "已登记 Markdown 文档（只读安全预览）"));
  const docs = [...(task.docs || []), ...(task.materials || [])].filter((p) => String(p).toLowerCase().endsWith(".md"));
  if (docs.length > 0) {
    for (const rel of docs) {
      const btn = el("button", "", `查看 ${rel}`);
      btn.style.margin = "4px 6px 4px 0";
      btn.addEventListener("click", () => openDocModal(task.id, rel));
      bodyEl.appendChild(btn);
    }
  } else {
    bodyEl.appendChild(el("div", "muted", "无已登记的 Markdown 文档"));
  }

  document.getElementById("btn-prev-task").disabled = state.selectedTaskIndex <= 0;
  document.getElementById("btn-next-task").disabled = state.selectedTaskIndex >= state.filteredTasks.length - 1;
  bodyEl.scrollTop = 0;
  if (!backdrop.open) backdrop.showModal();
}

let docRequest;
async function openDocModal(taskId, relPath) {
  docRequest?.abort();
  docRequest = new AbortController();
  const { signal } = docRequest;
  const modalBackdrop = document.getElementById("doc-modal-backdrop");
  const titleEl = document.getElementById("doc-modal-title");
  const contentEl = document.getElementById("doc-modal-content");
  titleEl.textContent = `${relPath}（纯文本安全视图）`;
  contentEl.textContent = "加载中...";
  modalBackdrop.showModal();
  try {
    const qs = new URLSearchParams({ task_id: taskId, path: relPath });
    const data = await fetchJson(`/api/doc?${qs.toString()}`, { signal });
    if (!signal.aborted) contentEl.textContent = data.content || "";
  } catch (err) {
    if (!signal.aborted) contentEl.textContent = `加载失败: ${err.message}`;
  }
}

function render() {
  const root = document.getElementById("app-root");
  clear(root);
  const snap = state.snapshot;
  if (!snap) {
    root.appendChild(el("div", "card", "正在加载工作台数据快照..."));
    return;
  }

  document.getElementById("ws-name").textContent = snap.workspace?.name || "个人工作台";
  document.getElementById("ws-meta").textContent = `快照时间: ${snap.generated_at || "-"}`;

  if (state.view === "overview") renderOverview(root, snap);
  else if (state.view === "board") renderBoard(root, snap);
  else if (state.view === "sessions") renderSessions(root, snap);
  else if (state.view === "repos") renderRepos(root, snap);
  else if (state.view === "timeline") renderTimeline(root, snap);
}

const refreshButton = document.getElementById("btn-refresh");

async function bootstrapAndLoad() {
  refreshButton.disabled = true;
  try {
    const boot = await fetchJson("/api/bootstrap");
    state.csrfToken = boot.csrf_token || "";
    state.snapshot = await fetchJson("/api/snapshot");
    render();
  } catch (err) {
    const root = document.getElementById("app-root");
    clear(root);
    root.appendChild(el("div", "card", `加载看板失败，请刷新快照重试。${err.message}`));
  } finally {
    refreshButton.disabled = false;
  }
}

document.getElementById("nav-tabs").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-view]");
  if (btn) switchView(btn.dataset.view);
});

refreshButton.addEventListener("click", async () => {
  if (!state.snapshot) return bootstrapAndLoad();
  refreshButton.disabled = true;
  const statusEl = document.getElementById("refresh-status");
  statusEl.textContent = "刷新中...";
  try {
    const res = await fetchJson("/api/refresh", {
      method: "POST",
      headers: { "X-WB-CSRF-Token": state.csrfToken },
    });
    state.snapshot = await fetchJson("/api/snapshot");
    statusEl.textContent = res.updated ? "已更新" : `已保留旧快照: ${res.aborted_reason || ""}`;
    render();
  } catch (err) {
    statusEl.textContent = `刷新失败: ${err.message}`;
  } finally {
    refreshButton.disabled = false;
  }
});

document.getElementById("btn-close-drawer").addEventListener("click", () => {
  document.getElementById("drawer-backdrop").close();
});

document.getElementById("btn-prev-task").addEventListener("click", () => {
  if (state.selectedTaskIndex > 0) {
    state.selectedTaskIndex -= 1;
    renderDrawer(state.filteredTasks[state.selectedTaskIndex]);
  }
});

document.getElementById("btn-next-task").addEventListener("click", () => {
  if (state.selectedTaskIndex < state.filteredTasks.length - 1) {
    state.selectedTaskIndex += 1;
    renderDrawer(state.filteredTasks[state.selectedTaskIndex]);
  }
});

document.getElementById("btn-close-doc").addEventListener("click", () => {
  document.getElementById("doc-modal-backdrop").close();
});

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}
document.getElementById("doc-modal-backdrop").addEventListener("close", (event) => {
  if (!event.target.open) docRequest?.abort();
});

bootstrapAndLoad();
