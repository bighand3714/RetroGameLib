(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const state = {
    view: "platforms", // platforms | gamelist | detail | search | files
    prevTab: "platforms",
    platforms: [],
    platSort: localStorage.getItem("m_plat_sort") || "default",
    currentPlatform: null,
    works: [],
    workStatus: "",
    workSort: localStorage.getItem("m_work_sort") || "alpha",
    workViewMode: localStorage.getItem("m_work_view") || "grid", // grid | list
    detailWork: null,
    galleryRegion: "",
    fsRoot: "roms",
    fsPath: "",
    cacheBust: 0,
    toastTimer: null,
  };

  let tasksTab = "jobs"; // jobs | logs
  let tasksTimer = null;

  // 导航历史 / 手势
  let navReady = false;
  let suppressPush = false;

  function routeState() {
    return {
      view: state.view,
      pid: state.currentPlatform ? state.currentPlatform.id : "",
      workKey: state.detailWork ? state.detailWork.work_key : "",
    };
  }

  function pushRoute() {
    if (!navReady || suppressPush) return;
    try { history.pushState(routeState(), "", hashFor(routeState())); } catch (e) {}
  }

  function hashFor(st) {
    if (st.view === "detail" && st.workKey) return "#/w/" + encodeURIComponent(st.workKey);
    if (st.view === "gamelist" && st.pid) return "#/p/" + encodeURIComponent(st.pid);
    if (st.view === "search") return "#/search";
    if (st.view === "files") return "#/files";
    if (st.view === "tasks") return "#/tasks";
    return "#/";
  }

  function parseHash() {
    const h = (location.hash || "").replace(/^#/, "");
    if (h.startsWith("/w/")) return { view: "detail", workKey: decodeURIComponent(h.slice(3)) };
    if (h.startsWith("/p/")) return { view: "gamelist", pid: decodeURIComponent(h.slice(3)) };
    if (h === "/search") return { view: "search" };
    if (h === "/files") return { view: "files" };
    if (h === "/tasks") return { view: "tasks" };
    return null;
  }

  function findPlatformById(pid) {
    return state.platforms.find((p) => p.id === pid) || null;
  }

  async function restoreRoute(st) {
    const view = (st && st.view) || "platforms";
    suppressPush = true;
    try {
      if (view === "detail" && st.workKey) { await openDetail(st.workKey); return; }
      if (view === "gamelist" && st.pid) {
        const p = findPlatformById(st.pid);
        if (p) { await openPlatform(p); return; }
      }
      if (view === "search") { showView("search"); return; }
      if (view === "files") { showView("files"); loadFsDir(); return; }
      if (view === "tasks") { showView("tasks"); loadTasks(); return; }
      showView("platforms");
    } finally {
      suppressPush = false;
    }
  }

  function anySheetOpen() {
    return !!document.querySelector(".m-sheet:not(.hidden)");
  }

  function goBack() {
    if (anySheetOpen()) {
      document.querySelectorAll(".m-sheet:not(.hidden)").forEach((s) => s.classList.add("hidden"));
      return;
    }
    if (history.length > 1) history.back();
  }

  // 右滑返回（仅左边缘起手）
  let swipeTracking = false;
  let swipeStartX = 0;
  let swipeStartY = 0;
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1 || anySheetOpen()) { swipeTracking = false; return; }
    const t = e.touches[0];
    swipeTracking = t.clientX < 28;
    swipeStartX = t.clientX;
    swipeStartY = t.clientY;
  }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (!swipeTracking) return;
    swipeTracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipeStartX;
    const dy = Math.abs(t.clientY - swipeStartY);
    if (dx > 70 && dy < 60) goBack();
  }, { passive: true });

  window.addEventListener("popstate", (e) => {
    restoreRoute(e.state || { view: "platforms" });
  });

  // 下拉刷新
  let pullTracking = false;
  let pullStartY = 0;
  let pullDist = 0;
  let pullRefreshing = false;
  const PULL_THRESHOLD = 70;
  function setPull(d, text) {
    const el = $("m-pull");
    if (!el) return;
    el.classList.add("active");
    el.style.transform = `translate(-50%, ${d}px)`;
    el.style.opacity = d > 4 ? "1" : "0";
    $("m-pull-text").textContent = text;
  }
  function hidePull() {
    const el = $("m-pull");
    if (!el) return;
    el.classList.remove("active");
    el.style.transform = "translate(-50%, -60px)";
    el.style.opacity = "0";
  }
  document.addEventListener("touchstart", (e) => {
    if (pullRefreshing || anySheetOpen() || e.touches.length !== 1 || window.scrollY > 0) {
      pullTracking = false;
      return;
    }
    pullTracking = true;
    pullStartY = e.touches[0].clientY;
    pullDist = 0;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!pullTracking) return;
    const dy = e.touches[0].clientY - pullStartY;
    if (dy <= 0) {
      pullDist = 0;
      hidePull();
      return;
    }
    pullDist = Math.min(110, dy * 0.6);
    if (pullDist > 6) {
      e.preventDefault();
      setPull(pullDist, pullDist >= PULL_THRESHOLD ? "释放刷新" : "下拉刷新");
    }
  }, { passive: false });
  document.addEventListener("touchend", async () => {
    if (!pullTracking) return;
    pullTracking = false;
    if (pullDist >= PULL_THRESHOLD) {
      pullRefreshing = true;
      setPull(46, "刷新中…");
      try {
        await refreshCurrentView();
      } finally {
        pullRefreshing = false;
        hidePull();
      }
    } else {
      hidePull();
    }
  });

  async function refreshCurrentView() {
    const prev = suppressPush;
    suppressPush = true;
    try {
      if (state.view === "platforms") await loadPlatforms();
      else if (state.view === "gamelist") await fetchWorks();
      else if (state.view === "detail" && state.detailWork) await openDetail(state.detailWork.work_key);
      else if (state.view === "search") {
        const q = $("m-global-q").value.trim();
        if (q) runGlobalSearch();
      } else if (state.view === "files") await loadFsDir();
      else if (state.view === "tasks") await loadTasks();
      toast("已刷新");
    } catch (e) {
      toast("刷新失败：" + e.message);
    } finally {
      suppressPush = prev;
    }
  }

  function getToken() {
    return (localStorage.getItem("retro_api_token") || "").trim();
  }

  function withTokenParam(url) {
    const t = getToken();
    if (!t || !url) return url;
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}token=${encodeURIComponent(t)}`;
  }

  function withBust(url) {
    if (!url || !state.cacheBust) return withTokenParam(url);
    const sep = url.includes("?") ? "&" : "?";
    return withTokenParam(`${url}${sep}v=${state.cacheBust}`);
  }

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg) {
    const el = $("m-toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    const t = getToken();
    if (t) headers.Authorization = `Bearer ${t}`;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      if (res.status === 401) openSheet("m-sheet-settings");
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function uploadBinary(url, file, onProg) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      const t = getToken();
      if (t) xhr.setRequestHeader("Authorization", `Bearer ${t}`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProg) onProg(ev.loaded, ev.total);
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
          else reject(new Error(data.error || `HTTP ${xhr.status}`));
        } catch (err) {
          reject(err);
        }
      };
      xhr.onerror = () => reject(new Error("网络请求失败"));
      xhr.send(file);
    });
  }

  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }

  function displayTitle(w) {
    return w?.title_zh || w?.title_en || w?.title_jp || w?.work_key || "";
  }

  function fmtDate(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const m = s.match(/^(\d{4})[-/]?(\d{2})?[-/]?(\d{2})?/);
    if (!m) return s;
    return [m[1], m[2], m[3]].filter(Boolean).join("-");
  }

  function fmtRating10(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "-";
    return `${(n > 10 ? n / 2 : n).toFixed(1)} / 10`;
  }

  function openSheet(id) {
    $(id)?.classList.remove("hidden");
  }

  function closeSheet(id) {
    $(id)?.classList.add("hidden");
  }

  function openLightbox(src, caption = "") {
    $("m-lightbox-img").src = src;
    $("m-lightbox-cap").textContent = caption;
    $("m-lightbox").classList.remove("hidden");
  }

  // 视图切换与顶部/底部栏状态同步
  function showView(viewName) {
    state.view = viewName;
    ["platforms", "gamelist", "detail", "search", "files", "tasks"].forEach((v) => {
      $(`m-view-${v}`).classList.toggle("hidden", v !== viewName);
    });

    const isRootTab = viewName === "platforms" || viewName === "search" || viewName === "files" || viewName === "tasks";
    if (isRootTab) state.prevTab = viewName;

    $("m-btn-back").classList.toggle("hidden", isRootTab);
    $("m-btn-refresh-plat").classList.toggle("hidden", viewName !== "gamelist");
    $("m-bottom-nav").classList.toggle("hidden", viewName === "detail");

    document.querySelectorAll(".m-nav-item").forEach((btn) => {
      const target = btn.dataset.tab;
      const active = (viewName === target) || (viewName === "gamelist" && target === "platforms");
      btn.classList.toggle("active", active);
    });

    updateHeader();
    window.scrollTo({ top: 0, behavior: "instant" });
    pushRoute();
  }

  function updateHeader() {
    const titleEl = $("m-header-title");
    const subEl = $("m-header-sub");
    if (state.view === "platforms") {
      titleEl.textContent = "RetroGameLib";
      subEl.textContent = state.healthText || "移动端馆藏浏览";
    } else if (state.view === "gamelist" && state.currentPlatform) {
      titleEl.textContent = `[${state.currentPlatform.short}] ${state.currentPlatform.name}`;
      subEl.textContent = `${state.works.length} 款作品`;
    } else if (state.view === "detail" && state.detailWork) {
      titleEl.textContent = displayTitle(state.detailWork);
      subEl.textContent = `${state.detailWork.platform_id.toUpperCase()} · ${state.detailWork.ss_game_id ? `SS #${state.detailWork.ss_game_id}` : "未绑定 SS"}`;
    } else if (state.view === "search") {
      titleEl.textContent = "全库搜索";
      subEl.textContent = "跨平台检索作品";
    } else if (state.view === "files") {
      titleEl.textContent = "文件管理";
      subEl.textContent = state.fsRoot === "roms" ? "ROMs 目录" : "RetroGameLib 数据目录";
    } else if (state.view === "tasks") {
      titleEl.textContent = "任务中心";
      subEl.textContent = tasksTab === "jobs" ? "运行中与最近的任务" : "服务端运行日志";
    }
  }

  async function loadHealth() {
    try {
      const h = await api("/api/v2/health");
      state.healthText = `${h.stats.works} 款作品 · ${h.stats.releases} 个文件`;
      if (state.view === "platforms") $("m-header-sub").textContent = state.healthText;
      const lan = h.lan || {};
      const url = lan.primary_lan_url || (lan.lan_urls && lan.lan_urls[0]) || "";
      const info = $("m-lan-info");
      if (info) {
        info.textContent = `LAN: ${url || "未知"} · 鉴权 ${lan.admin_auth_enabled ? "已开启" : (lan.read_auth_enabled ? "只读" : "关闭")}`;
      }
    } catch (_) {
      state.healthText = "点击右上角 ⚙ 配置 Token";
      if (state.view === "platforms") $("m-header-sub").textContent = state.healthText;
    }
  }

  // ==================== 1. 平台馆藏 ====================
  async function loadPlatforms() {
    const inc = $("m-chk-empty-plats").checked ? "1" : "0";
    try {
      const res = await api(`/api/v2/platforms?include_empty=${inc}`);
      state.platforms = res.platforms || [];
      renderPlatforms();
    } catch (err) {
      $("m-platforms-grid").innerHTML = `<div class="m-empty">加载失败: ${escHtml(err.message)}</div>`;
    }
  }

  function renderPlatforms() {
    const grid = $("m-platforms-grid");
    const items = [...state.platforms];
    if (state.platSort === "year_asc") {
      items.sort((a, b) => (a.year || 9999) - (b.year || 9999));
    } else if (state.platSort === "year_desc") {
      items.sort((a, b) => (b.year || 0) - (a.year || 0));
    } else if (state.platSort === "manufacturer") {
      items.sort((a, b) => (a.manufacturer || "ZZZ").localeCompare(b.manufacturer || "ZZZ") || (a.year || 9999) - (b.year || 9999));
    } else if (state.platSort === "alpha") {
      items.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    }

    if (!items.length) {
      grid.innerHTML = `<div class="m-empty" style="grid-column:1/-1;">暂无平台数据，可在「文件」中上传 ROM 后扫描</div>`;
      return;
    }
    grid.innerHTML = "";
    items.forEach((p) => {
      const card = document.createElement("div");
      card.className = "m-plat-card";
      card.style.setProperty("--card-accent", p.accent || "#d97757");
      card.innerHTML = `
        <div class="m-plat-head">
          <span class="m-plat-short">${escHtml(p.short)}</span>
          <span class="m-muted">${p.year || ""}</span>
        </div>
        <div class="m-plat-name">${escHtml(p.name)}</div>
        <div class="m-muted">${escHtml(p.manufacturer || "-")}</div>
        <div class="m-plat-stats">
          <span>${p.work_count} 作 / ${p.release_count} 文件</span>
          <span>${fmtBytes(p.total_bytes)}</span>
        </div>
      `;
      card.onclick = () => openPlatform(p);
      grid.appendChild(card);
    });
  }

  async function openPlatform(p) {
    state.currentPlatform = p;
    $("m-work-q").value = "";
    state.workStatus = "";
    document.querySelectorAll("#m-work-status-pills .m-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.status === "");
    });
    showView("gamelist");
    await fetchWorks();
  }

  // ==================== 2. 单平台作品列表 ====================
  async function fetchWorks() {
    if (!state.currentPlatform) return;
    const params = new URLSearchParams();
    const q = $("m-work-q").value.trim();
    if (q) params.set("q", q);
    if (state.workStatus) params.set("bind_status", state.workStatus);
    try {
      const res = await api(`/api/v2/platforms/${encodeURIComponent(state.currentPlatform.id)}/works?${params}`);
      state.works = sortWorks(res.works || [], state.workSort);
      updateHeader();
      renderWorks();
    } catch (err) {
      $("m-works-container").innerHTML = `<div class="m-empty">加载失败: ${escHtml(err.message)}</div>`;
    }
  }

  function sortWorks(items, mode) {
    const arr = [...items];
    if (mode === "date_asc" || mode === "date_desc") {
      return arr.sort((a, b) => {
        const da = fmtDate(a.release_date) || (a.year ? `${a.year}` : "");
        const db = fmtDate(b.release_date) || (b.year ? `${b.year}` : "");
        if (Boolean(da) !== Boolean(db)) return da ? -1 : 1;
        if (da !== db) return mode === "date_asc" ? da.localeCompare(db) : db.localeCompare(da);
        return displayTitle(a).localeCompare(displayTitle(b), "zh-CN");
      });
    }
    if (mode === "developer") {
      return arr.sort((a, b) => {
        const da = (a.developer || "").trim();
        const db = (b.developer || "").trim();
        if (Boolean(da) !== Boolean(db)) return da ? -1 : 1;
        const c = da.localeCompare(db, "zh-CN");
        return c !== 0 ? c : displayTitle(a).localeCompare(displayTitle(b), "zh-CN");
      });
    }
    return arr.sort((a, b) => {
      const pa = /^[A-Z]$/i.test(a.pinyin_initial || "") ? a.pinyin_initial.toUpperCase() : "~";
      const pb = /^[A-Z]$/i.test(b.pinyin_initial || "") ? b.pinyin_initial.toUpperCase() : "~";
      if (pa !== pb) return pa.localeCompare(pb);
      return (a.sort_title || displayTitle(a)).localeCompare(b.sort_title || displayTitle(b), "zh-CN");
    });
  }

  function renderWorks() {
    const box = $("m-works-container");
    box.classList.toggle("list-mode", state.workViewMode === "list");
    $("m-btn-view-mode").textContent = state.workViewMode === "list" ? "☰" : "▦";

    if (!state.works.length) {
      box.innerHTML = `<div class="m-empty" style="grid-column:1/-1;">没有匹配的作品</div>`;
      return;
    }
    box.innerHTML = "";
    state.works.forEach((w) => {
      const thumb = w.media_summary?.miximage || w.media_summary?.box2dfront || w.media_summary?.screenshot || "";
      const card = document.createElement("div");
      card.className = "m-work-card";
      const badgeCls = w.bind_status === "bound" ? "ok" : (w.bind_status === "pending_confirm" ? "warn" : "");
      const badgeText = w.bind_status === "bound" ? `#${w.ss_game_id}` : (w.bind_status === "pending_confirm" ? "待确认" : "未绑定");
      card.innerHTML = `
        <div class="m-work-thumb">
          ${thumb
            ? `<img src="${escHtml(withBust(thumb))}" loading="lazy" alt="${escHtml(displayTitle(w))}" />`
            : `<div class="m-work-thumb-fb">${escHtml(displayTitle(w))}</div>`}
        </div>
        <div class="m-work-info">
          <div class="m-work-name">${escHtml(displayTitle(w))}</div>
          <div class="m-work-meta">
            <span>${escHtml(w.year || (w.releases?.length ? `${w.releases.length} 文件` : "-"))}</span>
            <span class="m-tag ${badgeCls}">${escHtml(badgeText)}</span>
          </div>
        </div>
      `;
      card.onclick = () => openDetail(w.work_key);
      box.appendChild(card);
    });
  }

  // ==================== 3. 作品详情 ====================
  async function openDetail(workKey) {
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(workKey)}`);
      state.detailWork = res.work;
      state.galleryRegion = "";
      if (!state.currentPlatform || state.currentPlatform.id !== res.work.platform_id) {
        const platMatch = state.platforms.find((p) => p.id === res.work.platform_id);
        state.currentPlatform = platMatch || { id: res.work.platform_id, short: res.work.platform_id.toUpperCase(), name: res.work.platform_id };
      }
      renderDetail();
      showView("detail");
    } catch (err) {
      toast(`加载详情失败: ${err.message}`);
    }
  }

  function stopDetailVideo() {
    const v = $("m-detail-video");
    v.pause();
    v.removeAttribute("src");
    v.classList.add("hidden");
    $("m-btn-detail-video").textContent = "▶ 视频";
  }

  function renderDetail() {
    const w = state.detailWork;
    if (!w) return;
    stopDetailVideo();

    const media = w.media_summary || {};
    $("m-detail-fanart").style.backgroundImage = media.fanart ? `url("${withBust(media.fanart)}")` : "none";

    const mixEl = $("m-detail-mix");
    const fbEl = $("m-detail-fallback");
    const heroImg = media.miximage || media.box2dfront || media.screenshot || "";
    if (heroImg) {
      mixEl.src = withBust(heroImg);
      mixEl.classList.remove("hidden");
      fbEl.classList.add("hidden");
      mixEl.onclick = () => openLightbox(withBust(heroImg), displayTitle(w));
    } else {
      mixEl.classList.add("hidden");
      fbEl.classList.remove("hidden");
      fbEl.textContent = displayTitle(w);
    }

    const vidBtn = $("m-btn-detail-video");
    vidBtn.classList.toggle("hidden", !media.video);
    vidBtn.onclick = () => {
      const v = $("m-detail-video");
      if (!v.classList.contains("hidden")) {
        stopDetailVideo();
        if (heroImg) mixEl.classList.remove("hidden");
        return;
      }
      mixEl.classList.add("hidden");
      fbEl.classList.add("hidden");
      v.src = withTokenParam(media.video);
      v.classList.remove("hidden");
      vidBtn.textContent = "⏹ 返回";
      v.play().catch(() => {});
    };

    const ssCls = w.bind_status === "bound" ? "ok" : (w.bind_status === "pending_confirm" ? "warn" : "");
    const ssTxt = w.ss_game_id ? `SS #${w.ss_game_id}` : "未绑定 SS";
    $("m-detail-badges").innerHTML = `
      <span class="m-tag">${escHtml(w.platform_id.toUpperCase())}</span>
      <span class="m-tag ${ssCls}">${escHtml(ssTxt)}</span>
      ${w.gamefaqs_id ? `<span class="m-tag ok">GF #${escHtml(w.gamefaqs_id)}</span>` : ""}
    `;
    $("m-detail-title").textContent = displayTitle(w);
    $("m-detail-sub").textContent = [w.title_en, w.title_jp].filter(Boolean).join(" / ");

    $("m-detail-specs").innerHTML = `
      <div><b>开发商</b>：${escHtml(w.developer || "-")}</div>
      <div><b>发行商</b>：${escHtml(w.publisher || "-")}</div>
      <div><b>发售日</b>：${escHtml(fmtDate(w.release_date) || w.year || "-")}</div>
      <div><b>评分</b>：${escHtml(fmtRating10(w.rating_ss))}</div>
      <div><b>类型</b>：${escHtml((w.genres || []).join("/") || "-")}</div>
      <div><b>人数</b>：${escHtml(w.players || "-")}</div>
    `;

    const synEl = $("m-detail-synopsis");
    const synBtn = $("m-btn-toggle-syn");
    const synText = (w.synopsis || "").trim() || "暂无简介";
    synEl.textContent = synText;
    synEl.classList.toggle("clamped", synText.length > 120);
    synBtn.classList.toggle("hidden", synText.length <= 120);
    synBtn.textContent = "展开";
    synBtn.onclick = () => {
      const clamped = synEl.classList.toggle("clamped");
      synBtn.textContent = clamped ? "展开" : "收起";
    };

    // ROM Releases
    const rels = w.releases || [];
    $("m-releases-count").textContent = `${rels.length} 个文件`;
    $("m-detail-releases").innerHTML = rels.map((r) => `
      <div class="m-rel-row">
        <div class="m-rel-info">
          <div class="m-rel-name">${escHtml(r.file_name)}</div>
          <div class="m-muted">${escHtml((r.region || "wor").toUpperCase())} · ${fmtBytes(r.file_size)}${r.crc32 ? ` · ${escHtml(r.crc32)}` : ""}</div>
        </div>
        <a class="m-btn m-btn-ghost m-btn-sm" href="${escHtml(withTokenParam(`/api/v2/roms/${encodeURIComponent(r.id)}/download`))}" download>⬇ 下载</a>
      </div>
    `).join("") || `<div class="m-muted">暂无关联 ROM</div>`;

    // 存档
    const saves = w.saves || [];
    const savesBox = $("m-detail-saves");
    if (savesBox) {
      savesBox.innerHTML = saves.map((s) => `
        <div class="m-rel-row">
          <div class="m-rel-info">
            <div class="m-rel-name">${escHtml(s.file_name || s.save_key || "存档")}</div>
            <div class="m-muted">${escHtml(s.device_id || "")} · ${fmtBytes(s.size_bytes || 0)} · ${escHtml(fmtDate(s.updated_at) || "")}</div>
          </div>
          <a class="m-btn m-btn-ghost m-btn-sm" href="${escHtml(withTokenParam(`/api/v2/saves/${encodeURIComponent(s.save_key)}/download?name=${encodeURIComponent(s.file_name || "save.sav")}`))}">⬇ 下载</a>
        </div>`).join("") || '<div class="m-muted">暂无存档</div>';
    }
    const saveUp = $("m-save-upload");
    if (saveUp) {
      saveUp.onchange = async (ev) => {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = "";
        if (!file) return;
        const relId = (w.releases && w.releases[0] && w.releases[0].id) || "";
        try {
          await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/saves/import?release_id=${encodeURIComponent(relId)}&filename=${encodeURIComponent(file.name)}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: file,
          });
          toast("存档已上传");
          setTimeout(() => openDetail(w.work_key), 400);
        } catch (err) {
          toast(`上传失败: ${err.message}`);
        }
      };
    }

    renderDetailGallery();
    renderDetailGf();
  }

  function renderDetailGallery() {
    const w = state.detailWork;
    const inv = (w?.ss_metadata?.media_inventory || []).filter((it) => it.downloaded && it.filename);
    const regions = Array.from(new Set(inv.map((it) => String(it.region || "wor").toLowerCase())));
    const regBar = $("m-gallery-regions");
    regBar.innerHTML = [`<button class="m-pill ${state.galleryRegion === "" ? "active" : ""}" type="button" data-reg="">全部 (${inv.length})</button>`]
      .concat(regions.map((r) => `<button class="m-pill ${state.galleryRegion === r ? "active" : ""}" type="button" data-reg="${escHtml(r)}">${escHtml(r.toUpperCase())}</button>`))
      .join("");
    regBar.querySelectorAll(".m-pill").forEach((btn) => {
      btn.onclick = () => {
        state.galleryRegion = btn.dataset.reg;
        renderDetailGallery();
      };
    });

    const filtered = state.galleryRegion ? inv.filter((it) => String(it.region || "wor").toLowerCase() === state.galleryRegion) : inv;
    const grid = $("m-detail-gallery");
    if (!filtered.length) {
      grid.innerHTML = `<div class="m-muted" style="grid-column:1/-1;">暂无本地媒体，可点击「绑定 / 刮削 SS」或「上传媒体」</div>`;
      return;
    }
    grid.innerHTML = "";
    filtered.forEach((it) => {
      const mtype = it.media_type || it.type || "media";
      const reg = String(it.region || "wor").toLowerCase();
      const url = withBust(`/media/${encodeURIComponent(w.platform_id)}/${encodeURIComponent(w.ss_game_id)}/${encodeURIComponent(it.filename)}`);
      const div = document.createElement("div");
      div.className = "m-gal-item";
      if (mtype === "video") {
        div.innerHTML = `<video src="${escHtml(url)}" controls playsinline preload="metadata"></video><div class="m-gal-cap">video · ${escHtml(reg)}</div>`;
      } else if (mtype === "manual" || /\.pdf$/i.test(it.filename)) {
        div.innerHTML = `<div style="aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;font-size:28px;">📄</div><div class="m-gal-cap">manual · ${escHtml(reg)}</div>`;
        div.onclick = () => window.open(url, "_blank");
      } else {
        div.innerHTML = `<img src="${escHtml(url)}" loading="lazy" alt="${escHtml(mtype)}" /><div class="m-gal-cap">${escHtml(mtype)} · ${escHtml(reg)}</div>`;
        div.onclick = () => openLightbox(url, `${mtype} (${reg.toUpperCase()})`);
      }
      grid.appendChild(div);
    });
  }

  function renderDetailGf() {
    const w = state.detailWork;
    const card = $("m-gf-card");
    const gf = w?.gamefaqs_data?.game;
    if (!gf) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    const url = w.gamefaqs_data?.header?.game_url || "#";
    $("m-gf-link").href = url;
    const stats = gf.community_stats || {};
    $("m-gf-summary").innerHTML = `
      <div><b>社区评分</b>：${stats.rating?.average ? `${stats.rating.average} / 5.0` : "-"}</div>
      <div><b>Metacritic</b>：${stats.metascore ?? "-"}</div>
      <div><b>难度</b>：${escHtml(stats.difficulty?.level || "-")}</div>
      <div><b>通关时长</b>：${stats.length?.average_hours ? `${stats.length.average_hours}h` : "-"}</div>
    `;
  }

  // ==================== 4. 绑定 / 刮削 SS ====================
  function openSsSheet() {
    const w = state.detailWork;
    if (!w) return;
    const firstRel = (w.releases || [])[0] || {};
    $("m-ss-q").value = w.title_en || firstRel.title_en || w.title_zh || "";
    $("m-ss-manual-id").value = w.ss_game_id || "";
    $("m-ss-msg").textContent = "";
    $("m-ss-results").innerHTML = "";
    $("m-ss-progress").classList.add("hidden");
    openSheet("m-sheet-ss");
  }

  async function searchSs(probe = false) {
    const w = state.detailWork;
    if (!w) return;
    const q = $("m-ss-q").value.trim();
    $("m-ss-msg").textContent = probe ? "正在按 ROM 指纹探测..." : "正在搜索 ScreenScraper...";
    $("m-ss-results").innerHTML = "";
    try {
      const url = `/api/v2/ss/search?platform=${encodeURIComponent(w.platform_id)}&q=${encodeURIComponent(q)}&work_key=${encodeURIComponent(w.work_key)}&probe=${probe ? "1" : "0"}`;
      const res = await api(url);
      const list = res.results || [];
      $("m-ss-msg").textContent = list.length ? `找到 ${list.length} 个候选条目` : "未找到匹配条目，可尝试更换英文/日文关键字或直接输入 SS ID";
      $("m-ss-results").innerHTML = list.map((c) => `
        <div class="m-ss-cand">
          ${c.thumb_url ? `<img class="m-ss-thumb" src="${escHtml(withTokenParam(c.thumb_url))}" alt="thumb" />` : `<div class="m-ss-thumb"></div>`}
          <div class="m-ss-info">
            <div class="m-ss-title">${escHtml(c.title)} ${c.fingerprint_match ? `<span class="m-tag ok">指纹匹配</span>` : ""}</div>
            <div class="m-muted">SS #${escHtml(c.ss_game_id)} · ${escHtml(c.year || "-")} · ${escHtml(c.developer || "-")} · ${c.media_count} 素材</div>
            <div class="m-ss-ops">
              <button class="m-btn m-btn-ghost m-btn-sm m-do-bind" data-ssid="${escHtml(c.ss_game_id)}" type="button">仅绑定</button>
              <button class="m-btn m-btn-accent m-btn-sm m-do-scrape" data-ssid="${escHtml(c.ss_game_id)}" type="button">绑定并刮削</button>
            </div>
          </div>
        </div>
      `).join("");

      $("m-ss-results").querySelectorAll(".m-do-bind").forEach((b) => {
        b.onclick = () => bindSsId(b.dataset.ssid);
      });
      $("m-ss-results").querySelectorAll(".m-do-scrape").forEach((b) => {
        b.onclick = () => scrapeWithSsId(b.dataset.ssid);
      });
    } catch (err) {
      $("m-ss-msg").textContent = `搜索失败: ${err.message}`;
    }
  }

  async function bindSsId(ssId) {
    const w = state.detailWork;
    const sid = String(ssId || "").trim();
    if (!w || !sid) return toast("请输入有效的 SS Game ID");
    $("m-ss-msg").textContent = `正在绑定 SS #${sid}...`;
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/bind`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bind", ss_game_id: sid }),
      });
      state.cacheBust = Date.now();
      closeSheet("m-sheet-ss");
      await openDetail(res.bound_work_key || w.work_key);
      if (state.currentPlatform) fetchWorks();
      toast(`已绑定 SS #${sid}`);
    } catch (err) {
      $("m-ss-msg").textContent = `绑定失败: ${err.message}`;
    }
  }

  async function scrapeWithSsId(ssId) {
    const w = state.detailWork;
    const sid = String(ssId || "").trim();
    if (!w) return;
    const progBox = $("m-ss-progress");
    const progBar = $("m-ss-progress-bar");
    const progTxt = $("m-ss-progress-text");
    progBox.classList.remove("hidden");
    progBar.style.width = "5%";
    progTxt.textContent = "正在启动刮削任务...";
    try {
      const payload = { async: true, build_miximage: true };
      if (sid) payload.ss_game_id = sid;
      const start = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/scrape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const jobId = start.job?.job_id;
      let finalJob = null;
      while (true) {
        await new Promise((r) => setTimeout(r, 450));
        const jres = await api(`/api/v2/jobs/${encodeURIComponent(jobId)}`);
        const j = jres.job;
        const pct = Math.round((Math.min(j.total || 100, j.current || 0) / Math.max(1, j.total || 100)) * 100);
        progBar.style.width = `${pct}%`;
        progTxt.textContent = j.label || `进度 ${pct}%`;
        if (j.status !== "running") {
          finalJob = j;
          break;
        }
      }
      if (finalJob.status !== "done") throw new Error(finalJob.error || "刮削未完成");
      const newKey = finalJob.result?.work_key || w.work_key;
      state.cacheBust = Date.now();
      closeSheet("m-sheet-ss");
      await openDetail(newKey);
      if (state.currentPlatform) fetchWorks();
      toast("刮削完成！");
    } catch (err) {
      progTxt.textContent = `失败: ${err.message}`;
    }
  }

  // ==================== 5. 轻量编辑资料 & 区域媒体 ====================
  function openEditSheet() {
    const w = state.detailWork;
    if (!w) return;
    const pickWrap = $("m-edit-title-pick-wrap");
    const pickSel = $("m-edit-title-pick");
    const cands = w.title_candidates || [];
    if (cands.length > 1) {
      pickWrap.classList.remove("hidden");
      pickSel.innerHTML = cands.map((c) => `<option value="${escHtml(c.title)}">[${escHtml(c.label)}] ${escHtml(c.title)}</option>`).join("");
      pickSel.value = w.title_zh || displayTitle(w);
      pickSel.onchange = () => { $("m-edit-zh").value = pickSel.value; };
    } else {
      pickWrap.classList.add("hidden");
    }

    $("m-edit-zh").value = w.title_zh || "";
    $("m-edit-en").value = w.title_en || "";
    $("m-edit-date").value = fmtDate(w.release_date) || (w.year ? String(w.year) : "");
    $("m-edit-dev").value = w.developer || "";
    $("m-edit-pub").value = w.publisher || "";
    $("m-edit-syn").value = w.synopsis || "";
    $("m-edit-msg").textContent = "";

    const dlInv = (w.ss_metadata?.media_inventory || []).filter((it) => it.downloaded);
    const counts = {};
    dlInv.forEach((it) => {
      const r = String(it.region || "wor").toLowerCase();
      counts[r] = (counts[r] || 0) + 1;
    });
    const chipsBox = $("m-edit-regions-chips");
    const regs = Object.keys(counts);
    chipsBox.innerHTML = regs.length
      ? regs.map((r) => `<span class="m-region-chip">${escHtml(r.toUpperCase())} (${counts[r]}) <button type="button" data-reg="${escHtml(r)}">×</button></span>`).join("")
      : `<span class="m-muted">暂无已下载区域媒体</span>`;
    chipsBox.querySelectorAll("button").forEach((b) => {
      b.onclick = () => deleteRegion(b.dataset.reg);
    });

    openSheet("m-sheet-edit");
  }

  async function saveMetadata() {
    const w = state.detailWork;
    if (!w) return;
    if (!w.ss_game_id) {
      $("m-edit-msg").textContent = "请先绑定 ScreenScraper ID 后再编辑保存元数据";
      return;
    }
    $("m-edit-msg").textContent = "正在保存...";
    try {
      await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/metadata`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title_zh: $("m-edit-zh").value.trim(),
          title_en: $("m-edit-en").value.trim(),
          release_date: $("m-edit-date").value.trim(),
          developer: $("m-edit-dev").value.trim(),
          publisher: $("m-edit-pub").value.trim(),
          synopsis: $("m-edit-syn").value.trim(),
        }),
      });
      closeSheet("m-sheet-edit");
      await openDetail(w.work_key);
      if (state.currentPlatform) fetchWorks();
      toast("资料已更新");
    } catch (err) {
      $("m-edit-msg").textContent = `保存失败: ${err.message}`;
    }
  }

  async function fetchRegion() {
    const w = state.detailWork;
    if (!w || !w.ss_game_id) return toast("请先绑定 SS ID");
    const reg = $("m-fetch-reg-sel").value;
    $("m-edit-msg").textContent = `正在补抓 ${reg.toUpperCase()} ...`;
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/fetch-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region: reg }),
      });
      state.cacheBust = Date.now();
      await openDetail(w.work_key);
      openEditSheet();
      $("m-edit-msg").textContent = `补抓完成：新增 ${res.downloaded_count || 0} 项媒体`;
    } catch (err) {
      $("m-edit-msg").textContent = `补抓失败: ${err.message}`;
    }
  }

  async function deleteRegion(reg) {
    const w = state.detailWork;
    if (!w || !reg) return;
    if (!confirm(`确定删除 ${reg.toUpperCase()} 区域的本地媒体吗？`)) return;
    try {
      await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/delete-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region: reg }),
      });
      state.cacheBust = Date.now();
      await openDetail(w.work_key);
      openEditSheet();
      toast(`已删除 ${reg.toUpperCase()} 媒体`);
    } catch (err) {
      toast(`删除失败: ${err.message}`);
    }
  }

  async function uploadAsset() {
    const w = state.detailWork;
    if (!w) return;
    const f = $("m-up-file").files?.[0];
    if (!f) return toast("请先选择文件");
    const mtype = $("m-up-type").value;
    const reg = $("m-up-reg").value;
    $("m-up-msg").textContent = "正在上传...";
    try {
      const url = `/api/v2/works/${encodeURIComponent(w.work_key)}/assets/upload?media_type=${encodeURIComponent(mtype)}&region=${encodeURIComponent(reg)}&filename=${encodeURIComponent(f.name)}`;
      await uploadBinary(url, f, (loaded, total) => {
        $("m-up-msg").textContent = `上传中 ${Math.round((loaded / Math.max(1, total)) * 100)}%`;
      });
      $("m-up-file").value = "";
      state.cacheBust = Date.now();
      closeSheet("m-sheet-upload");
      await openDetail(w.work_key);
      toast("媒体上传成功");
    } catch (err) {
      $("m-up-msg").textContent = `上传失败: ${err.message}`;
    }
  }

  // ==================== 6. 版本合并 / 拆分 ====================
  async function openMergeSheet() {
    const w = state.detailWork;
    if (!w) return;
    if (!state.works.length || state.works[0]?.platform_id !== w.platform_id) {
      try {
        const res = await api(`/api/v2/platforms/${encodeURIComponent(w.platform_id)}/works`);
        state.works = res.works || [];
      } catch (_) {}
    }
    $("m-merge-filter").value = "";
    $("m-merge-msg").textContent = "";
    renderMergeSheet();
    openSheet("m-sheet-merge");
  }

  function renderMergeSheet() {
    const w = state.detailWork;
    if (!w) return;
    const rels = w.releases || [];
    $("m-merge-releases").innerHTML = rels.map((r) => `
      <div class="m-rel-row">
        <div class="m-rel-info">
          <div class="m-rel-name">${escHtml(r.file_name)}</div>
          <div class="m-muted">${escHtml((r.region || "wor").toUpperCase())} · ${fmtBytes(r.file_size)}</div>
        </div>
        ${rels.length > 1
          ? `<button class="m-btn m-btn-ghost m-btn-sm m-do-split" data-rid="${escHtml(r.id)}" type="button">拆出</button>`
          : `<span class="m-tag">唯一</span>`}
      </div>
    `).join("");
    $("m-merge-releases").querySelectorAll(".m-do-split").forEach((b) => {
      b.onclick = () => splitRelease(b.dataset.rid);
    });

    const kw = $("m-merge-filter").value.trim().toLowerCase();
    const cands = state.works.filter((x) => {
      if (x.platform_id !== w.platform_id || x.work_key === w.work_key) return false;
      if (!kw) return true;
      return `${displayTitle(x)} ${x.title_en || ""}`.toLowerCase().includes(kw);
    });
    const sel = $("m-merge-select");
    sel.innerHTML = cands.length
      ? cands.slice(0, 150).map((x) => `<option value="${escHtml(x.work_key)}">${escHtml(displayTitle(x))} (${(x.releases || []).length} 文件)</option>`).join("")
      : `<option value="">无其他同平台作品</option>`;
    $("m-btn-do-merge").disabled = !cands.length;
  }

  async function splitRelease(relId) {
    const w = state.detailWork;
    if (!w || !confirm("确定将此文件拆出为独立作品吗？")) return;
    try {
      await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/bind`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "split", release_id: relId }),
      });
      closeSheet("m-sheet-merge");
      await fetchWorks();
      try {
        await openDetail(w.work_key);
      } catch (_) {
        showView("gamelist");
      }
      toast("已拆出为独立作品");
    } catch (err) {
      $("m-merge-msg").textContent = `拆出失败: ${err.message}`;
    }
  }

  async function mergeSelectedWork() {
    const w = state.detailWork;
    const srcKey = $("m-merge-select").value;
    if (!w || !srcKey || !confirm("确定将所选作品合并到当前作品吗？")) return;
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/bind`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", source_work_key: srcKey }),
      });
      state.cacheBust = Date.now();
      closeSheet("m-sheet-merge");
      await fetchWorks();
      await openDetail(res.merged_work_key || res.bound_work_key || w.work_key);
      toast(`已合并 ${res.merged_count || 0} 个文件`);
    } catch (err) {
      $("m-merge-msg").textContent = `合并失败: ${err.message}`;
    }
  }

  // ==================== 7. 全库搜索 ====================
  async function runGlobalSearch() {
    const q = $("m-global-q").value.trim();
    const box = $("m-search-results");
    if (!q) {
      box.innerHTML = `<div class="m-empty">输入关键词即可跨所有平台检索作品</div>`;
      return;
    }
    box.innerHTML = `<div class="m-empty">搜索中...</div>`;
    try {
      const res = await api(`/api/v2/search?q=${encodeURIComponent(q)}&limit=80`);
      const list = res.works || [];
      if (!list.length) {
        box.innerHTML = `<div class="m-empty">未找到匹配「${escHtml(q)}」的作品</div>`;
        return;
      }
      box.innerHTML = "";
      list.forEach((w) => {
        const thumb = w.media_summary?.miximage || w.media_summary?.box2dfront || w.media_summary?.screenshot || "";
        const row = document.createElement("div");
        row.className = "m-work-card";
        row.style.cssText = "flex-direction:row;align-items:center;padding:8px;gap:10px;";
        row.innerHTML = `
          <div class="m-work-thumb" style="width:74px;height:56px;aspect-ratio:auto;border-radius:6px;flex-shrink:0;">
            ${thumb ? `<img src="${escHtml(withBust(thumb))}" loading="lazy" alt="" />` : `<div class="m-work-thumb-fb">${escHtml(w.platform_id.toUpperCase())}</div>`}
          </div>
          <div class="m-work-info" style="padding:0;flex:1;min-width:0;">
            <div class="m-work-name">${escHtml(displayTitle(w))}</div>
            <div class="m-work-meta">
              <span>${escHtml(w.platform_id.toUpperCase())} · ${escHtml(w.year || "-")} · ${escHtml(w.developer || "-")}</span>
              <span class="m-tag ${w.bind_status === "bound" ? "ok" : ""}">${w.bind_status === "bound" ? "已绑定" : "未绑定"}</span>
            </div>
          </div>
        `;
        row.onclick = () => openDetail(w.work_key);
        box.appendChild(row);
      });
    } catch (err) {
      box.innerHTML = `<div class="m-empty">搜索失败: ${escHtml(err.message)}</div>`;
    }
  }

  // ==================== 8. 轻量文件管理 ====================
  async function loadFsDir() {
    const q = $("m-fs-q").value.trim();
    const listEl = $("m-fs-list");
    renderFsCrumb();
    try {
      const res = await api(`/api/v2/fs/list?root=${encodeURIComponent(state.fsRoot)}&path=${encodeURIComponent(state.fsPath)}&q=${encodeURIComponent(q)}`);
      const items = res.items || [];
      if (!items.length) {
        listEl.innerHTML = `<div class="m-empty">当前目录为空</div>`;
        return;
      }
      listEl.innerHTML = "";
      items.forEach((it) => {
        const row = document.createElement("div");
        row.className = "m-fs-row";
        row.innerHTML = `
          <div class="m-fs-main">
            <div class="m-fs-name">${it.is_dir ? "📁" : "📄"} ${escHtml(it.name)}</div>
            <div class="m-muted">${it.is_dir ? "文件夹" : fmtBytes(it.size)}</div>
          </div>
          <div class="m-fs-ops">
            ${!it.is_dir ? `<a class="m-btn m-btn-ghost m-btn-sm" href="${escHtml(withTokenParam(`/api/v2/fs/download?root=${encodeURIComponent(state.fsRoot)}&path=${encodeURIComponent(it.rel_path)}`))}" download>⬇</a>` : ""}
            <button class="m-btn m-btn-ghost m-btn-sm m-fs-ren" type="button">改名</button>
            <button class="m-btn m-btn-danger m-btn-sm m-fs-del" type="button">删</button>
          </div>
        `;
        row.querySelector(".m-fs-main").onclick = () => {
          if (it.is_dir) {
            state.fsPath = it.rel_path;
            loadFsDir();
          }
        };
        row.querySelector(".m-fs-ren").onclick = async () => {
          const nextName = prompt("请输入新名称：", it.name);
          if (!nextName || nextName.trim() === it.name) return;
          try {
            await api("/api/v2/fs/rename", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ root: state.fsRoot, path: it.rel_path, new_name: nextName.trim(), rescan: true }),
            });
            loadFsDir();
            toast("已重命名");
          } catch (err) {
            toast(`改名失败: ${err.message}`);
          }
        };
        row.querySelector(".m-fs-del").onclick = async () => {
          if (!confirm(`确定删除「${it.name}」吗？此操作不可撤销！`)) return;
          try {
            await api("/api/v2/fs/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ root: state.fsRoot, path: it.rel_path, rescan: true }),
            });
            loadFsDir();
            toast("已删除");
          } catch (err) {
            toast(`删除失败: ${err.message}`);
          }
        };
        listEl.appendChild(row);
      });
    } catch (err) {
      listEl.innerHTML = `<div class="m-empty">加载失败: ${escHtml(err.message)}</div>`;
    }
  }

  function renderFsCrumb() {
    const crumb = $("m-fs-crumb");
    const parts = state.fsPath ? state.fsPath.split("/").filter(Boolean) : [];
    const segs = [`<button type="button" data-p="">根目录</button>`];
    let acc = "";
    parts.forEach((p) => {
      acc = acc ? `${acc}/${p}` : p;
      segs.push(`/ <button type="button" data-p="${escHtml(acc)}">${escHtml(p)}</button>`);
    });
    crumb.innerHTML = segs.join(" ");
    crumb.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        state.fsPath = b.dataset.p;
        loadFsDir();
      };
    });
  }

  // ==================== 事件绑定 ====================
  $("m-btn-back").onclick = () => {
    stopDetailVideo();
    if (history.length > 1) {
      history.back();
      return;
    }
    if (state.view === "detail") {
      if (state.prevTab === "search") showView("search");
      else showView("gamelist");
    } else if (state.view === "gamelist") {
      showView("platforms");
    } else {
      showView(state.prevTab || "platforms");
    }
  };

  $("m-btn-refresh-plat").onclick = async () => {
    if (!state.currentPlatform) return;
    toast(`正在扫描 ${state.currentPlatform.short}...`);
    try {
      const start = await api("/api/v2/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: state.currentPlatform.id, enable_scrape: false }),
      });
      const jobId = start.job?.job_id;
      if (jobId) {
        while (true) {
          await new Promise((r) => setTimeout(r, 400));
          const j = (await api(`/api/v2/jobs/${encodeURIComponent(jobId)}`)).job;
          if (j.status !== "running") break;
        }
      }
      await fetchWorks();
      toast("扫描刷新完成");
    } catch (err) {
      toast(`扫描失败: ${err.message}`);
    }
  };

  $("m-btn-token").onclick = () => {
    $("m-token-input").value = getToken();
    openSheet("m-sheet-settings");
  };
  $("m-btn-save-token").onclick = () => {
    const val = $("m-token-input").value.trim();
    if (val) localStorage.setItem("retro_api_token", val);
    else localStorage.removeItem("retro_api_token");
    closeSheet("m-sheet-settings");
    loadHealth();
    loadPlatforms();
    toast("连接设置已保存");
  };

  $("m-btn-cache-refresh").onclick = refreshCache;
  $("m-btn-open-tasks").onclick = () => {
    closeSheet("m-sheet-settings");
    showView("tasks");
    loadTasks();
  };
  $("m-btn-platform-scrape").onclick = openPlatScrape;
  document.querySelectorAll("[data-plat-mode]").forEach((b) => {
    b.onclick = () => startPlatScrape(b.dataset.platMode);
  });
  $("m-btn-open-batch-scrape").onclick = () => { closeSheet("m-sheet-settings"); openBatchScrape(); };
  $("m-btn-batch-start").onclick = startBatchScrape;

  $("m-btn-open-ss-admin").onclick = () => { closeSheet("m-sheet-settings"); openSsAdmin(); };
  $("m-btn-open-gf-admin").onclick = () => { closeSheet("m-sheet-settings"); openGfAdmin(); };
  $("m-ss-q").oninput = renderSsArchives;
  $("m-ss-import").onchange = (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (f) ssImport(f);
  };
  $("m-gf-q").oninput = renderGfList;
  $("m-gf-import").onchange = (ev) => {
    const files = [...(ev.target.files || [])];
    ev.target.value = "";
    if (files.length) gfImport(files);
  };
  $("m-btn-open-raw").onclick = () => { if (state.detailWork) openRawSheet(state.detailWork.work_key); };
  $("m-btn-detail-gf").onclick = () => { if (state.detailWork) openGfAdmin(state.detailWork.work_key); };
  $("m-btn-raw-audit").onclick = runAudit;
  $("m-btn-raw-backfill").onclick = runBackfill;
  document.querySelectorAll("#m-raw-tabs .m-pill").forEach((b) => {
    b.onclick = () => {
      rawTab = b.dataset.rtab;
      document.querySelectorAll("#m-raw-tabs .m-pill").forEach((x) => x.classList.toggle("active", x === b));
      if (rawTab === "audit") runAudit();
      else renderRaw();
    };
  });

  $("m-btn-tasks-refresh").onclick = () => loadTasks();
  $("m-btn-logs-refresh").onclick = () => loadLogs();
  $("m-btn-logs-clear").onclick = clearLogs;
  $("m-log-level").onchange = () => loadLogs();
  document.querySelectorAll("#m-tasks-tabs .m-pill").forEach((b) => {
    b.onclick = () => {
      tasksTab = b.dataset.ttab;
      document.querySelectorAll("#m-tasks-tabs .m-pill").forEach((x) => x.classList.toggle("active", x === b));
      $("m-jobs-panel").classList.toggle("hidden", tasksTab !== "jobs");
      $("m-logs-panel").classList.toggle("hidden", tasksTab !== "logs");
      clearTimeout(tasksTimer);
      updateHeader();
      loadTasks();
    };
  });

  document.querySelectorAll("[data-close]").forEach((el) => {
    el.onclick = () => closeSheet(el.dataset.close);
  });

  $("m-lightbox-close").onclick = () => $("m-lightbox").classList.add("hidden");
  $("m-lightbox").onclick = (ev) => {
    if (ev.target === $("m-lightbox")) $("m-lightbox").classList.add("hidden");
  };

  document.querySelectorAll("#m-plat-sort-pills .m-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.sort === state.platSort);
    b.onclick = () => {
      state.platSort = b.dataset.sort;
      localStorage.setItem("m_plat_sort", state.platSort);
      document.querySelectorAll("#m-plat-sort-pills .m-pill").forEach((x) => x.classList.toggle("active", x === b));
      renderPlatforms();
    };
  });
  $("m-chk-empty-plats").onchange = loadPlatforms;

  $("m-work-q").oninput = fetchWorks;
  $("m-btn-view-mode").onclick = () => {
    state.workViewMode = state.workViewMode === "grid" ? "list" : "grid";
    localStorage.setItem("m_work_view", state.workViewMode);
    renderWorks();
  };
  document.querySelectorAll("#m-work-status-pills .m-pill").forEach((b) => {
    b.onclick = () => {
      state.workStatus = b.dataset.status;
      document.querySelectorAll("#m-work-status-pills .m-pill").forEach((x) => x.classList.toggle("active", x === b));
      fetchWorks();
    };
  });
  $("m-work-sort").value = state.workSort;
  $("m-work-sort").onchange = () => {
    state.workSort = $("m-work-sort").value;
    localStorage.setItem("m_work_sort", state.workSort);
    state.works = sortWorks(state.works, state.workSort);
    renderWorks();
  };

  $("m-btn-open-ss").onclick = openSsSheet;
  $("m-btn-ss-search").onclick = () => searchSs(false);
  $("m-btn-ss-probe").onclick = () => searchSs(true);
  $("m-ss-q").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); searchSs(false); } };
  $("m-btn-ss-bind-id").onclick = () => bindSsId($("m-ss-manual-id").value);
  $("m-btn-ss-scrape-id").onclick = () => scrapeWithSsId($("m-ss-manual-id").value);

  $("m-btn-open-edit").onclick = openEditSheet;
  $("m-btn-save-meta").onclick = saveMetadata;
  $("m-btn-fetch-reg").onclick = fetchRegion;

  $("m-btn-open-upload-asset").onclick = () => {
    if (!state.detailWork?.ss_game_id) return toast("请先绑定 ScreenScraper ID");
    $("m-up-msg").textContent = "";
    openSheet("m-sheet-upload");
  };
  $("m-btn-do-upload-asset").onclick = uploadAsset;

  $("m-btn-open-merge").onclick = openMergeSheet;
  $("m-merge-filter").oninput = renderMergeSheet;
  $("m-btn-do-merge").onclick = mergeSelectedWork;

  $("m-btn-global-search").onclick = runGlobalSearch;
  $("m-global-q").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); runGlobalSearch(); } };

  document.querySelectorAll("#m-fs-roots .m-pill").forEach((b) => {
    b.onclick = () => {
      state.fsRoot = b.dataset.root;
      state.fsPath = "";
      document.querySelectorAll("#m-fs-roots .m-pill").forEach((x) => x.classList.toggle("active", x === b));
      updateHeader();
      loadFsDir();
    };
  });
  $("m-fs-q").oninput = loadFsDir;
  $("m-btn-fs-mkdir").onclick = async () => {
    const name = prompt("请输入新文件夹名称：");
    if (!name || !name.trim()) return;
    try {
      await api("/api/v2/fs/mkdir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: state.fsRoot, path: state.fsPath, name: name.trim() }),
      });
      loadFsDir();
      toast("文件夹已创建");
    } catch (err) {
      toast(`创建失败: ${err.message}`);
    }
  };
  $("m-fs-upload").onchange = async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (!files.length) return;
    for (const f of files) {
      try {
        toast(`正在上传 ${f.name}...`);
        await uploadBinary(
          `/api/v2/fs/upload?root=${encodeURIComponent(state.fsRoot)}&dir=${encodeURIComponent(state.fsPath)}&filename=${encodeURIComponent(f.name)}&rescan=1`,
          f
        );
      } catch (err) {
        toast(`上传失败: ${err.message}`);
      }
    }
    ev.target.value = "";
    loadFsDir();
    toast("上传完成");
  };

  // ---------------- 任务中心 / 日志 / 缓存 ----------------
  async function loadTasks() {
    if (tasksTab === "jobs") return loadJobs();
    return loadLogs();
  }

  async function loadJobs() {
    const box = $("m-jobs-list");
    if (!box) return;
    try {
      const res = await api("/api/v2/jobs");
      renderJobs(res.jobs || []);
    } catch (err) {
      box.innerHTML = `<div class="m-empty-tip">加载失败: ${escHtml(err.message)}</div>`;
    }
    scheduleTasksRefresh();
  }

  function renderJobs(jobs) {
    const box = $("m-jobs-list");
    const list = (jobs || []).slice(0, 40);
    if (!list.length) {
      box.innerHTML = '<div class="m-empty-tip">暂无任务</div>';
      return;
    }
    const kindLabel = {
      scan: "扫描", scrape_platform: "平台刮削", scrape_platforms: "批量刮削",
      scrape_global: "全局刮削", scrape_work: "单作品刮削", scrape_first_per_platform: "每平台首个",
    };
    const stateLabel = { running: "运行中", done: "完成", error: "失败", cancelled: "已停止" };
    box.innerHTML = list.map((j) => {
      const cur = Number(j.current || 0);
      const tot = Number(j.total || 0);
      const pct = tot > 0 ? Math.min(100, Math.round((cur / tot) * 100)) : (j.state === "done" ? 100 : 0);
      const st = j.state || "running";
      const canStop = st === "running";
      return `<div class="m-job-card">
        <div class="m-job-top">
          <span class="m-job-kind">${escHtml(kindLabel[j.kind] || j.kind || "任务")}</span>
          <span class="m-job-title">${escHtml(j.platform_id || "")}</span>
          <span class="m-job-badge ${escHtml(st)}">${escHtml(stateLabel[st] || st)}</span>
        </div>
        <div class="m-job-label">${escHtml(j.label || "")}${j.error ? " · " + escHtml(j.error) : ""}</div>
        <div class="m-job-bar"><i style="width:${pct}%"></i></div>
        <div class="m-job-foot">
          <span class="m-job-pct">${cur} / ${tot} (${pct}%)</span>
          ${canStop ? `<button class="m-job-stop" type="button" data-stop="${escHtml(j.job_id || "")}">停止</button>` : ""}
        </div>
      </div>`;
    }).join("");
    box.querySelectorAll("[data-stop]").forEach((btn) => {
      btn.onclick = () => stopJob(btn.dataset.stop);
    });
  }

  async function stopJob(jobId) {
    if (!jobId) return;
    try {
      await api(`/api/v2/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
      toast("已请求停止");
      setTimeout(loadJobs, 800);
    } catch (err) {
      toast(`停止失败: ${err.message}`);
    }
  }

  function scheduleTasksRefresh() {
    clearTimeout(tasksTimer);
    if (state.view === "tasks" && tasksTab === "jobs") {
      tasksTimer = setTimeout(loadTasks, 4000);
    }
  }

  async function loadLogs() {
    const box = $("m-logs-list");
    if (!box) return;
    const lv = $("m-log-level") ? $("m-log-level").value : "";
    box.innerHTML = '<div class="m-empty-tip">加载中…</div>';
    try {
      const res = await api(`/api/v2/logs?limit=200${lv ? `&level=${encodeURIComponent(lv)}` : ""}`);
      const logs = res.logs || [];
      if (!logs.length) {
        box.innerHTML = '<div class="m-empty-tip">暂无日志</div>';
        return;
      }
      box.innerHTML = logs.slice().reverse().map((e) => `
        <div class="m-log-row">
          <span class="t">${escHtml(String(e.ts || "").slice(5, 19))}</span>
          <span class="lv ${escHtml(e.level || "info")}">${escHtml(e.level || "info")}</span>
          <span class="msg">${escHtml(e.message || "")}</span>
        </div>`).join("");
    } catch (err) {
      box.innerHTML = `<div class="m-empty-tip">加载失败: ${escHtml(err.message)}</div>`;
    }
  }

  async function clearLogs() {
    if (!confirm("清空服务端运行日志？")) return;
    try {
      await api("/api/v2/logs/clear", { method: "POST" });
      toast("已清空");
      loadLogs();
    } catch (err) {
      toast(`清空失败: ${err.message}`);
    }
  }

  async function refreshCache() {
    try {
      await api("/api/v2/cache/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      state.cacheBust = Date.now();
      toast("缓存已刷新");
    } catch (err) {
      toast(`刷新失败: ${err.message}`);
    }
  }

  // ---------------- ScreenScraper / GameFAQs / 原始数据 ----------------
  let ssArchives = [];
  let gfEntries = [];
  let gfBindWorkKey = "";
  let rawWorkKey = "";

  async function openSsAdmin() {
    openSheet("m-sheet-ss-admin");
    $("m-ss-quota").textContent = "加载配额…";
    $("m-ss-list").innerHTML = '<div class="m-empty-tip">加载档案…</div>';
    try {
      const q = await api("/api/v2/ss/quota");
      const used = Number(q.requests_today || 0);
      const max = Number(q.maxrequestsperday || 0);
      $("m-ss-quota").innerHTML = `配额：<b>${used}</b> / ${max}（剩余 ${Number(q.remaining_today || 0)}） · 线程 ${q.maxthreads || 1} · 账号 ${escHtml(q.id || "-")}`;
    } catch (e) {
      $("m-ss-quota").textContent = "配额读取失败：" + e.message;
    }
    try {
      const res = await api("/api/v2/ss/archives");
      ssArchives = res.items || [];
      renderSsArchives();
    } catch (e) {
      $("m-ss-list").innerHTML = `<div class="m-empty-tip">加载失败: ${escHtml(e.message)}</div>`;
    }
  }

  function renderSsArchives() {
    const q = (($("m-ss-q") || {}).value || "").trim().toLowerCase();
    const list = ssArchives.filter((a) => !q || String(a.title || "").toLowerCase().includes(q) || String(a.ss_id || "").includes(q));
    const box = $("m-ss-list");
    if (!list.length) { box.innerHTML = '<div class="m-empty-tip">无匹配档案</div>'; return; }
    box.innerHTML = list.slice(0, 80).map((a) => `
      <div class="m-fs-row">
        <div class="m-fs-main">
          <div class="m-fs-name">${escHtml(a.title || a.subtitle || a.key)}</div>
          <div class="m-muted">${escHtml(a.platform)} · SS#${escHtml(a.ss_id)} · 媒体 ${a.media_downloaded}/${a.media_total}${a.bound ? " · 已绑定" : ""}</div>
        </div>
        <button class="m-btn m-btn-ghost m-btn-sm" type="button" data-ss-del="${escHtml(a.key)}" data-ss-plat="${escHtml(a.platform)}" data-ss-id="${escHtml(a.ss_id)}">删除</button>
      </div>`).join("") + (list.length > 80 ? `<div class="m-muted" style="padding:8px;">仅显示前 80 条（共 ${list.length}）</div>` : "");
    box.querySelectorAll("[data-ss-del]").forEach((btn) => {
      btn.onclick = () => ssDelete(btn.dataset.ssDel, btn.dataset.ssPlat, btn.dataset.ssId);
    });
  }

  async function ssDelete(key, platform, ssId) {
    if (!confirm(`删除档案 ${key}？`)) return;
    try {
      await api("/api/v2/ss/archives/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, platform, ss_id: ssId }),
      });
      ssArchives = ssArchives.filter((a) => a.key !== key);
      renderSsArchives();
      toast("已删除");
    } catch (e) {
      toast("删除失败：" + e.message);
    }
  }

  async function ssImport(file) {
    try {
      const data = JSON.parse(await file.text());
      await api("/api/v2/ss/archives/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data, filename: file.name }),
      });
      toast("已导入");
      const res = await api("/api/v2/ss/archives");
      ssArchives = res.items || [];
      renderSsArchives();
    } catch (e) {
      toast("导入失败：" + e.message, 3000);
    }
  }

  async function openGfAdmin(bindWorkKey) {
    gfBindWorkKey = bindWorkKey || "";
    openSheet("m-sheet-gf");
    const hint = $("m-gf-bind-hint");
    hint.classList.toggle("hidden", !gfBindWorkKey);
    if (gfBindWorkKey) hint.textContent = "点选条目将绑定到当前作品";
    $("m-gf-title").textContent = gfBindWorkKey ? "选择 GameFAQs 档案绑定" : "GameFAQs 档案";
    $("m-gf-list").innerHTML = '<div class="m-empty-tip">加载中…</div>';
    try {
      const res = await api("/api/v2/gamefaqs");
      gfEntries = res.items || [];
      renderGfList();
    } catch (e) {
      $("m-gf-list").innerHTML = `<div class="m-empty-tip">加载失败: ${escHtml(e.message)}</div>`;
    }
  }

  function renderGfList() {
    const q = (($("m-gf-q") || {}).value || "").trim().toLowerCase();
    const list = gfEntries.filter((g) => !q || String(g.title || "").toLowerCase().includes(q));
    const box = $("m-gf-list");
    if (!list.length) { box.innerHTML = '<div class="m-empty-tip">无匹配档案</div>'; return; }
    box.innerHTML = list.slice(0, 120).map((g) => `
      <div class="m-fs-row">
        <div class="m-fs-main" data-gf-key="${escHtml(g.key)}">
          <div class="m-fs-name">${escHtml(g.title || g.key)}</div>
          <div class="m-muted">${escHtml(g.platform_label || g.platform)} · #${escHtml(g.gamefaqs_id || "")}${g.bound ? " · 已绑定" : ""}${g.is_outdated ? " · 待更新" : ""}</div>
        </div>
        ${gfBindWorkKey ? "" : `<button class="m-btn m-btn-ghost m-btn-sm" type="button" data-gf-del="${escHtml(g.key)}">删除</button>`}
      </div>`).join("");
    box.querySelectorAll("[data-gf-key]").forEach((el) => {
      el.onclick = () => gfBind(el.dataset.gfKey);
    });
    box.querySelectorAll("[data-gf-del]").forEach((btn) => {
      btn.onclick = (ev) => { ev.stopPropagation(); gfDelete(btn.dataset.gfDel); };
    });
  }

  async function gfBind(key) {
    if (!gfBindWorkKey) return;
    try {
      await api("/api/v2/gamefaqs/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_key: gfBindWorkKey, gf_key: key }),
      });
      closeSheet("m-sheet-gf");
      toast("已绑定 GameFAQs");
      setTimeout(() => openDetail(gfBindWorkKey), 300);
    } catch (e) {
      toast("绑定失败：" + e.message, 3000);
    }
  }

  async function gfDelete(key) {
    if (!confirm("删除该 GameFAQs 档案？")) return;
    try {
      await api("/api/v2/gamefaqs/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      gfEntries = gfEntries.filter((g) => g.key !== key);
      renderGfList();
      toast("已删除");
    } catch (e) {
      toast("删除失败：" + e.message);
    }
  }

  async function gfImport(files) {
    let ok = 0;
    for (const f of files) {
      try {
        const data = JSON.parse(await f.text());
        await api("/api/v2/gamefaqs/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        });
        ok++;
      } catch (e) {
        toast(`${f.name} 导入失败：${e.message}`, 2600);
      }
    }
    if (ok) toast(`已导入 ${ok} 个`);
    try {
      const res = await api("/api/v2/gamefaqs");
      gfEntries = res.items || [];
      renderGfList();
    } catch (_) {}
  }

  let rawData = null;
  let rawTab = "ss";

  async function openRawSheet(workKey) {
    rawWorkKey = workKey;
    rawTab = "ss";
    openSheet("m-sheet-raw");
    $("m-raw-title").textContent = "原始数据 · " + (state.detailWork ? displayTitle(state.detailWork) : "");
    $("m-raw-pre").textContent = "加载中…";
    document.querySelectorAll("#m-raw-tabs .m-pill").forEach((b) => b.classList.toggle("active", b.dataset.rtab === "ss"));
    try {
      rawData = await api(`/api/v2/works/${encodeURIComponent(workKey)}/raw`);
      renderRaw();
    } catch (e) {
      $("m-raw-pre").textContent = "加载失败：" + e.message;
    }
  }

  function renderRaw() {
    const pre = $("m-raw-pre");
    if (!rawData) { pre.textContent = "无数据"; return; }
    let obj = null;
    if (rawTab === "ss") obj = rawData.raw != null ? rawData.raw : (rawData.ss != null ? rawData.ss : rawData);
    else if (rawTab === "gf") obj = rawData.gamefaqs != null ? rawData.gamefaqs : (rawData.gf != null ? rawData.gf : null);
    pre.textContent = obj == null ? "无数据" : JSON.stringify(obj, null, 2);
  }

  async function runAudit() {
    if (!rawWorkKey) return;
    $("m-raw-pre").textContent = "审计中…";
    document.querySelectorAll("#m-raw-tabs .m-pill").forEach((b) => b.classList.toggle("active", b.dataset.rtab === "audit"));
    rawTab = "audit";
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(rawWorkKey)}/audit`, { method: "POST" });
      $("m-raw-pre").textContent = JSON.stringify(res, null, 2);
    } catch (e) {
      $("m-raw-pre").textContent = "审计失败：" + e.message;
    }
  }

  async function runBackfill() {
    if (!rawWorkKey) return;
    try {
      await api(`/api/v2/works/${encodeURIComponent(rawWorkKey)}/backfill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ download_missing: false }),
      });
      toast("离线回填完成");
      setTimeout(() => openDetail(rawWorkKey), 400);
    } catch (e) {
      toast("回填失败：" + e.message, 3000);
    }
  }

  // ---------------- 刮削：单平台 / 批量 ----------------
  function openPlatScrape() {
    if (!state.currentPlatform) return;
    const p = state.currentPlatform;
    $("m-plat-scrape-info").textContent = `[${p.short || p.id}] ${p.name} · 共 ${state.works.length} 款作品`;
    openSheet("m-sheet-plat-scrape");
  }

  async function startPlatScrape(mode) {
    if (!state.currentPlatform) return;
    const pid = state.currentPlatform.id;
    closeSheet("m-sheet-plat-scrape");
    try {
      await api(`/api/v2/platforms/${encodeURIComponent(pid)}/scrape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      toast("已提交刮削任务");
      showView("tasks");
      loadTasks();
    } catch (err) {
      toast(`刮削失败: ${err.message}`);
    }
  }

  async function openBatchScrape() {
    if (!state.platforms.length) {
      try { await loadPlatforms(); } catch (_) {}
    }
    const box = $("m-batch-plats");
    const list = state.platforms.filter((p) => Number(p.work_count || 0) > 0);
    box.innerHTML = list.map((p) => `
      <label class="m-batch-row">
        <input type="checkbox" value="${escHtml(p.id)}" />
        <span class="nm">${escHtml(p.short || p.id.toUpperCase())} · ${escHtml(p.name || "")}</span>
        <span class="ct">${Number(p.work_count || 0)}</span>
      </label>`).join("") || '<div class="m-empty-tip">暂无平台</div>';
    openSheet("m-sheet-batch-scrape");
  }

  async function startBatchScrape() {
    const ids = [...document.querySelectorAll("#m-batch-plats input:checked")].map((el) => el.value);
    if (!ids.length) { toast("请先勾选平台"); return; }
    const mode = $("m-batch-mode") ? $("m-batch-mode").value : "full";
    closeSheet("m-sheet-batch-scrape");
    try {
      await api("/api/v2/scrape/platforms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platforms: ids, mode }),
      });
      toast(`已提交 ${ids.length} 个平台的刮削`);
      showView("tasks");
      loadTasks();
    } catch (err) {
      toast(`提交失败: ${err.message}`);
    }
  }

  document.querySelectorAll("#m-bottom-nav .m-nav-item").forEach((b) => {
    b.onclick = () => {
      const tab = b.dataset.tab;
      stopDetailVideo();
      if (tab !== "tasks") clearTimeout(tasksTimer);
      showView(tab);
      if (tab === "files") loadFsDir();
      if (tab === "tasks") loadTasks();
    };
  });

  loadHealth();
  (async () => {
    try {
      await loadPlatforms();
    } catch (_) {}
    navReady = true;
    const initial = parseHash();
    try {
      if (initial) {
        await restoreRoute(initial);
      }
      history.replaceState(routeState(), "", hashFor(routeState()));
    } catch (e) {}
  })();
})();
