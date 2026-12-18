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
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      if (m[2] === "00") return m[1];
      if (m[3] === "00") return `${m[1]}-${m[2]}`;
      return s;
    }
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 8) {
      const y = digits.slice(0, 4);
      const mo = digits.slice(4, 6);
      const d = digits.slice(6, 8);
      if (mo === "00") return y;
      if (d === "00") return `${y}-${mo}`;
      return `${y}-${mo}-${d}`;
    }
    if (digits.length === 6) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}`;
    return s;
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

  // ==================== GameFAQs 完整数据总览（与 PC 端展示页对齐） ====================
  const AP_LIBRETRO_REPOS = {
    nes: ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"],
    famicom: ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"],
    fc: ["Nintendo_-_Nintendo_Entertainment_System", "Nintendo_-_Family_Computer_Disk_System"],
    fds: ["Nintendo_-_Family_Computer_Disk_System", "Nintendo_-_Nintendo_Entertainment_System"],
    snes: ["Nintendo_-_Super_Nintendo_Entertainment_System"],
    sfc: ["Nintendo_-_Super_Nintendo_Entertainment_System"],
    gba: ["Nintendo_-_Game_Boy_Advance"],
    gb: ["Nintendo_-_Game_Boy"],
    gameboy: ["Nintendo_-_Game_Boy"],
    gbc: ["Nintendo_-_Game_Boy_Color"],
    nds: ["Nintendo_-_Nintendo_DS"],
    ds: ["Nintendo_-_Nintendo_DS"],
    "3ds": ["Nintendo_-_Nintendo_3DS"],
    n3ds: ["Nintendo_-_Nintendo_3DS"],
    n64: ["Nintendo_-_Nintendo_64"],
    gc: ["Nintendo_-_GameCube"],
    gamecube: ["Nintendo_-_GameCube"],
    wii: ["Nintendo_-_Wii"],
    wiiu: ["Nintendo_-_Wii_U"],
    switch: ["Nintendo_-_Nintendo_Switch"],
    ns: ["Nintendo_-_Nintendo_Switch"],
    ps: ["Sony_-_PlayStation"],
    ps1: ["Sony_-_PlayStation"],
    psx: ["Sony_-_PlayStation"],
    ps2: ["Sony_-_PlayStation_2"],
    ps3: ["Sony_-_PlayStation_3"],
    psp: ["Sony_-_PlayStation_Portable"],
    vita: ["Sony_-_PlayStation_Vita"],
    psvita: ["Sony_-_PlayStation_Vita"],
    genesis: ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_Mega-CD_-_Sega_CD"],
    megadrive: ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_Mega-CD_-_Sega_CD"],
    md: ["Sega_-_Mega_Drive_-_Genesis", "Sega_-_Mega-CD_-_Sega_CD"],
    segacd: ["Sega_-_Mega-CD_-_Sega_CD", "Sega_-_Mega_Drive_-_Genesis"],
    "sega cd": ["Sega_-_Mega-CD_-_Sega_CD", "Sega_-_Mega_Drive_-_Genesis"],
    saturn: ["Sega_-_Saturn"],
    sat: ["Sega_-_Saturn"],
    dreamcast: ["Sega_-_Dreamcast"],
    dc: ["Sega_-_Dreamcast"],
    "pc-engine cd": ["NEC_-_PC_Engine_CD_-_TurboGrafx-CD", "NEC_-_PC_Engine_-_TurboGrafx_16"],
    pcecd: ["NEC_-_PC_Engine_CD_-_TurboGrafx-CD", "NEC_-_PC_Engine_-_TurboGrafx_16"],
    pcengine: ["NEC_-_PC_Engine_-_TurboGrafx_16", "NEC_-_PC_Engine_CD_-_TurboGrafx-CD"],
    pce: ["NEC_-_PC_Engine_-_TurboGrafx_16", "NEC_-_PC_Engine_CD_-_TurboGrafx-CD"],
    tg16: ["NEC_-_PC_Engine_-_TurboGrafx_16", "NEC_-_PC_Engine_CD_-_TurboGrafx-CD"],
    arcade: ["MAME"],
    mame: ["MAME"],
    fbneo: ["FBNeo_-_Arcade_Games", "MAME"],
    neogeo: ["SNK_-_Neo_Geo"],
    sms: ["Sega_-_Master_System_-_Mark_III"],
    mastersystem: ["Sega_-_Master_System_-_Mark_III"],
    gg: ["Sega_-_Game_Gear"],
    gamegear: ["Sega_-_Game_Gear"],
    msx: ["Microsoft_-_MSX"],
    wonderswan: ["Bandai_-_WonderSwan"],
    ws: ["Bandai_-_WonderSwan"],
    wsc: ["Bandai_-_WonderSwan_Color"],
    wonderswancolor: ["Bandai_-_WonderSwan_Color"],
    ngpc: ["SNK_-_Neo_Geo_Pocket_Color"],
    xbox: ["Microsoft_-_Xbox"],
    xb: ["Microsoft_-_Xbox"],
    x360: ["Microsoft_-_Xbox_360"],
    dos: ["DOS"],
  };
  const apAutoResolvedKeys = new Set();

  function apResolveLibretroRepos(platform) {
    const key = String(platform || "").trim().toLowerCase();
    if (!key) return [];
    if (AP_LIBRETRO_REPOS[key]) return AP_LIBRETRO_REPOS[key];
    for (const [k, repos] of Object.entries(AP_LIBRETRO_REPOS)) {
      if (key.includes(k)) return repos;
    }
    return [];
  }

  function apBuildTitleVariants(raw) {
    if (!raw) return [];
    const base = String(raw).replace(/\s*[\(\[].*?[\)\]]\s*/g, " ").replace(/\s+/g, " ").trim();
    if (!base) return [];
    const seeds = [base];
    if (base.includes(" & ")) seeds.push(base.replace(/ & /g, " and "));
    if (base.includes(" and ")) seeds.push(base.replace(/ and /g, " & "));
    const out = [];
    for (const t of seeds) {
      const hyphenTitle = t.replace(/:\s*/g, " - ");
      const colonUnder = t.replace(/:\s*/g, "_ ");
      for (const form of [hyphenTitle, t, colonUnder]) {
        const cleanForm = form.replace(/\s+/g, " ").trim();
        if (!cleanForm) continue;
        if (/^The\s+/i.test(cleanForm)) {
          const parts = cleanForm.split(" - ");
          out.push(`${parts[0].slice(4).trim()}, The${parts.length > 1 ? ` - ${parts.slice(1).join(" - ")}` : ""}`);
          out.push(`${cleanForm.slice(4).trim()}, The`);
        } else if (/^A\s+/i.test(cleanForm)) {
          const parts = cleanForm.split(" - ");
          out.push(`${parts[0].slice(2).trim()}, A${parts.length > 1 ? ` - ${parts.slice(1).join(" - ")}` : ""}`);
          out.push(`${cleanForm.slice(2).trim()}, A`);
        }
        out.push(cleanForm);
        const camelSplit = cleanForm.replace(/([a-z])([A-Z])/g, "$1 $2");
        if (camelSplit !== cleanForm) out.push(camelSplit);
      }
    }
    return [...new Set(out.filter(Boolean))];
  }

  function apBuildLibretroUrls(platform, title, preferredRegion = "us") {
    const repos = apResolveLibretroRepos(platform);
    if (!repos.length || !title) return [];
    const pref = String(preferredRegion || "us").toLowerCase();
    const regionTags = (pref === "jp" || pref === "japan")
      ? ["(Japan)", "(Japan, USA) (En,Ja)", "(Japan, USA)", "(World) (Ja)", "(World)", "(USA)", "(Europe)", ""]
      : (pref === "eu" || pref === "europe"
        ? ["(Europe)", "(USA, Europe)", "(World)", "(USA)", "(Japan)", ""]
        : ["(USA)", "(USA, Europe)", "(Japan, USA) (En,Ja)", "(Japan, USA)", "(Europe)", "(Japan)", ""]);
    const urls = [];
    const seen = new Set();
    for (const variant of apBuildTitleVariants(title)) {
      const clean = variant.replace(/[&]/g, "_").replace(/[/\\:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
      for (const repo of repos) {
        for (const rTag of regionTags) {
          const fn = encodeURIComponent(`${clean}${rTag ? ` ${rTag}` : ""}.png`);
          const u = `https://cdn.jsdelivr.net/gh/libretro-thumbnails/${encodeURIComponent(repo)}@master/Named_Boxarts/${fn}`;
          if (!seen.has(u)) {
            seen.add(u);
            urls.push(u);
          }
        }
      }
    }
    return urls;
  }

  function getApCoverCandidates(ap, fallbackPlatform) {
    const raw = [];
    const pushUrl = (u) => {
      const s = String(u || "").trim();
      if (!s || s.includes("gamefaqs.gamespot.com")) return;
      if (!raw.includes(s)) raw.push(s);
    };
    const covers = ap?.covers || {};
    pushUrl(ap?.local_cover_url);
    pushUrl(covers.jp);
    pushUrl(ap?.cover_url);
    pushUrl(ap?.cover_url_fallback);
    pushUrl(covers.us);
    pushUrl(covers.eu);

    const plat = ap?.platform || fallbackPlatform || "";
    const titles = ap?.titles || {};
    if (titles.jp) apBuildLibretroUrls(plat, titles.jp, "jp").forEach(pushUrl);
    if (titles.us) apBuildLibretroUrls(plat, titles.us, "us").forEach(pushUrl);
    if (titles.eu) apBuildLibretroUrls(plat, titles.eu, "eu").forEach(pushUrl);
    if (ap?.title) {
      apBuildLibretroUrls(plat, ap.title, "jp").forEach(pushUrl);
      apBuildLibretroUrls(plat, ap.title, "us").forEach(pushUrl);
    }
    return raw;
  }

  function adjustApRotatedImage(img) {
    if (!img || !img.classList.contains("is-rotated-vertical")) return;
    const box = img.parentElement;
    if (!box) return;
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    if (!nw || !nh) return;
    const innerW = Math.max(40, (box.clientWidth || 100) - 6);
    const innerH = Math.max(40, (box.clientHeight || 130) - 6);
    const scale = Math.min(innerW / nh, innerH / nw);
    img.style.width = `${Math.floor(nw * scale)}px`;
    img.style.height = `${Math.floor(nh * scale)}px`;
    img.style.transform = "rotate(90deg)";
    img.style.transformOrigin = "center center";
  }

  function renderApCardHtml(ap, fallbackPlatform) {
    const cands = getApCoverCandidates(ap, fallbackPlatform);
    const firstUrl = cands[0] || "";
    const restUrls = cands.slice(1);
    const title = ap?.title || "-";
    const plat = ap?.platform || fallbackPlatform || "";
    const href = ap?.url || (title && title !== "-" ? `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(title)}` : "#");
    const regTag = ap?.covers?.jp ? "JP" : (plat ? String(plat).toUpperCase().slice(0, 8) : "");
    const imgHtml = firstUrl
      ? `<img class="ap-thumb" src="${escHtml(firstUrl)}" data-fallbacks='${escHtml(JSON.stringify(restUrls))}' alt="${escHtml(title)}" loading="lazy" referrerpolicy="no-referrer" /><div class="ap-thumb-fallback hidden">🎮</div><div class="ap-rot-badge hidden">🔄</div>`
      : `<div class="ap-thumb-fallback">🎮</div>`;
    return `
      <a class="ap-card" href="${escHtml(href)}" target="_blank" rel="noopener">
        <div class="ap-cover-box">
          ${imgHtml}
          ${regTag ? `<span class="ap-badge">${escHtml(regTag)}</span>` : ""}
        </div>
        <div class="ap-info">
          <div class="ap-title">${escHtml(title)}</div>
          <div class="ap-meta">${escHtml(plat || "GameFAQs ↗")}</div>
        </div>
      </a>
    `;
  }

  function wireGfVisualInteractions(root) {
    if (!root) return;
    root.querySelectorAll("img[data-fallbacks]").forEach((img) => {
      if (img.dataset.apWired) return;
      img.dataset.apWired = "1";
      const updateOrientation = () => {
        const box = img.parentElement;
        const rotBadge = box?.querySelector(".ap-rot-badge");
        if (img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth > img.naturalHeight * 1.05) {
          img.classList.add("is-rotated-vertical");
          if (rotBadge) rotBadge.classList.remove("hidden");
          adjustApRotatedImage(img);
        } else {
          img.classList.remove("is-rotated-vertical");
          if (rotBadge) rotBadge.classList.add("hidden");
          img.style.width = "";
          img.style.height = "";
          img.style.transform = "";
        }
      };
      if (img.complete && img.naturalWidth > 0) updateOrientation();
      img.addEventListener("load", updateOrientation);
      img.addEventListener("error", () => {
        img.classList.remove("is-rotated-vertical");
        img.style.width = "";
        img.style.height = "";
        img.style.transform = "";
        const rotBadge = img.parentElement?.querySelector(".ap-rot-badge");
        if (rotBadge) rotBadge.classList.add("hidden");
        let queue = [];
        try { queue = JSON.parse(img.dataset.fallbacks || "[]"); } catch (_) { queue = []; }
        if (queue.length > 0) {
          const next = queue.shift();
          img.dataset.fallbacks = JSON.stringify(queue);
          img.src = next;
        } else {
          img.classList.add("hidden");
          const fb = img.parentElement?.querySelector(".ap-thumb-fallback");
          if (fb) fb.classList.remove("hidden");
        }
      });
    });

    root.querySelectorAll(".gf-credit-toggle").forEach((btn) => {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        const block = btn.closest(".gf-credit-plat");
        const extraEl = block?.querySelector(".gf-credit-extra");
        if (!extraEl) return;
        const expanded = extraEl.classList.toggle("hidden") === false;
        btn.textContent = expanded ? `▴ 收起其余 ${btn.dataset.extra || ""} 项` : `▾ 展开全部 ${btn.dataset.total || ""} 项职位（余 ${btn.dataset.extra || ""} 项）`;
      });
    });
    root.querySelectorAll(".gf-extra-info-toggle").forEach((btn) => {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        const box = btn.parentElement?.nextElementSibling;
        if (!box) return;
        const expanded = box.classList.toggle("hidden") === false;
        btn.textContent = expanded ? "▴ 收起冷知识 / 台词 / 系列关联" : `▾ 展开冷知识 / 台词 / 系列关联 (${btn.dataset.count || 0})`;
      });
    });
  }

  function parseGfPctNum(val) {
    if (val === null || val === undefined || val === "") return null;
    const s = String(val).trim();
    if (s.endsWith("%")) {
      const n = parseFloat(s.slice(0, -1));
      return Number.isFinite(n) ? n : null;
    }
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return n <= 1 ? n * 100 : n;
  }

  function formatGfPct(val) {
    const pct = parseGfPctNum(val);
    if (pct === null) return "-";
    return `${pct.toFixed(pct >= 10 || pct === 0 ? 1 : 2)}%`;
  }

  function renderGfBreakdownRows(obj, colorStyle = "") {
    const entries = Object.entries(obj || {});
    if (!entries.length) return `<div class="m-muted">暂无分布统计</div>`;
    return entries.map(([label, val]) => {
      const pctNum = parseGfPctNum(val);
      const wPct = pctNum !== null ? Math.min(100, Math.max(0, pctNum)) : 0;
      return `
        <div class="m-bar-row">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(label)}">${escHtml(label)}</span>
          <div class="m-bar-track"><div class="m-bar-fill" style="width:${wPct.toFixed(2)}%;${colorStyle}"></div></div>
          <span class="m-muted" style="text-align:right;">${escHtml(formatGfPct(val))}</span>
        </div>
      `;
    }).join("");
  }

  function normGfCreditPlat(p) {
    const s = String(p || "").trim().toLowerCase();
    const map = {
      fc: "nes", nes: "nes", famicom: "nes", fds: "nes",
      sfc: "snes", snes: "snes",
      arc: "arcade", arcade: "arcade",
      gen: "genesis", md: "genesis", genesis: "genesis", megadrive: "genesis",
      ps: "ps1", ps1: "ps1", psx: "ps1",
      pce: "pce", tg16: "pce",
      nds: "ds", ds: "ds",
      sat: "saturn", saturn: "saturn",
      dc: "dreamcast", dreamcast: "dreamcast",
      gc: "gc", gamecube: "gc",
    };
    return map[s] || s;
  }

  function computeGfFirstReleaseSummary(g, sum, releases, otherPlats) {
    const platRelDates = (releases || [])
      .map((r) => ({ raw: String(r.release_date || ""), fmt: fmtDate(r.release_date), reg: r.region || "" }))
      .filter((x) => /^\d{4}/.test(x.fmt))
      .sort((a, b) => a.raw.localeCompare(b.raw));
    const platFirst = platRelDates[0] || null;
    const sumFirstFmt = fmtDate(sum.first_release);
    const origObj = sum.original_first_release;
    if (origObj?.date) {
      const origFmt = fmtDate(origObj.date);
      let s = `最初首发: ${origFmt}${origObj.platform ? ` (${origObj.platform})` : ""}`;
      if (platFirst) s += ` · ${g.platform || "本平台"}首发: ${platFirst.fmt} (${platFirst.reg || "-"})`;
      return s;
    }
    if (sumFirstFmt && platFirst && sumFirstFmt < platFirst.fmt) {
      const origHint = (otherPlats || []).some((p) => /arcade|arc/i.test(p)) ? "街机/原版" : "跨平台原版";
      return `最初首发(${origHint}): ${sumFirstFmt} (${sum.first_release_region || "-"}) · ${g.platform || "本平台"}首发: ${platFirst.fmt} (${platFirst.reg || "-"})`;
    }
    if (platFirst) {
      const hasArcade = (otherPlats || []).some((p) => /arcade|arc/i.test(p));
      return `${g.platform || "本平台"}首发: ${platFirst.fmt} (${platFirst.reg || "-"})${hasArcade ? " · 街机/原版另见下方平台" : ""}`;
    }
    return `首发: ${sumFirstFmt || "-"} (${sum.first_release_region || "-"})`;
  }

  async function resolveGamefaqsAlsoPlayingCovers(force = false) {
    const w = state.detailWork;
    const gfKey = w?.gamefaqs_key;
    if (!gfKey || !w?.gamefaqs_data?.game) return;
    const btn = $("m-btn-showcase-resolve-ap");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "解析 CDN 外链中...";
    }
    try {
      const res = await api("/api/v2/gamefaqs/resolve-playing-covers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gf_key: gfKey,
          download_remote: false,
          persist: true,
          verify_cdn: true,
          force: Boolean(force),
        }),
      });
      if (Array.isArray(res.items) && w.gamefaqs_data?.game) {
        w.gamefaqs_data.game.also_playing = res.items;
      }
      renderDetailGf();
      if (btn && $("m-btn-showcase-resolve-ap")) {
        $("m-btn-showcase-resolve-ap").textContent = `✅ 外链 ${res.linked_count ?? 0} / 本地 ${res.cached_count ?? 0}`;
      }
    } catch (err) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🇯🇵 校准封面外链";
      }
      if (force) toast(`封面外链校准失败: ${err.message}`);
    }
  }

  async function unbindGfFromDetail() {
    const w = state.detailWork;
    if (!w) return;
    if (!confirm("确定解除当前作品的 GameFAQs 关联吗？")) return;
    try {
      await api("/api/v2/gamefaqs/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unbind", work_key: w.work_key }),
      });
      closeSheet("m-sheet-gf");
      await openDetail(w.work_key);
      toast("已解除 GameFAQs 关联");
    } catch (e) {
      toast("解绑失败：" + e.message, 3000);
    }
  }

  function renderDetailGf() {
    const w = state.detailWork;
    const card = $("m-gf-card");
    const box = $("m-gf-showcase");
    const badge = $("m-gf-badge");
    const linkEl = $("m-gf-link");
    const unbindBtn = $("m-btn-gf-unbind-card");
    const bindBtn = $("m-btn-gf-bind-card");
    if (!card || !box || !w) return;

    card.classList.remove("hidden");
    if (bindBtn) bindBtn.onclick = () => openGfAdmin(w.work_key);
    if (unbindBtn) {
      unbindBtn.classList.toggle("hidden", !w.gamefaqs_key);
      unbindBtn.onclick = unbindGfFromDetail;
    }

    const gfObj = w.gamefaqs_data;
    const g = gfObj?.game;
    if (!g) {
      if (badge) badge.textContent = "未关联";
      if (linkEl) linkEl.classList.add("hidden");
      const firstRel = (w.releases || [])[0] || {};
      const q = (w.title_en || firstRel.clean_title_en || w.title_zh || "").trim();
      const sHref = q ? `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(q)}` : "https://gamefaqs.gamespot.com/";
      box.innerHTML = `
        <div class="m-muted">当前作品尚未关联 GameFAQs JSON。可前往 GameFAQs 搜索直传或绑定本地已导入条目。</div>
        <div class="m-inline-form" style="margin-top:8px;">
          <a class="m-btn m-btn-ghost m-btn-sm" href="${escHtml(sHref)}" target="_blank" rel="noopener">🔍 去 GameFAQs 搜索 ↗</a>
          <button id="m-btn-gf-empty-bind" class="m-btn m-btn-accent m-btn-sm" type="button">📘 选择已导入条目绑定</button>
        </div>
      `;
      const eb = $("m-btn-gf-empty-bind");
      if (eb) eb.onclick = () => openGfAdmin(w.work_key);
      return;
    }

    const hdr = gfObj.header || {};
    const sum = g.summary || {};
    const stats = g.community_stats || {};
    const curNorm = normGfCreditPlat(g.platform);
    const allReleases = Array.isArray(g.release_data) ? g.release_data : [];
    const platReleases = allReleases.filter((rel) => {
      const p = rel?.canon_platform || rel?.platform;
      return !p || !curNorm || normGfCreditPlat(p) === curNorm;
    });

    const platRelDates = platReleases
      .map((r) => ({ raw: String(r.release_date || ""), fmt: fmtDate(r.release_date), reg: r.region || "" }))
      .filter((x) => /^\d{4}/.test(x.fmt))
      .sort((a, b) => a.raw.localeCompare(b.raw));
    const platFirst = platRelDates[0] || null;
    const datePart = platFirst
      ? `${platFirst.fmt}${platFirst.reg ? ` (${platFirst.reg})` : ""}`
      : (fmtDate(sum.first_release) ? `${fmtDate(sum.first_release)}${sum.first_release_region ? ` (${sum.first_release_region})` : ""}` : "");
    if (badge) badge.textContent = `${g.platform || ""} · #${hdr.gamefaqs_id || "-"}${datePart ? ` · ${datePart}` : ""}`;

    if (linkEl) {
      if (hdr.game_url) {
        linkEl.href = hdr.game_url;
        linkEl.classList.remove("hidden");
      } else {
        linkEl.classList.add("hidden");
      }
    }

    const rScore = stats.rating?.score ?? null;
    const rPct = rScore != null ? Math.min(100, Math.max(0, Math.round((Number(rScore) / 5) * 100))) : 0;
    const rVotes = stats.rating?.total_votes ?? stats.rating?.votes ?? null;
    const diffLvl = stats.difficulty?.level ?? stats.difficulty?.score ?? stats.difficulty?.consensus ?? null;
    const diffPct = typeof diffLvl === "number" ? Math.min(100, Math.max(0, Math.round((diffLvl / 5) * 100))) : 0;
    const diffVotes = stats.difficulty?.total_votes ?? stats.difficulty?.votes ?? null;
    const lenHours = stats.length?.hours ?? stats.length?.score ?? stats.length?.consensus ?? null;
    const lenVotes = stats.length?.total_votes ?? stats.length?.votes ?? null;

    const otherPlats = Array.isArray(g.other_platforms) ? g.other_platforms : [];
    const alsoPlaying = Array.isArray(g.also_playing) ? g.also_playing : (Array.isArray(stats.also_playing) ? stats.also_playing : []);
    const triviaEntries = Object.entries(g.trivia || {}).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "冷知识", ...it })));
    const quoteEntries = Object.entries(g.quotes || {}).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "台词", ...it })));
    const connEntries = Object.entries(g.connections || {}).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "关联", ...it })));
    const triviaCnt = triviaEntries.length;
    const quoteCnt = quoteEntries.length;
    const connCnt = connEntries.length;

    const ratingBreakdown = stats.rating?.breakdown || {};
    const diffBreakdown = stats.difficulty?.breakdown || {};
    const lenBreakdown = stats.length?.breakdown || {};
    const ownBreakdown = stats.collection?.ownership?.breakdown || {};
    const progBreakdown = stats.collection?.progress?.breakdown || {};

    const akaChips = Object.entries(sum.also_known_as || {}).flatMap(([reg, arr]) =>
      (Array.isArray(arr) ? arr : [arr]).filter(Boolean).map((name) => `<span class="m-raw-chip"><b>${escHtml(reg)}</b>: ${escHtml(name)}</span>`)
    ).join("");

    const GF_PLAT_DEFAULT_YEARS = {
      arcade: 1978, pc: 1981, dos: 1981, c64: 1982, msx: 1983, nes: 1983, famicom: 1983, fds: 1986,
      sms: 1985, pce: 1987, pcecd: 1988, genesis: 1988, md: 1988, gb: 1989, gg: 1990, snes: 1990, sfc: 1990,
      neogeo: 1990, segacd: 1991, "3do": 1993, saturn: 1994, ps1: 1994, psx: 1994, virtualboy: 1995, n64: 1996,
      gbc: 1998, dreamcast: 1998, ws: 1999, wsc: 2000, ps2: 2000, gba: 2001, gc: 2001, xbox: 2001,
      ds: 2004, nds: 2004, psp: 2004, x360: 2005, xbox360: 2005, wii: 2006, ps3: 2006,
      mobile: 2007, ios: 2007, android: 2008, "3ds": 2011, n3ds: 2011, vita: 2011, psvita: 2011,
      wiiu: 2012, ps4: 2013, xboxone: 2013, xone: 2013, switch: 2017, ps5: 2020, xsx: 2020,
    };
    const resolveGfPlatNorm = (lbl) => {
      const raw = String(lbl || "").trim().toLowerCase();
      if (!raw) return "";
      if (/virtual console.*wii\s*u|\bwii\s*u\b|\bwiiu\b/.test(raw)) return "wiiu";
      if (/virtual console.*3ds|\bnintendo\s*3ds\b|\b3ds\b|\bn3ds\b/.test(raw)) return "n3ds";
      if (/virtual console|\bwii\b/.test(raw)) return "wii";
      if (/\bnintendo switch\b|\bswitch\b|\bns\b/.test(raw)) return "switch";
      if (/\bgame boy advance\b|\bgba\b/.test(raw)) return "gba";
      if (/\bgame boy color\b|\bgbc\b/.test(raw)) return "gbc";
      if (/\bgame boy\b|\bgb\b/.test(raw)) return "gb";
      if (/\bsuper nintendo\b|\bsuper famicom\b|\bsnes\b|\bsfc\b/.test(raw)) return "snes";
      if (/\bnintendo 64\b|\bn64\b/.test(raw)) return "n64";
      if (/\bgamecube\b|\bngc\b|\bgc\b/.test(raw)) return "gc";
      if (/\bnintendo ds\b|\bnds\b|\bds\b/.test(raw)) return "ds";
      if (/\bfamicom disk system\b|\bfds\b/.test(raw)) return "fds";
      if (/\bfamicom\b|\bnes\b|\bfc\b/.test(raw)) return "nes";
      if (/\bplaystation 5\b|\bps5\b/.test(raw)) return "ps5";
      if (/\bplaystation 4\b|\bps4\b/.test(raw)) return "ps4";
      if (/\bplaystation 3\b|\bps3\b/.test(raw)) return "ps3";
      if (/\bplaystation 2\b|\bps2\b/.test(raw)) return "ps2";
      if (/\bplaystation vita\b|\bps\s*vita\b|\bvita\b|\bpsv\b/.test(raw)) return "vita";
      if (/\bplaystation portable\b|\bpsp\b/.test(raw)) return "psp";
      if (/\bplaystation\b|\bps1\b|\bpsx\b|\bps\b/.test(raw)) return "ps1";
      if (/\bxbox series\b|\bxsx\b/.test(raw)) return "xsx";
      if (/\bxbox one\b|\bxboxone\b|\bxone\b/.test(raw)) return "xboxone";
      if (/\bxbox 360\b|\bx360\b/.test(raw)) return "x360";
      if (/\bsega saturn\b|\bsaturn\b|\bss\b/.test(raw)) return "saturn";
      if (/\bdreamcast\b|\bdc\b/.test(raw)) return "dreamcast";
      if (/\bsega cd\b|\bmega-?cd\b|\bsegacd\b/.test(raw)) return "segacd";
      if (/\bturbografx-?cd\b|\bpc engine cd\b|\bpcecd\b/.test(raw)) return "pcecd";
      if (/\bturbografx-?16\b|\bpc engine\b|\bpce\b|\btg16\b/.test(raw)) return "pce";
      if (/\bsega master system\b|\bmaster system\b|\bsms\b/.test(raw)) return "sms";
      if (/\bgame gear\b|\bgg\b/.test(raw)) return "gg";
      if (/\bwonderswan color\b|\bwsc\b/.test(raw)) return "wsc";
      if (/\bwonderswan\b|\bws\b/.test(raw)) return "ws";
      if (/\bneo\s*geo\b|\bneogeo\b/.test(raw)) return "neogeo";
      if (/\bwindows\b|\bpc\b|\bdos\b/.test(raw)) return "pc";
      if (/\biphone\b|\bipad\b|\bios\b/.test(raw)) return "ios";
      if (/\bandroid\b/.test(raw)) return "android";
      return normGfCreditPlat(raw);
    };

    const platGameDateMap = new Map();
    allReleases.forEach((rel) => {
      const pn = resolveGfPlatNorm(rel?.canon_platform || rel?.platform);
      const dt = fmtDate(rel?.release_date);
      const ym = String(dt || "").match(/^(\d{4})(?:-(\d{2})-(\d{2}))?/);
      if (pn && ym) {
        const y = parseInt(ym[1], 10);
        const dateKey = ym[2] && ym[3] ? `${ym[1]}-${ym[2]}-${ym[3]}` : `${ym[1]}-99-99`;
        const prev = platGameDateMap.get(pn);
        if (!prev || dateKey.localeCompare(prev.dateKey) < 0) platGameDateMap.set(pn, { year: y, dateKey });
      }
    });
    const catalogYearMap = new Map();
    (state.platforms || []).forEach((pl) => {
      if (pl?.id && pl?.year) catalogYearMap.set(resolveGfPlatNorm(pl.id), Number(pl.year));
      if (pl?.short && pl?.year) catalogYearMap.set(resolveGfPlatNorm(pl.short), Number(pl.year));
    });
    const sortedOtherPlats = [...otherPlats].map((p) => {
      const pn = resolveGfPlatNorm(p);
      const rec = platGameDateMap.get(pn) || null;
      const hwY = catalogYearMap.get(pn) ?? GF_PLAT_DEFAULT_YEARS[pn] ?? 9999;
      return { label: p, relYear: rec ? rec.year : null, relDateKey: rec ? rec.dateKey : "", hwYear: hwY };
    }).sort((a, b) => {
      const aHas = a.relYear !== null ? 0 : 1;
      const bHas = b.relYear !== null ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      return aHas === 0 ? (a.relDateKey.localeCompare(b.relDateKey) || a.label.localeCompare(b.label)) : (a.hwYear - b.hwYear || a.label.localeCompare(b.label));
    });
    const otherPlatChips = sortedOtherPlats.length
      ? sortedOtherPlats.map((it) => `<span class="gf-plat-pill">${escHtml(it.label)}${it.relYear ? `<span class="gf-plat-yr">${it.relYear}</span>` : ""}</span>`).join("")
      : `<span class="m-muted">仅当前平台 / 暂无其他平台记录</span>`;

    const firstRelSummary = computeGfFirstReleaseSummary(g, sum, platReleases, otherPlats);

    const creditsObj = g.game_credits || {};
    const origRawPlat = sum.original_first_release?.platform || "";
    const hasArcadeHint = otherPlats.some((p) => /arcade|arc/i.test(p)) || Object.keys(creditsObj).some((k) => normGfCreditPlat(k) === "arcade");
    const origNorm = origRawPlat ? normGfCreditPlat(origRawPlat) : (hasArcadeHint && curNorm !== "arcade" ? "arcade" : "");
    const creditPlats = Object.keys(creditsObj).filter((cp) => {
      const n = normGfCreditPlat(cp);
      return n === curNorm || (origNorm && n === origNorm);
    }).sort((a, b) => {
      const na = normGfCreditPlat(a);
      const nb = normGfCreditPlat(b);
      const ra = na === curNorm ? 0 : (na === origNorm ? 1 : 2);
      const rb = nb === curNorm ? 0 : (nb === origNorm ? 1 : 2);
      return ra - rb || a.localeCompare(b);
    });
    const shownCreditCnt = creditPlats.reduce((acc, cp) => {
      const roles = creditsObj[cp] || {};
      return acc + Object.values(roles).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0);
    }, 0);
    const renderCreditRow = ([role, names]) => `
      <div class="gf-credit-row">
        <span class="gf-credit-role">${escHtml(role)}</span>
        <span>${escHtml(names.join("、"))}</span>
      </div>
    `;
    const creditsHtml = creditPlats.length ? creditPlats.map((cp) => {
      const roles = creditsObj[cp] || {};
      const roleEntries = Object.entries(roles).filter(([, names]) => Array.isArray(names) && names.length);
      if (!roleEntries.length) return "";
      const headRoles = roleEntries.slice(0, 10);
      const tailRoles = roleEntries.slice(10);
      const n = normGfCreditPlat(cp);
      const tagNote = n === curNorm ? " · 本平台" : (origNorm && n === origNorm ? " · 原版" : "");
      return `
        <div class="gf-credit-plat">
          <div><span class="m-tag">${escHtml(cp)}${tagNote} (${roleEntries.length} 项)</span></div>
          <div class="gf-credit-grid">${headRoles.map(renderCreditRow).join("")}</div>
          ${tailRoles.length ? `
            <div class="gf-credit-grid gf-credit-extra hidden">${tailRoles.map(renderCreditRow).join("")}</div>
            <button type="button" class="m-btn m-btn-ghost m-btn-sm gf-credit-toggle" data-total="${roleEntries.length}" data-extra="${tailRoles.length}">▾ 展开全部 ${roleEntries.length} 项职位（余 ${tailRoles.length} 项）</button>
          ` : ""}
        </div>
      `;
    }).join("") : `<div class="m-muted">${Object.keys(creditsObj).length ? "暂无本平台或原版开发团队记录" : "暂无开发团队记录"}</div>`;

    const relRows = platReleases.slice(0, 20).map((rel) => `
      <tr>
        <td>${escHtml(rel.title || "-")}</td>
        <td>${escHtml(rel.region || "-")}</td>
        <td>${escHtml(fmtDate(rel.release_date) || "-")}</td>
        <td>${escHtml(rel.publisher || "-")}</td>
        <td><code>${escHtml(rel.product_id || "-")}</code></td>
        <td>${escHtml(rel.age_rating || "-")}</td>
      </tr>
    `).join("") || `<tr><td colspan="6" class="m-muted">当前平台暂无发行记录</td></tr>`;

    const shownAp = alsoPlaying.slice(0, 10);
    const apCardsHtml = shownAp.map((ap) => renderApCardHtml(ap, g.platform)).join("") || `<span class="m-muted">无推荐记录</span>`;

    const extraLoreAll = [...triviaEntries, ...quoteEntries, ...connEntries];
    const extraLoreHtml = extraLoreAll.length ? `
      <div style="margin-top:6px;">
        <button type="button" class="m-btn m-btn-ghost m-btn-sm gf-extra-info-toggle" data-count="${extraLoreAll.length}">▾ 展开冷知识 / 台词 / 系列关联 (${extraLoreAll.length})</button>
      </div>
      <div class="hidden" style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
        ${extraLoreAll.slice(0, 20).map((it) => `
          <div class="m-raw-syn-box">
            <b>[${escHtml(it.kind)}${it.plat ? ` · ${escHtml(it.plat)}` : ""}]</b>
            ${escHtml(it.content || it.text || it.title || JSON.stringify(it))}
            ${it.contributor ? `<span class="m-muted"> — ${escHtml(it.contributor)}</span>` : ""}
          </div>
        `).join("")}
      </div>
    ` : "";

    const hasLen = Object.keys(lenBreakdown).length > 0;
    const hasOwn = Object.keys(ownBreakdown).length > 0;
    const hasProg = Object.keys(progBreakdown).length > 0;
    const esrbDesc = Array.isArray(sum.esrb_descriptors) && sum.esrb_descriptors.length ? sum.esrb_descriptors.join(", ") : "";

    box.innerHTML = `
      <div class="m-gf-kpi-2col">
        <div class="m-raw-kpi-card">
          <div class="m-raw-kpi-label">社区评分${stats.metascore != null ? ` · MC ${stats.metascore}` : ""}</div>
          <div class="m-raw-kpi-val">${rScore != null ? `${rScore} / 5.0` : "-"}</div>
          <div class="m-bar-track" style="margin-top:6px;"><div class="m-bar-fill" style="width:${rPct}%;"></div></div>
          <div class="m-raw-kpi-sub">${rVotes ? `${rVotes} 人评分` : "暂无票数"}${stats.rating?.summary ? ` · ${escHtml(stats.rating.summary)}` : ""}</div>
        </div>
        <div class="m-raw-kpi-card">
          <div class="m-raw-kpi-label">难度 &amp; 平均时长</div>
          <div class="m-raw-kpi-val">${escHtml(stats.difficulty?.consensus || diffLvl || "-")} · ${lenHours != null ? `${lenHours}h` : "-"}</div>
          ${diffPct ? `<div class="m-bar-track" style="margin-top:6px;"><div class="m-bar-fill" style="width:${diffPct}%;background:#f59e0b;"></div></div>` : ""}
          <div class="m-raw-kpi-sub">${diffVotes ? `难度 ${diffVotes} 票` : ""}${lenVotes ? ` · 时长 ${lenVotes} 票` : ""}${!diffVotes && !lenVotes ? "暂无票数" : ""}</div>
        </div>
      </div>

      <div class="m-raw-card">
        <h4>玩家评分星级分布</h4>
        ${renderGfBreakdownRows(ratingBreakdown)}
      </div>

      <div class="m-raw-card">
        <h4>社区难度分布</h4>
        ${renderGfBreakdownRows(diffBreakdown, "background:#38bdf8;")}
      </div>

      ${hasLen ? `<div class="m-raw-card"><h4>通关耗时分布 (Length)</h4>${renderGfBreakdownRows(lenBreakdown, "background:#34d399;")}</div>` : ""}
      ${hasOwn ? `<div class="m-raw-card"><h4>收藏拥有分布 (Ownership)</h4>${renderGfBreakdownRows(ownBreakdown, "background:#a78bfa;")}</div>` : ""}
      ${hasProg ? `<div class="m-raw-card"><h4>游玩进度分布 (Progress)</h4>${renderGfBreakdownRows(progBreakdown, "background:#34d399;")}</div>` : ""}

      <div class="m-raw-card">
        <h4>开发商与跨平台概况</h4>
        <div class="m-raw-chips" style="margin-bottom:8px;">
          <span class="m-raw-chip"><b>开发</b>: ${escHtml(sum.developer || "-")}</span>
          <span class="m-raw-chip"><b>发行</b>: ${escHtml(sum.publisher || "-")}</span>
          <span class="m-raw-chip"><b>类型</b>: ${escHtml([sum.genre?.main, sum.genre?.sub].filter(Boolean).join(" / ") || "-")}</span>
          <span class="m-raw-chip"><b>系列</b>: ${escHtml(sum.franchise || "-")}</span>
          <span class="m-raw-chip"><b>分级</b>: ${escHtml(sum.esrb_rating || sum.esrb || "-")}</span>
          <span class="m-raw-chip"><b>MC 评分</b>: ${stats.metascore != null ? escHtml(String(stats.metascore)) : "-"}</span>
          <span class="m-raw-chip"><b>GF 评分</b>: ${rScore != null ? `${escHtml(String(rScore))} / 5.0${rVotes ? ` (${rVotes}票)` : ""}` : "-"}</span>
          ${(stats.rating?.rank || sum.rank) ? `<span class="m-raw-chip"><b>排名</b>: #${escHtml(String(stats.rating?.rank || sum.rank))}</span>` : ""}
          ${esrbDesc ? `<span class="m-raw-chip"><b>分级说明</b>: ${escHtml(esrbDesc)}</span>` : ""}
          ${(triviaCnt || quoteCnt || connCnt) ? `<span class="m-raw-chip"><b>扩展</b>: 冷知识 ${triviaCnt} · 台词 ${quoteCnt} · 关联 ${connCnt}</span>` : ""}
        </div>
        <div class="m-muted" style="margin-bottom:6px;"><b>首发与跨平台概况：</b>${escHtml(firstRelSummary)}</div>
        <div class="gf-plat-strip"><span class="gf-plat-label">其他登录平台：</span>${otherPlatChips}</div>
        ${akaChips ? `<div class="m-raw-chips" style="margin-top:6px;">${akaChips}</div>` : ""}
        ${extraLoreHtml}
      </div>

      <div class="m-raw-card">
        <h4>开发团队 Credits（共 ${shownCreditCnt} 项）</h4>
        ${creditsHtml}
      </div>

      <div class="m-raw-card">
        <h4>当前平台发行履历（${escHtml(g.platform || "-")} · 共 ${platReleases.length} 条${allReleases.length > platReleases.length ? ` / 全平台共 ${allReleases.length} 条` : ""}）</h4>
        <div class="m-gf-table-wrap">
          <table class="m-gf-table">
            <thead><tr><th>版本标题</th><th>区域</th><th>发售日</th><th>发行商</th><th>编号</th><th>分级</th></tr></thead>
            <tbody>${relRows}</tbody>
          </table>
        </div>
      </div>

      <div class="m-raw-card">
        <div class="ap-header-row">
          <h4 style="margin:0;">同好在玩 Also Playing（${alsoPlaying.length > shownAp.length ? `${shownAp.length}/${alsoPlaying.length}` : `${alsoPlaying.length} 项`}）</h4>
          ${alsoPlaying.length && w.gamefaqs_key ? `<button id="m-btn-showcase-resolve-ap" class="m-btn m-btn-ghost m-btn-sm" type="button">🇯🇵 校准封面外链</button>` : ""}
        </div>
        ${alsoPlaying.length ? `<div class="ap-grid">${apCardsHtml}</div>` : apCardsHtml}
      </div>
    `;

    wireGfVisualInteractions(box);
    const apBtn = $("m-btn-showcase-resolve-ap");
    if (apBtn) apBtn.onclick = () => resolveGamefaqsAlsoPlayingCovers(true);

    const unresolvedAp = alsoPlaying.some((ap) => !ap?.ss_resolved && !ap?.local_cover_url && !ap?.cover_url);
    const gfKey = w.gamefaqs_key;
    if (gfKey && unresolvedAp && !apAutoResolvedKeys.has(gfKey)) {
      apAutoResolvedKeys.add(gfKey);
      resolveGamefaqsAlsoPlayingCovers(false);
    }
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

  function applyMobileTheme(theme, persist = true) {
    const next = theme === "obsidian" ? "obsidian" : "artbook";
    const isObs = next === "obsidian";
    document.documentElement.classList.toggle("theme-obsidian", isObs);
    document.body.classList.toggle("theme-obsidian", isObs);
    const meta = document.getElementById("m-meta-theme-color");
    if (meta) meta.setAttribute("content", isObs ? "#090b0f" : "#111010");
    document.querySelectorAll("[data-m-theme]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mTheme === next);
    });
    if (persist) {
      try {
        localStorage.setItem("retro_ui_theme", next);
        const raw = localStorage.getItem("retro_ui_prefs_v1");
        const prefs = raw ? JSON.parse(raw) : {};
        prefs.theme = next;
        localStorage.setItem("retro_ui_prefs_v1", JSON.stringify(prefs));
      } catch (_) {}
    }
  }

  (() => {
    let initial = "artbook";
    try {
      const direct = localStorage.getItem("retro_ui_theme");
      if (direct === "obsidian" || direct === "artbook") initial = direct;
      else {
        const raw = localStorage.getItem("retro_ui_prefs_v1");
        if (raw && JSON.parse(raw).theme === "obsidian") initial = "obsidian";
      }
    } catch (_) {}
    applyMobileTheme(initial, false);
  })();

  document.querySelectorAll("[data-m-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyMobileTheme(btn.dataset.mTheme || "artbook", true);
      toast(btn.dataset.mTheme === "obsidian" ? "已切换为 Obsidian 曜石主机风格" : "已切换为 Artbook 典藏画册风格");
    });
  });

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
    const bindRow = $("m-gf-bind-row");
    const hint = $("m-gf-bind-hint");
    const unbindSheetBtn = $("m-btn-gf-unbind-sheet");
    if (bindRow) bindRow.classList.toggle("hidden", !gfBindWorkKey);
    if (hint && gfBindWorkKey) hint.textContent = "点选条目将绑定到当前作品";
    if (unbindSheetBtn) {
      const canUnbind = Boolean(gfBindWorkKey && state.detailWork?.gamefaqs_key);
      unbindSheetBtn.classList.toggle("hidden", !canUnbind);
      unbindSheetBtn.onclick = unbindGfFromDetail;
    }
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
    const pid = gfBindWorkKey && state.detailWork ? state.detailWork.platform_id : "";
    const curKey = gfBindWorkKey && state.detailWork ? state.detailWork.gamefaqs_key : "";
    const list = gfEntries
      .filter((g) => !q || String(g.title || "").toLowerCase().includes(q) || String(g.gamefaqs_id || "").includes(q))
      .sort((a, b) => {
        if (!pid) return 0;
        const am = a.platform === pid ? 0 : 1;
        const bm = b.platform === pid ? 0 : 1;
        return am - bm || String(a.title || "").localeCompare(String(b.title || ""));
      });
    const box = $("m-gf-list");
    if (!list.length) { box.innerHTML = '<div class="m-empty-tip">无匹配档案</div>'; return; }
    box.innerHTML = list.slice(0, 120).map((g) => {
      const samePlat = pid && g.platform === pid;
      const isCur = curKey && g.key === curKey;
      return `
      <div class="m-fs-row">
        <div class="m-fs-main" data-gf-key="${escHtml(g.key)}">
          <div class="m-fs-name">${samePlat ? '<span class="m-tag ok">同平台</span> ' : ""}${isCur ? '<span class="m-tag warn">当前</span> ' : ""}${escHtml(g.title || g.key)}</div>
          <div class="m-muted">${escHtml(g.platform_label || g.platform)} · #${escHtml(g.gamefaqs_id || "")}${g.bound ? " · 已绑定" : ""}${g.is_outdated ? " · 待更新" : ""}</div>
        </div>
        ${gfBindWorkKey ? "" : `<button class="m-btn m-btn-ghost m-btn-sm" type="button" data-gf-del="${escHtml(g.key)}">删除</button>`}
      </div>`;
    }).join("");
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

  async function ensureAuthOrRedirect() {
    try {
      const res = await fetch("/api/v2/auth/status", { credentials: "same-origin" });
      if (!res.ok) return true;
      const st = await res.json();
      const next = encodeURIComponent(`${location.pathname || "/m/"}${location.search || ""}${location.hash || ""}`);
      if (!st.accounts_initialized && st.auth_mode === "unconfigured") {
        location.replace(`/account?next=${next}`);
        return false;
      }
      if (st.accounts_initialized && !getToken()) {
        const meRes = await fetch("/api/v2/auth/me", { credentials: "same-origin" });
        if (meRes.status === 401) {
          location.replace(`/account?next=${next}`);
          return false;
        }
      }
    } catch (_) {}
    return true;
  }

  (async () => {
    const allowed = await ensureAuthOrRedirect();
    if (!allowed) return;
    loadHealth();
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
