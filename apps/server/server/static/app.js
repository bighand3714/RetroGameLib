(() => {
  const state = {
    page: "systems",
    platforms: [],
    allPlatforms: [],
    currentPlatform: null,
    works: [],
    allWorks: [],
    selectedWork: null,
    selectedReleaseId: null,
    detailWork: null,
    activeIndexKey: "",
    sortPreset: "date_alpha",
    sortPrimary: "date",
    sortSecondary: "alpha",
    sortTertiary: "",
    sortDir: "asc",
    filters: { status: "", regions: [], genres: [], developer: "", save: "" },
    collapsedGroups: new Set(),
    activeJob: null,
    videoPlaying: false,
    previewRegion: "",
    videoCountdownRaf: 0,
    lanInfo: null,
    fs: {
      root: "roms",
      path: "",
      items: [],
    },
    gfItems: [],
    galleryGroupBy: "region",
    cacheBust: Number(localStorage.getItem("retro_cache_bust") || 0) || 0,
  };

  function bumpCacheBust() {
    state.cacheBust = Date.now();
    try {
      localStorage.setItem("retro_cache_bust", String(state.cacheBust));
    } catch {}
    return state.cacheBust;
  }

  const $ = (id) => document.getElementById(id);
  let globalSearchTimer = null;
  let globalSearchSeq = 0;
  let globalSearchItems = [];
  let globalSearchActive = -1;
  let activeReleaseDocs = [];
  let activeReleaseDocIndex = 0;
  let docUploadMode = "file";

  function getToken() {
    return (localStorage.getItem("retro_api_token") || "").trim();
  }

  function withTokenParam(url) {
    const t = getToken();
    if (!t || !url) return url;
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}token=${encodeURIComponent(t)}`;
  }

  function familyIcon(family) {
    const icons = {
      handheld: `<svg class="ico" viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="2"/><rect x="8" y="5" width="8" height="6"/><path d="M9 15h2m-1-1v2m4-1h1"/></svg>`,
      arcade: `<svg class="ico" viewBox="0 0 24 24"><rect x="5" y="4" width="14" height="10" rx="2"/><path d="M7 14l-2 6h14l-2-6M12 10v-3"/></svg>`,
      computer: `<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>`,
      mobile: `<svg class="ico" viewBox="0 0 24 24"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>`,
      console: `<svg class="ico" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="10" rx="4"/><path d="M6 12h4m-2-2v4m7-2h.01M18 11h.01"/></svg>`,
    };
    return icons[family] || icons.console;
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    const t = getToken();
    if (t) headers.Authorization = `Bearer ${t}`;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      if (res.status === 401) openLanModal(true);
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function copyText(text, btn) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      if (btn) {
        const old = btn.textContent;
        btn.textContent = "已复制";
        setTimeout(() => { btn.textContent = old; }, 1200);
      }
    } catch {
      alert(`请手动复制：${text}`);
    }
  }

  function fmtBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function fmtTime(ts) {
    if (!ts) return "-";
    return new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false });
  }

  function showPage(name) {
    state.page = name;
    ["systems", "gamelist", "detail"].forEach((p) => {
      $(`page-${p}`).classList.toggle("hidden", p !== name);
    });
    $("btn-back").classList.toggle("hidden", name === "systems");
    if (name === "systems") {
      $("breadcrumb").textContent = "平台选择";
    } else if (name === "gamelist" && state.currentPlatform) {
      $("breadcrumb").textContent = `${state.currentPlatform.name} · 列表`;
    } else if (name === "detail" && state.detailWork) {
      $("breadcrumb").textContent = `${state.currentPlatform?.short || ""} · ${displayTitle(state.detailWork)}`;
    }
    if (name !== "gamelist") stopPreviewVideo();
    syncHash();
  }

  // ---- 导航状态持久化（URL hash） ----
  function buildHash() {
    if (state.page === "detail" && state.detailWork) {
      const pid = state.detailWork.platform_id || state.currentPlatform?.id || "";
      return `#/work/${encodeURIComponent(pid)}/${encodeURIComponent(state.detailWork.work_key)}`;
    }
    if (state.page === "gamelist" && state.currentPlatform) {
      return `#/platform/${encodeURIComponent(state.currentPlatform.id)}`;
    }
    return "#/systems";
  }

  function syncHash() {
    const h = buildHash();
    if (location.hash === h) return;
    try {
      history.replaceState(null, "", h);
    } catch (e) {
      location.hash = h;
    }
  }

  function findPlatformById(pid) {
    const list = [...(state.allPlatforms || []), ...(state.platforms || [])];
    return list.find((p) => p.id === pid) || null;
  }

  async function restoreFromHash() {
    const hash = location.hash || "";
    const workMatch = hash.match(/^#\/work\/([^/]+)\/(.+)$/);
    if (workMatch) {
      const pid = decodeURIComponent(workMatch[1]);
      const workKey = decodeURIComponent(workMatch[2]);
      const pl = findPlatformById(pid);
      if (pl) state.currentPlatform = pl;
      try {
        await openDetail(workKey);
        if (pl && !state.allWorks.length) {
          state.currentPlatform = pl;
          try {
            await fetchPlatformWorks();
          } catch (_) {}
        }
        return;
      } catch (e) {
        if (pl) { await openPlatform(pl); return; }
      }
    }
    const platMatch = hash.match(/^#\/platform\/([^/]+)$/);
    if (platMatch) {
      const pl = findPlatformById(decodeURIComponent(platMatch[1]));
      if (pl) { await openPlatform(pl); return; }
    }
    showPage("systems");
  }

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function displayTitle(w) {
    return w.title_zh || w.title_en || w.title_jp || w.work_key;
  }

  function openGlobalSearch() {
    const modal = $("global-search-modal");
    if (!modal) return;
    modal.classList.remove("hidden");
    globalSearchSeq += 1;
    globalSearchItems = [];
    globalSearchActive = -1;
    if (globalSearchTimer) {
      clearTimeout(globalSearchTimer);
      globalSearchTimer = null;
    }
    const input = $("global-search-input");
    input.value = "";
    $("global-search-status").textContent = "输入关键词开始搜索";
    $("global-search-results").innerHTML = "";
    setTimeout(() => input.focus(), 0);
  }

  function closeGlobalSearch() {
    $("global-search-modal")?.classList.add("hidden");
    globalSearchSeq += 1;
    if (globalSearchTimer) {
      clearTimeout(globalSearchTimer);
      globalSearchTimer = null;
    }
  }

  function updateGlobalSearchActive() {
    const rows = Array.from(document.querySelectorAll("#global-search-results .gs-result"));
    rows.forEach((el, idx) => el.classList.toggle("active", idx === globalSearchActive));
    const active = rows[globalSearchActive];
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  function renderGlobalSearchResults(data) {
    const works = data.works || [];
    globalSearchItems = works;
    globalSearchActive = works.length ? 0 : -1;
    const total = Number(data.total ?? works.length);
    if (!works.length) {
      $("global-search-status").textContent = `没有找到匹配的游戏（共 ${total} 个结果）`;
      $("global-search-results").innerHTML = `<div class="gs-empty">试试更短的关键词，或输入英文名 / 日文名。</div>`;
      return;
    }
    $("global-search-status").textContent = total > works.length
      ? `找到 ${total} 个结果，显示前 ${works.length} 个`
      : `找到 ${total} 个结果`;
    $("global-search-results").innerHTML = works.map((w, idx) => {
      const title = displayTitle(w);
      const thumb = w.media_summary?.miximage ? withTokenParam(w.media_summary.miximage) : "";
      const thumbStyle = thumb ? ` style="background-image:url('${escHtml(thumb)}')"` : "";
      const thumbFallback = thumb ? "" : escHtml(w.platform_short || w.platform_id || "?");
      const subParts = [];
      if (w.title_en && w.title_en !== title) subParts.push(w.title_en);
      if (w.title_jp && w.title_jp !== title && w.title_jp !== w.title_en) subParts.push(w.title_jp);
      const meta = [w.platform_name || w.platform_id, w.developer, w.year ? String(w.year) : ""].filter(Boolean).join(" · ");
      const subLine = subParts.join(" / ") || meta;
      const dateText = w.release_date || (w.year ? String(w.year) : "");
      return `
        <div class="gs-result" data-index="${idx}" data-key="${escHtml(w.work_key)}">
          <div class="gs-thumb"${thumbStyle}>${thumbFallback}</div>
          <div class="gs-main">
            <div class="gs-title">${escHtml(title)}</div>
            <div class="gs-sub">${escHtml(subLine)}</div>
            ${subParts.length ? `<div class="gs-sub">${escHtml(meta)}</div>` : ""}
          </div>
          <div class="gs-side">
            <span class="gs-platform">${escHtml(w.platform_short || w.platform_id || "?")}</span>
            <div>${escHtml(dateText || "—")}</div>
          </div>
        </div>
      `;
    }).join("");
    updateGlobalSearchActive();
  }

  async function runGlobalSearch(query) {
    const q = String(query || "").trim();
    if (!q) {
      globalSearchItems = [];
      globalSearchActive = -1;
      $("global-search-status").textContent = "输入关键词开始搜索";
      $("global-search-results").innerHTML = "";
      return;
    }
    const seq = ++globalSearchSeq;
    $("global-search-status").textContent = "搜索中...";
    try {
      const data = await api(`/api/v2/search?q=${encodeURIComponent(q)}&limit=80`);
      if (seq !== globalSearchSeq) return;
      renderGlobalSearchResults(data);
    } catch (err) {
      if (seq !== globalSearchSeq) return;
      globalSearchItems = [];
      globalSearchActive = -1;
      $("global-search-status").textContent = `搜索失败：${err.message}`;
      $("global-search-results").innerHTML = "";
    }
  }

  async function chooseGlobalSearchResult(index = globalSearchActive) {
    const item = globalSearchItems[index];
    if (!item) return;
    closeGlobalSearch();
    const platform = findPlatformById(item.platform_id);
    try {
      if (platform && state.currentPlatform?.id !== platform.id) {
        await openPlatform(platform);
      }
      await openDetail(item.work_key);
    } catch (err) {
      alert(`打开游戏失败: ${err.message}`);
    }
  }

  async function loadHealth() {
    try {
      const h = await api("/api/v2/health");
      state.lanInfo = h.lan || null;
      const lanTag = h.lan?.primary_lan_url ? ` · LAN: ${h.lan.primary_lan_url.replace("http://", "")}` : "";
      $("health-pill").textContent = `作品 ${h.stats.works} · 版本 ${h.stats.releases}${lanTag}`;
    } catch {
      $("health-pill").textContent = "服务离线或需 Token";
    }
  }

  function sortPlatformList(items, mode) {
    const arr = [...items];
    if (mode === "default") return arr;
    return arr.sort((a, b) => {
      if (mode === "year_asc") {
        const dy = (a.year || 9999) - (b.year || 9999);
        if (dy !== 0) return dy;
      } else if (mode === "year_desc") {
        const dy = (b.year || 0) - (a.year || 0);
        if (dy !== 0) return dy;
      } else if (mode === "manufacturer") {
        const ma = (a.manufacturer || "ZZZ").toLowerCase();
        const mb = (b.manufacturer || "ZZZ").toLowerCase();
        const cm = ma.localeCompare(mb);
        if (cm !== 0) return cm;
        const dy = (a.year || 9999) - (b.year || 9999);
        if (dy !== 0) return dy;
      } else if (mode === "alpha") {
        const ca = (a.name || a.id || "").toLowerCase().localeCompare((b.name || b.id || "").toLowerCase());
        if (ca !== 0) return ca;
      }
      return (a.name || a.id || "").toLowerCase().localeCompare((b.name || b.id || "").toLowerCase());
    });
  }

  const UI_PREFS_KEY = "retro_ui_prefs_v1";
  const DEFAULT_UI_PREFS = {
    platSort: "default",
    platShowEmpty: false,
    platShowYear: true,
    platShowMfg: true,
    platShowSize: true,
    listSortPreset: "date_alpha",
    listAutoplay: false,
    listAutoplayDelay: 3,
    listAutoplayMuted: true,
    listShowRegionSwitch: true,
    listShowVerTag: true,
    listShowDiscTag: true,
    detailGalleryMode: "region",
    detailShowGf: true,
    theme: "artbook",
  };

  function loadUiPrefs() {
    let raw = {};
    try {
      const s = localStorage.getItem(UI_PREFS_KEY);
      if (s) raw = JSON.parse(s) || {};
    } catch {}
    const legacyPlatSort = localStorage.getItem("retro_platform_sort");
    const legacyListSort = localStorage.getItem("retro_sort_preset_v2");
    return {
      ...DEFAULT_UI_PREFS,
      ...(legacyPlatSort ? { platSort: legacyPlatSort } : {}),
      ...(legacyListSort ? { listSortPreset: legacyListSort } : {}),
      ...(raw && typeof raw === "object" ? raw : {}),
    };
  }

  let uiPrefs = loadUiPrefs();

  function saveUiPrefs(patch = {}) {
    uiPrefs = { ...uiPrefs, ...patch };
    try {
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefs));
      if (uiPrefs.platSort) localStorage.setItem("retro_platform_sort", uiPrefs.platSort);
      if (uiPrefs.listSortPreset) localStorage.setItem("retro_sort_preset_v2", uiPrefs.listSortPreset);
      if (uiPrefs.theme) localStorage.setItem("retro_ui_theme", uiPrefs.theme === "obsidian" ? "obsidian" : "artbook");
    } catch {}
  }

  const THEME_STORAGE_KEY = "retro_ui_theme";
  function normalizeTheme(theme) {
    return theme === "obsidian" ? "obsidian" : "artbook";
  }
  function getInitialTheme() {
    try {
      const direct = localStorage.getItem(THEME_STORAGE_KEY);
      if (direct === "artbook" || direct === "obsidian") return direct;
    } catch {}
    return normalizeTheme(uiPrefs.theme);
  }
  function applyServerTheme(theme, persist = true) {
    const next = normalizeTheme(theme);
    const isObs = next === "obsidian";
    document.documentElement.classList.toggle("theme-obsidian", isObs);
    document.body?.classList.toggle("theme-obsidian", isObs);
    if (persist) {
      try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch {}
      saveUiPrefs({ theme: next });
    }
    const quickBtn = $("btn-toggle-theme");
    if (quickBtn) {
      quickBtn.classList.toggle("is-active", isObs);
      quickBtn.title = isObs
        ? "当前主题：Obsidian Console（点击切换为 Artbook）"
        : "当前主题：Artbook 典藏画册（点击切换为 Obsidian）";
    }
    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.themeChoice === next);
    });
    return next;
  }

  function syncPrefsModalInputs() {
    if ($("pref-plat-sort")) $("pref-plat-sort").value = uiPrefs.platSort || "default";
    if ($("pref-plat-show-empty")) $("pref-plat-show-empty").checked = Boolean(uiPrefs.platShowEmpty);
    if ($("pref-plat-show-year")) $("pref-plat-show-year").checked = Boolean(uiPrefs.platShowYear);
    if ($("pref-plat-show-mfg")) $("pref-plat-show-mfg").checked = Boolean(uiPrefs.platShowMfg);
    if ($("pref-plat-show-size")) $("pref-plat-show-size").checked = Boolean(uiPrefs.platShowSize);

    if ($("pref-list-autoplay")) $("pref-list-autoplay").checked = Boolean(uiPrefs.listAutoplay);
    if ($("pref-list-autoplay-delay")) $("pref-list-autoplay-delay").value = String(Math.max(1, Math.min(30, Number(uiPrefs.listAutoplayDelay || 3))));
    if ($("pref-list-autoplay-muted")) $("pref-list-autoplay-muted").checked = Boolean(uiPrefs.listAutoplayMuted);
    if ($("pref-list-sort")) $("pref-list-sort").value = uiPrefs.listSortPreset || "date_alpha";
    if ($("pref-list-show-region-switch")) $("pref-list-show-region-switch").checked = Boolean(uiPrefs.listShowRegionSwitch);
    if ($("pref-list-show-ver-tag")) $("pref-list-show-ver-tag").checked = Boolean(uiPrefs.listShowVerTag);
    if ($("pref-list-show-disc-tag")) $("pref-list-show-disc-tag").checked = Boolean(uiPrefs.listShowDiscTag);

    if ($("pref-detail-gallery-mode")) $("pref-detail-gallery-mode").value = uiPrefs.detailGalleryMode || "region";
    if ($("pref-detail-show-gf")) $("pref-detail-show-gf").checked = Boolean(uiPrefs.detailShowGf);
  }

  function switchPrefsTab(tab) {
    const t = ["systems", "gamelist", "detail"].includes(tab) ? tab : "systems";
    document.querySelectorAll("[data-prefs-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.prefsTab === t);
    });
    $("prefs-panel-systems")?.classList.toggle("hidden", t !== "systems");
    $("prefs-panel-gamelist")?.classList.toggle("hidden", t !== "gamelist");
    $("prefs-panel-detail")?.classList.toggle("hidden", t !== "detail");
    const titles = {
      systems: "平台页设置",
      gamelist: "列表页设置",
      detail: "展示页设置",
    };
    if ($("prefs-modal-title")) $("prefs-modal-title").textContent = titles[t] || "页面与播放设置";
  }

  function openPrefsModal(tab = "systems") {
    syncPrefsModalInputs();
    switchPrefsTab(tab);
    $("prefs-modal")?.classList.remove("hidden");
  }

  function renderPlatforms() {
    const grid = $("systems-grid");
    grid.innerHTML = "";
    if (!state.platforms.length) {
      grid.innerHTML = `<div class="muted">当前尚未扫描到平台数据，请点击右上角「扫描 ROM 库」或「文件管理」。</div>`;
      return;
    }
    const mode = $("sort-platforms").value || uiPrefs.platSort || "default";
    const sorted = sortPlatformList(state.platforms, mode);
    sorted.forEach((p) => {
      const card = document.createElement("div");
      card.className = "system-card";
      card.style.setProperty("--card-accent", p.accent || "#d97757");
      const yearHtml = uiPrefs.platShowYear ? `<span class="muted">${p.year || ""}</span>` : "";
      const mfgHtml = uiPrefs.platShowMfg ? `<div class="muted">${p.manufacturer || ""}</div>` : "";
      const sizeHtml = uiPrefs.platShowSize ? `<span>${fmtBytes(p.total_bytes)}</span>` : "";
      card.innerHTML = `
        <div class="system-card-head">
          <span class="system-short">${familyIcon(p.family)} ${p.short}</span>
          ${yearHtml}
        </div>
        <div class="system-name">${p.name}</div>
        ${mfgHtml}
        <div class="system-stats">
          <span>${p.work_count} 款作品 / ${p.release_count} 文件</span>
          ${sizeHtml}
        </div>
      `;
      card.onclick = () => openPlatform(p);
      grid.appendChild(card);
    });
  }

  async function loadPlatforms() {
    const includeEmpty = $("chk-show-empty").checked ? "1" : "0";
    const [activeRes, allRes] = await Promise.all([
      api(`/api/v2/platforms?include_empty=${includeEmpty}`),
      api("/api/v2/platforms?include_empty=1"),
    ]);
    state.platforms = activeRes.platforms || [];
    state.allPlatforms = allRes.platforms || [];
    renderPlatforms();
  }

  async function openPlatform(platform) {
    state.currentPlatform = platform;
    state.activeIndexKey = "";
    state.allWorks = [];
    state.works = [];
    state.selectedWork = null;
    state.filters = { status: "", regions: [], genres: [], developer: "", save: "" };
    if ($("search-input")) $("search-input").value = "";
    hideSearchFilterMenu();
    renderSortBar();
    showPage("gamelist");
    await fetchPlatformWorks();
  }

  const SORT_PRESETS = {
    date_alpha: { primary: "date", secondary: "alpha", tertiary: "", label: "发售日 - 名称" },
    alpha_date: { primary: "alpha", secondary: "date", tertiary: "", label: "名称 - 发售日" },
    publisher_date: { primary: "publisher", secondary: "date", tertiary: "", label: "发行商 - 发售日" },
    publisher_developer_date: { primary: "publisher", secondary: "developer", tertiary: "date", label: "发行商 - 开发商 - 发售日" },
  };
  const SORT_OPTIONS = [
    { key: "date_alpha", title: "按发售日排序", desc: "发售日 - 名称（正序）" },
    { key: "alpha_date", title: "按名称排序", desc: "名称 - 发售日" },
    { key: "publisher_date", title: "按发行商排序", desc: "发行商 - 发售日（显示分组）" },
    { key: "publisher_developer_date", title: "按发行商 + 开发商 + 发售日", desc: "发行商 - 开发商 - 发售日（显示分组）" },
  ];

  function sortRuleValue(rule, dir = "asc") {
    const desc = dir === "desc";
    if (rule === "date") return desc ? "date_desc" : "date_asc";
    if (rule === "alpha") return desc ? "alpha_desc" : "alpha";
    if (rule === "publisher") return desc ? "publisher_desc" : "publisher";
    if (rule === "developer") return desc ? "developer_desc" : "developer";
    return rule;
  }

  function getWorksSortConfig() {
    return {
      primary: sortRuleValue(state.sortPrimary, state.sortDir),
      secondary: state.sortSecondary ? sortRuleValue(state.sortSecondary, "asc") : "",
      tertiary: state.sortTertiary ? sortRuleValue(state.sortTertiary, "asc") : "",
    };
  }

  function saveSortPrefs() {
    try {
      localStorage.setItem("retro_sort_preset_v2", state.sortPreset);
      localStorage.setItem("retro_sort_dir_v2", state.sortDir);
    } catch {}
  }

  function applySortPreset(key) {
    const preset = SORT_PRESETS[key];
    if (!preset) return;
    state.sortPreset = key;
    state.sortPrimary = preset.primary;
    state.sortSecondary = preset.secondary;
    state.sortTertiary = preset.tertiary || "";
    state.sortDir = "asc";
    saveSortPrefs();
    renderSortBar();
    applyWorksSortAndRender(false);
    const list = $("works-list");
    if (list) list.scrollTop = 0;
  }

  function renderSortBar() {
    const el = $("sort-inline");
    if (!el) return;
    const preset = SORT_PRESETS[state.sortPreset] || SORT_PRESETS.date_alpha;
    const options = SORT_OPTIONS.map((opt) => `
      <button class="sort-option ${opt.key === state.sortPreset ? "active" : ""}" type="button" data-preset="${opt.key}">
        <b>${opt.title}</b>
        <small>${opt.desc}</small>
      </button>
    `).join("");
    el.innerHTML = `
      <button id="sort-trigger" class="sort-trigger" type="button" title="点击选择排序方式">
        排序：${preset.label}<span class="sort-caret">▾</span>
      </button>
      <div class="sort-dropdown">${options}</div>
    `;
    const trigger = el.querySelector("#sort-trigger");
    trigger.onclick = (e) => {
      e.stopPropagation();
      el.classList.toggle("open");
    };
    el.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.onclick = () => {
        el.classList.remove("open");
        applySortPreset(btn.dataset.preset);
      };
    });
  }

  function initSortState() {
    let key = uiPrefs.listSortPreset || "date_alpha";
    let dir = "asc";
    try {
      const saved = localStorage.getItem("retro_sort_preset_v2");
      if (saved && SORT_PRESETS[saved]) key = saved;
      dir = localStorage.getItem("retro_sort_dir_v2") === "desc" ? "desc" : "asc";
    } catch {}
    if (!SORT_PRESETS[key]) key = "date_alpha";
    const preset = SORT_PRESETS[key];
    state.sortPreset = key;
    state.sortPrimary = preset.primary;
    state.sortSecondary = preset.secondary;
    state.sortTertiary = preset.tertiary || "";
    state.sortDir = dir;
    state.galleryGroupBy = ["region", "type", "flat"].includes(uiPrefs.detailGalleryMode) ? uiPrefs.detailGalleryMode : "region";
    renderSortBar();
  }

  function workGroupInfo(w, rule = state.sortPrimary) {
    if (rule === "date") {
      const d = extractWorkSortDate(w);
      const raw = d.hasDate ? d.yearGroup : "未标注首发日期";
      const two = /^\d{4}$/.test(raw) ? raw.slice(-2) : "??";
      return { key: `date:${raw}`, label: raw, indexLabel: two, indexTitle: raw };
    }
    if (rule === "publisher") {
      const pub = String(w?.publisher || "").trim() || "未标注发行商";
      const latin = pub.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();
      const letters = latin || pub.replace(/\s+/g, "").slice(0, 2) || "#";
      return { key: `pub:${pub}`, label: pub, indexLabel: letters, indexTitle: pub };
    }
    if (rule === "developer") {
      const dev = String(w?.developer || "").trim() || "未标注开发商";
      const latin = dev.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();
      const letters = latin || dev.replace(/\s+/g, "").slice(0, 2) || "#";
      return { key: `dev:${dev}`, label: dev, indexLabel: letters, indexTitle: dev };
    }
    const letter = String(w?.pinyin_initial || "#").trim().toUpperCase();
    const l = /^[A-Z]$/.test(letter) ? letter : "#";
    return { key: `alpha:${l}`, label: l, indexLabel: l, indexTitle: l };
  }

  function collectWorkGroups() {
    const map = new Map();
    state.works.forEach((w) => {
      const g = workGroupInfo(w);
      if (!map.has(g.key)) map.set(g.key, { ...g, count: 0 });
      map.get(g.key).count += 1;
    });
    return Array.from(map.values());
  }

  function updateIndexActive() {
    const selected = state.selectedWork ? workGroupInfo(state.selectedWork) : null;
    document.querySelectorAll(".alpha-btn[data-group-key]").forEach((btn) => {
      const active = state.sortPrimary === "publisher"
        ? Boolean(selected && btn.dataset.indexLabel === selected.indexLabel)
        : btn.dataset.groupKey === state.activeIndexKey;
      btn.classList.toggle("active", active);
    });
  }

  function jumpToGroup(key) {
    if (!key) return;
    const primary = state.sortPrimary;
    if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key);
    state.activeIndexKey = key;
    renderWorksList();
    const list = $("works-list");
    const header = Array.from(list.querySelectorAll(".works-group-head")).find((el) => el.dataset.groupKey === key);
    const target = header || Array.from(list.querySelectorAll(".work-row")).find((el) => el.dataset.groupKey === key);
    if (target && list) {
      const lr = list.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      list.scrollTop += tr.top - lr.top - 4;
    }
    const first = state.works.find((w) => workGroupInfo(w, primary).key === key);
    if (first) selectWork(first, false);
    updateIndexActive();
  }

  function buildAlphaBar(groups = collectWorkGroups()) {
    const bar = $("alpha-bar");
    if (!bar) return;
    bar.innerHTML = "";
    const primary = state.sortPrimary;
    const dirBtn = document.createElement("button");
    dirBtn.type = "button";
    dirBtn.className = "alpha-btn alpha-dir-btn";
    dirBtn.textContent = state.sortDir === "asc" ? "↑" : "↓";
    dirBtn.title = state.sortDir === "asc" ? "第一排序：正序（点击改为倒序）" : "第一排序：倒序（点击改为正序）";
    dirBtn.onclick = () => {
      state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      saveSortPrefs();
      renderSortBar();
      applyWorksSortAndRender(false);
      const list = $("works-list");
      if (list) list.scrollTop = 0;
    };
    bar.appendChild(dirBtn);
    let entries;
    if (primary === "alpha") {
      entries = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"].map((letter) => {
        const found = groups.find((g) => g.indexLabel === letter);
        return found || { key: `alpha:${letter}`, label: letter, indexLabel: letter, indexTitle: letter, count: 0, disabled: true };
      });
    } else if (primary === "publisher") {
      const seen = new Set();
      entries = groups.filter((g) => {
        if (seen.has(g.indexLabel)) return false;
        seen.add(g.indexLabel);
        return true;
      });
    } else {
      entries = groups;
    }
    entries.forEach((g) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `alpha-btn ${state.activeIndexKey === g.key ? "active" : ""}`;
      btn.dataset.groupKey = g.key;
      btn.dataset.indexLabel = g.indexLabel;
      btn.textContent = g.indexLabel;
      btn.title = `${g.indexTitle || g.label}${g.count ? `（${g.count}）` : ""}`;
      btn.disabled = Boolean(g.disabled);
      if (!g.disabled) btn.onclick = () => jumpToGroup(g.key);
      bar.appendChild(btn);
    });
    updateIndexActive();
  }

  function extractWorkSortDate(w) {
    const fmt = formatDisplayDate(w?.release_date);
    const m = String(fmt || "").match(/^(\d{4})(?:-(\d{2})-(\d{2}))?/);
    if (m) {
      const yr = m[1];
      const hasFull = Boolean(m[2] && m[3]);
      return {
        hasDate: true,
        ascKey: hasFull ? `${yr}-${m[2]}-${m[3]}` : `${yr}-99-99`,
        descKey: hasFull ? `${yr}-${m[2]}-${m[3]}` : `${yr}-00-00`,
        yearGroup: yr,
        shortDate: hasFull ? `${yr}-${m[2]}-${m[3]}` : yr,
      };
    }
    const yNum = Number(w?.year);
    if (Number.isFinite(yNum) && yNum > 0) {
      const yr = String(Math.trunc(yNum)).padStart(4, "0");
      return {
        hasDate: true,
        ascKey: `${yr}-99-99`,
        descKey: `${yr}-00-00`,
        yearGroup: yr,
        shortDate: yr,
      };
    }
    return {
      hasDate: false,
      ascKey: "9999-99-99",
      descKey: "0000-00-00",
      yearGroup: "未标注首发日期",
      shortDate: "",
    };
  }

  function compareTextRule(a, b, getter, desc) {
    const va = String(getter(a) || "").trim();
    const vb = String(getter(b) || "").trim();
    const emptyCmp = (va ? 0 : 1) - (vb ? 0 : 1);
    if (emptyCmp !== 0) return emptyCmp;
    if (!va && !vb) return 0;
    const cmp = va.localeCompare(vb, "zh-CN", { sensitivity: "base" });
    return desc ? -cmp : cmp;
  }

  function compareWorksByRule(a, b, rule) {
    if (rule === "date_asc" || rule === "date_desc") {
      const da = extractWorkSortDate(a);
      const db = extractWorkSortDate(b);
      const hasCmp = (da.hasDate ? 0 : 1) - (db.hasDate ? 0 : 1);
      if (hasCmp !== 0) return hasCmp;
      if (!da.hasDate && !db.hasDate) return 0;
      return rule === "date_asc"
        ? da.ascKey.localeCompare(db.ascKey)
        : db.descKey.localeCompare(da.descKey);
    }
    if (rule === "publisher" || rule === "publisher_desc") {
      return compareTextRule(a, b, (w) => w?.publisher, rule.endsWith("_desc"));
    }
    if (rule === "developer" || rule === "developer_desc") {
      return compareTextRule(a, b, (w) => w?.developer, rule.endsWith("_desc"));
    }
    // alpha: 按拼音/英文首字母 (A-Z 在前，# 在后) + 排序标题
    const desc = rule === "alpha_desc";
    const pa = String(a?.pinyin_initial || "#").trim().toUpperCase();
    const pb = String(b?.pinyin_initial || "#").trim().toUpperCase();
    const ia = /^[A-Z]$/.test(pa) ? pa : "~";
    const ib = /^[A-Z]$/.test(pb) ? pb : "~";
    if (ia !== ib) {
      const cmp = ia.localeCompare(ib);
      return desc ? -cmp : cmp;
    }
    const ta = String(a?.sort_title || displayTitle(a) || "").trim();
    const tb = String(b?.sort_title || displayTitle(b) || "").trim();
    const cmp = ta.localeCompare(tb, "zh-CN", { sensitivity: "base" });
    return desc ? -cmp : cmp;
  }

  function sortWorksList(items, primary, secondary, tertiary = "") {
    const rules = [primary, secondary, tertiary].filter(Boolean);
    return [...(items || [])].sort((a, b) => {
      for (const rule of rules) {
        const cmp = compareWorksByRule(a, b, rule);
        if (cmp !== 0) return cmp;
      }
      if (!rules.some((r) => r.startsWith("alpha"))) {
        const ca = compareWorksByRule(a, b, "alpha");
        if (ca !== 0) return ca;
      }
      return String(a?.work_key || "").localeCompare(String(b?.work_key || ""));
    });
  }

  function ensureRowVisible(row) {
    const list = $("works-list");
    if (!list || !row) return;
    const lr = list.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const rowH = rr.height || 38;
    const buffer = Math.min(rowH * 4, Math.max(0, lr.height - rowH));
    if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top;
    else if (rr.bottom > lr.bottom - buffer) list.scrollTop += rr.bottom - (lr.bottom - buffer);
  }

  function clearWorksPreview() {
    state.selectedWork = null;
    state.previewRegion = "";
    stopPreviewVideo();
    $("meta-title").textContent = "没有匹配的游戏";
    $("meta-grid").innerHTML = "";
    $("meta-synopsis").textContent = "";
    $("btn-open-detail").classList.add("hidden");
    $("btn-quick-download").classList.add("hidden");
    $("stage-mode-capsule")?.classList.add("hidden");
    $("stage-region-switcher")?.classList.add("hidden");
  }

  function filterIsActive() {
    const f = state.filters;
    return Boolean(f.status || f.regions.length || f.genres.length || f.developer || f.save);
  }

  function matchesWorksFilter(w, query) {
    const q = String(query || "").trim().toLowerCase();
    if (q) {
      const hay = [
        w.title_zh, w.title_en, w.title_jp, w.sort_title,
        w.developer, w.publisher, w.work_key,
      ].map((v) => String(v || "").toLowerCase()).join(" ");
      if (!hay.includes(q)) return false;
    }
    const f = state.filters;
    const status = w.bind_status || "unbound";
    if (f.status && status !== f.status) return false;
    if (f.regions.length) {
      const regs = [...(Array.isArray(w.regions) ? w.regions : []), w.default_region].filter(Boolean).map((r) => String(r).toLowerCase());
      if (!f.regions.some((r) => regs.includes(String(r).toLowerCase()))) return false;
    }
    if (f.genres.length) {
      const genres = (Array.isArray(w.genres) ? w.genres : []).map((g) => String(g));
      if (!f.genres.some((g) => genres.includes(g))) return false;
    }
    if (f.developer && String(w.developer || "").trim() !== f.developer) return false;
    if (f.save === "yes" && !w.has_save) return false;
    if (f.save === "no" && w.has_save) return false;
    return true;
  }

  function refreshWorksView(keepSelection = true) {
    const query = $("search-input")?.value || "";
    const { primary, secondary, tertiary } = getWorksSortConfig();
    state.works = sortWorksList((state.allWorks || []).filter((w) => matchesWorksFilter(w, query)), primary, secondary, tertiary);
    renderWorksList();
    if (!state.works.length) {
      clearWorksPreview();
      return;
    }
    const prevKey = keepSelection ? state.selectedWork?.work_key : null;
    const matched = prevKey ? state.works.find((x) => x.work_key === prevKey) : null;
    selectWork(matched || state.works[0], false);
  }

  function applyWorksSortAndRender(keepSelection = true) {
    refreshWorksView(keepSelection);
  }

  function hideSearchFilterMenu() {
    $("search-filter-menu")?.classList.add("hidden");
  }

  function showSearchFilterMenu() {
    renderSearchFilterMenu();
    $("search-filter-menu")?.classList.remove("hidden");
  }

  function renderSearchFilterMenu() {
    const menu = $("search-filter-menu");
    if (!menu) return;
    const works = state.allWorks || [];
    if (!works.length) {
      menu.innerHTML = `<div class="sff-empty">当前平台暂无可筛选的元数据</div>`;
      return;
    }
    const uniq = (arr) => Array.from(new Set(arr.map((v) => String(v || "").trim()).filter(Boolean)));
    const statusCounts = { bound: 0, pending_confirm: 0, unbound: 0 };
    works.forEach((w) => {
      const st = w.bind_status || "unbound";
      statusCounts[st] = (statusCounts[st] || 0) + 1;
    });
    const regions = uniq(works.flatMap((w) => [...(Array.isArray(w.regions) ? w.regions : []), w.default_region])).sort();
    const genres = uniq(works.flatMap((w) => (Array.isArray(w.genres) ? w.genres : []))).sort().slice(0, 24);
    const developers = uniq(works.map((w) => w.developer)).sort((a, b) => a.localeCompare(b, "zh-CN")).slice(0, 16);
    const f = state.filters;
    const chip = (kind, value, label, active) => `
      <button class="sff-chip ${active ? "active" : ""}" type="button" data-kind="${kind}" data-value="${escHtml(value)}">${escHtml(label)}</button>
    `;
    const statusSection = `
      <div class="sff-section">
        <div class="sff-title">绑定状态</div>
        <div class="sff-chips">
          ${chip("status", "", "全部", !f.status)}
          ${chip("status", "bound", `已绑定 ${statusCounts.bound || 0}`, f.status === "bound")}
          ${chip("status", "pending_confirm", `待确认 ${statusCounts.pending_confirm || 0}`, f.status === "pending_confirm")}
          ${chip("status", "unbound", `未绑定 ${statusCounts.unbound || 0}`, f.status === "unbound")}
        </div>
      </div>`;
    const regionSection = regions.length ? `
      <div class="sff-section">
        <div class="sff-title">区域</div>
        <div class="sff-chips">${regions.map((r) => chip("region", r, regionDisplayLabel(r), f.regions.includes(r))).join("")}</div>
      </div>` : "";
    const genreSection = genres.length ? `
      <div class="sff-section">
        <div class="sff-title">类型</div>
        <div class="sff-chips">${genres.map((g) => chip("genre", g, g, f.genres.includes(g))).join("")}</div>
      </div>` : "";
    const devSection = developers.length ? `
      <div class="sff-section">
        <div class="sff-title">开发商</div>
        <div class="sff-chips">${developers.map((d) => chip("developer", d, d, f.developer === d)).join("")}</div>
      </div>` : "";
    const saveSection = `
      <div class="sff-section">
        <div class="sff-title">存档</div>
        <div class="sff-chips">
          ${chip("save", "", "全部", !f.save)}
          ${chip("save", "yes", "有存档", f.save === "yes")}
          ${chip("save", "no", "无存档", f.save === "no")}
        </div>
      </div>`;
    const clearSection = filterIsActive() ? `
      <div class="sff-section">
        <button class="sff-chip" type="button" data-clear="1">清除全部筛选</button>
      </div>` : "";
    menu.innerHTML = statusSection + regionSection + genreSection + devSection + saveSection + clearSection;
    menu.querySelectorAll("[data-kind]").forEach((btn) => {
      btn.onclick = () => {
        const kind = btn.dataset.kind;
        const value = btn.dataset.value;
        if (kind === "status") f.status = value;
        else if (kind === "developer") f.developer = value;
        else if (kind === "save") f.save = value;
        else if (kind === "region") {
          f.regions = f.regions.includes(value) ? f.regions.filter((x) => x !== value) : [...f.regions, value];
        } else if (kind === "genre") {
          f.genres = f.genres.includes(value) ? f.genres.filter((x) => x !== value) : [...f.genres, value];
        }
        refreshWorksView(true);
        renderSearchFilterMenu();
      };
    });
    menu.querySelector("[data-clear]")?.addEventListener("click", () => {
      state.filters = { status: "", regions: [], genres: [], developer: "", save: "" };
      refreshWorksView(true);
      renderSearchFilterMenu();
    });
  }

  async function fetchPlatformWorks() {
    if (!state.currentPlatform) return;
    const data = await api(`/api/v2/platforms/${state.currentPlatform.id}/works`);
    state.allWorks = data.works || [];
    state.selectedWork = null;
    refreshWorksView(false);
    if (!state.allWorks.length) clearWorksPreview();
  }

  async function showGamelistFromDetail() {
    const targetPid = state.detailWork?.platform_id || state.currentPlatform?.id || "";
    const platform = targetPid ? findPlatformById(targetPid) : null;
    if (platform) state.currentPlatform = platform;
    if (state.currentPlatform && (state.currentPlatform.id !== targetPid || !state.allWorks.length)) {
      try {
        await fetchPlatformWorks();
      } catch (err) {
        console.warn("返回列表时加载作品失败", err);
      }
    } else if (state.allWorks.length) {
      refreshWorksView(true);
    }
    showPage("gamelist");
  }

  function formatSsRating10(raw) {
    const s = String(raw ?? "").trim();
    if (!s) return "-";
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return "-";
    const score10 = n > 10 ? n / 2 : n;
    return `${score10.toFixed(1)} / 10`;
  }

  function extractReleaseDiscInfo(rel) {
    const fname = String(rel?.file_name || "");
    const tags = Array.isArray(rel?.edition_tags) ? rel.edition_tags : [];
    const discFromName = fname.match(/[\[(]\s*(?:Disc|Disk|CD|Side)\s*([0-9]+|[A-Z])\s*[\])]/i)
      || fname.match(/第\s*([0-9]+)\s*[碟盘面]/i);
    let discLabel = "";
    if (discFromName) {
      discLabel = discFromName[0].replace(/^[\[(]|[\])]$/g, "").trim();
    } else {
      const tagHit = tags.find((t) => /^(?:Disc|Disk|CD|Side)\s*[0-9A-Z]+$/i.test(String(t || "").trim()));
      if (tagHit) discLabel = String(tagHit).trim();
    }

    const comps = Array.isArray(rel?.companion_files) ? rel.companion_files : [];
    const hasCue = comps.some((c) => /\.cue$/i.test(c));
    const discFiles = comps.filter((c) => {
      const lc = String(c || "").toLowerCase();
      if (hasCue && /\.(bin|raw|sub)$/i.test(lc)) return false;
      return /\.(chd|cue|iso|gdi|cdi|rvz|pbp|m3u|mdf|mds|nrg|dsk|adf|ipf)$/i.test(lc)
        || /(?:Disc|Disk|Side)\s*[0-9A-Z]+/i.test(lc);
    });
    const companionDiscList = discFiles.length ? discFiles : (fname.toLowerCase().endsWith(".m3u") ? comps : []);
    const nonDiscTags = tags.filter((t) => !/^(?:Disc|Disk|CD|Side)\s*[0-9A-Z]+$/i.test(String(t || "").trim()));
    const baseIdentity = fname
      .replace(/\s*[\[(]\s*(?:Disc|Disk|CD|Side)\s*(?:[0-9]+|[A-Z])\s*[\])]/gi, "")
      .replace(/\.[^.]+$/, "")
      .toLowerCase()
      .trim();

    return { discLabel, companionDiscList, nonDiscTags, baseIdentity };
  }

  function classifyWorkReleases(releases) {
    const list = Array.isArray(releases) ? releases : [];
    const perRelease = list.map((r) => ({ rel: r, ...extractReleaseDiscInfo(r) }));
    const versionGroups = new Map();
    const looseDiscSet = new Set();
    let maxCompanionDiscs = 0;

    perRelease.forEach((item) => {
      const vKey = `${String(item.rel?.region || "wor").toLowerCase()}::${item.baseIdentity}::${item.nonDiscTags.join("|").toLowerCase()}`;
      if (!versionGroups.has(vKey)) versionGroups.set(vKey, []);
      versionGroups.get(vKey).push(item);
      if (item.discLabel) looseDiscSet.add(item.discLabel.toLowerCase());
      if (item.companionDiscList.length > maxCompanionDiscs) maxCompanionDiscs = item.companionDiscList.length;
    });

    let maxGroupDiscs = 0;
    versionGroups.forEach((arr) => {
      const dLabels = arr.map((x) => x.discLabel).filter(Boolean);
      if (dLabels.length > maxGroupDiscs) maxGroupDiscs = dLabels.length;
    });

    const discCount = Math.max(maxCompanionDiscs, maxGroupDiscs, looseDiscSet.size > 1 ? looseDiscSet.size : 0);
    const versionCount = versionGroups.size || (list.length ? 1 : 0);
    return {
      totalFiles: list.length,
      versionCount,
      discCount,
      isMultiDisc: discCount > 1,
      isMultiVersion: versionCount > 1,
      perRelease,
    };
  }

  function renderWorksList() {
    const list = $("works-list");
    list.innerHTML = "";
    const primaryRule = state.sortPrimary;
    const showGroups = primaryRule === "publisher";
    const groups = collectWorkGroups();
    const groupCounts = new Map(groups.map((g) => [g.key, g.count]));
    let lastGroup = null;
    state.works.forEach((w) => {
      const group = workGroupInfo(w, primaryRule);
      if (showGroups && group.key !== lastGroup) {
        lastGroup = group.key;
        const collapsed = state.collapsedGroups.has(group.key);
        const hdr = document.createElement("div");
        hdr.className = "works-group-head collapsible";
        hdr.dataset.groupKey = group.key;
        hdr.innerHTML = `
          <span class="works-group-title"><span class="works-group-chevron">${collapsed ? "▸" : "▾"}</span>${escHtml(group.label)}</span>
          <span class="works-group-count">${groupCounts.get(group.key) || 0} 款</span>
        `;
        hdr.onclick = () => toggleGroup(group.key);
        list.appendChild(hdr);
      }
      if (showGroups && state.collapsedGroups.has(group.key)) return;

      const row = document.createElement("div");
      row.className = `work-row ${state.selectedWork?.work_key === w.work_key ? "active" : ""}`;
      row.dataset.key = w.work_key;
      row.dataset.groupKey = group.key;
      const relInfo = classifyWorkReleases(w.releases || []);
      const dateText = extractWorkSortDate(w).shortDate || (w.year ? String(w.year) : "—");
      const tags = [];
      if (uiPrefs.listShowVerTag && relInfo.isMultiVersion) tags.push(`<span class="tag tag-ver" title="收录多个不同地区或改版">${relInfo.versionCount} 版</span>`);
      if (uiPrefs.listShowDiscTag && relInfo.isMultiDisc) tags.push(`<span class="tag tag-disc" title="包含多碟片游戏文件">${relInfo.discCount} 碟</span>`);
      row.innerHTML = `
        <span class="work-row-title" title="${escHtml(displayTitle(w))}">${escHtml(displayTitle(w))}</span>
        <span class="work-row-meta">${tags.join("")}</span>
        <span class="work-row-date" title="${escHtml(dateText)}">${escHtml(dateText)}</span>
      `;
      row.onclick = () => selectWork(w);
      row.ondblclick = () => openDetail(w.work_key);
      list.appendChild(row);
    });
    buildAlphaBar(groups);
    updateIndexActive();
  }

  function toggleGroup(key) {
    const list = $("works-list");
    const scrollTop = list ? list.scrollTop : 0;
    if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key);
    else state.collapsedGroups.add(key);
    renderWorksList();
    if (list) list.scrollTop = scrollTop;
  }

  const VIDEO_RING_CIRCUMFERENCE = 2 * Math.PI * 9.5; // ~59.69

  function cancelVideoAutoplayCountdown() {
    if (state.videoCountdownRaf) {
      cancelAnimationFrame(state.videoCountdownRaf);
      state.videoCountdownRaf = 0;
    }
    const wrap = document.querySelector("#btn-stage-video .stage-video-ring-wrap");
    if (wrap) wrap.classList.remove("is-counting");
    const prog = $("stage-video-ring-prog");
    if (prog) prog.style.strokeDashoffset = String(VIDEO_RING_CIRCUMFERENCE.toFixed(2));
    const icon = $("stage-video-icon");
    if (icon) icon.textContent = state.videoPlaying ? "❚❚" : "▶";
  }

  function updateStageCapsuleUI() {
    const w = state.selectedWork;
    const media = w?.media_summary || {};
    const cap = $("stage-mode-capsule");
    const btnMix = $("btn-stage-mix");
    const btnVid = $("btn-stage-video");
    const lbl = $("stage-video-label");
    const icon = $("stage-video-icon");
    const hasVideo = Boolean(media.video);
    const hasAny = Boolean(w && (media.miximage || hasVideo));
    if (cap) cap.classList.toggle("hidden", !hasAny);
    if (btnMix) btnMix.classList.toggle("active", !state.videoPlaying);
    if (btnVid) {
      btnVid.classList.toggle("active", Boolean(state.videoPlaying));
      btnVid.disabled = !hasVideo;
      btnVid.title = hasVideo ? (state.videoPlaying ? "停止并返回 Miximages" : "播放演示视频") : "当前作品暂无演示视频";
    }
    if (lbl) lbl.textContent = hasVideo ? "演示视频" : "无视频";
    if (icon && !state.videoCountdownRaf) {
      icon.textContent = state.videoPlaying ? "❚❚" : "▶";
    }
  }

  function stopPreviewVideo() {
    cancelVideoAutoplayCountdown();
    state.videoPlaying = false;
    const vid = $("preview-video");
    if (vid) {
      vid.pause();
      vid.removeAttribute("src");
      vid.classList.add("hidden");
    }
    updateStageCapsuleUI();
    showStaticMiximageOrFallback();
  }

  function getSelectedWorkMixUrl() {
    const w = state.selectedWork;
    if (!w) return "";
    const media = w.media_summary || {};
    const reg = String(state.previewRegion || "").trim().toLowerCase();
    const defReg = String(w.default_region || "").trim().toLowerCase();
    let base = media.miximage || "";
    if (reg && w.ss_game_id && (reg !== defReg || !base)) {
      base = `/media/${encodeURIComponent(w.platform_id)}/${encodeURIComponent(w.ss_game_id)}/miximage_${encodeURIComponent(reg)}.webp`;
    }
    if (!base) return "";
    const sep = base.includes("?") ? "&" : "?";
    return state.cacheBust ? `${base}${sep}v=${state.cacheBust}` : base;
  }

  function showStaticMiximageOrFallback() {
    const w = state.selectedWork;
    const mix = $("preview-miximage");
    const fb = $("preview-fallback");
    if (!w) {
      mix.classList.add("hidden");
      fb.classList.add("hidden");
      return;
    }
    const mixUrl = getSelectedWorkMixUrl();
    if (mixUrl) {
      mix.onerror = () => { mix.classList.add("hidden"); fb.classList.remove("hidden"); };
      mix.onload = () => { mix.classList.remove("hidden"); fb.classList.add("hidden"); };
      mix.src = withTokenParam(mixUrl);
    } else {
      mix.classList.add("hidden");
      fb.classList.remove("hidden");
    }
  }

  function playPreviewVideo(mutedAuto = false) {
    const w = state.selectedWork;
    const videoUrl = w?.media_summary?.video;
    if (!videoUrl) return;
    cancelVideoAutoplayCountdown();
    state.videoPlaying = true;
    const vid = $("preview-video");
    vid.muted = Boolean(mutedAuto ? uiPrefs.listAutoplayMuted : false);
    vid.src = withTokenParam(videoUrl);
    vid.classList.remove("hidden");
    $("preview-miximage").classList.add("hidden");
    $("preview-fallback").classList.add("hidden");
    updateStageCapsuleUI();
    vid.play().catch(() => {});
  }

  function togglePreviewVideo() {
    const w = state.selectedWork;
    const videoUrl = w?.media_summary?.video;
    if (!videoUrl) return;
    if (state.videoPlaying) {
      stopPreviewVideo();
      return;
    }
    playPreviewVideo(false);
  }

  function startVideoAutoplayCountdown() {
    cancelVideoAutoplayCountdown();
    const w = state.selectedWork;
    if (!uiPrefs.listAutoplay || !w?.media_summary?.video || state.page !== "gamelist") return;
    const delaySec = Math.max(1, Math.min(30, Number(uiPrefs.listAutoplayDelay || 3)));
    const durationMs = delaySec * 1000;
    const startedAt = performance.now();
    const workKey = w.work_key;
    const wrap = document.querySelector("#btn-stage-video .stage-video-ring-wrap");
    const prog = $("stage-video-ring-prog");
    const icon = $("stage-video-icon");
    if (wrap) wrap.classList.add("is-counting");

    const tick = (now) => {
      if (state.page !== "gamelist" || state.selectedWork?.work_key !== workKey || !uiPrefs.listAutoplay) {
        cancelVideoAutoplayCountdown();
        return;
      }
      const elapsed = now - startedAt;
      const ratio = Math.min(1, elapsed / durationMs);
      const remainSec = Math.max(1, Math.ceil((durationMs - elapsed) / 1000));
      if (prog) {
        prog.style.strokeDashoffset = String((VIDEO_RING_CIRCUMFERENCE * (1 - ratio)).toFixed(2));
      }
      if (icon) icon.textContent = String(remainSec);
      if (ratio >= 1) {
        state.videoCountdownRaf = 0;
        playPreviewVideo(true);
        return;
      }
      state.videoCountdownRaf = requestAnimationFrame(tick);
    };
    state.videoCountdownRaf = requestAnimationFrame(tick);
  }

  function renderStageRegionSwitcher(w) {
    const box = $("stage-region-switcher");
    if (!box) return;
    if (!w || !w.ss_game_id || !uiPrefs.listShowRegionSwitch) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    const raw = Array.isArray(w.media_regions) ? w.media_regions : [];
    const normalized = Array.from(new Set(raw.map((r) => String(r || "").trim().toLowerCase()).filter((r) => r && r !== "wor" && r !== "ss")))
      .sort((a, b) => orderRank(a, GALLERY_REGION_ORDER) - orderRank(b, GALLERY_REGION_ORDER) || a.localeCompare(b));
    const mergedMap = new Map();
    normalized.forEach((r) => {
      const displayKey = isJpOrAsiaRegion(r) ? "jp" : r;
      if (!mergedMap.has(displayKey)) {
        mergedMap.set(displayKey, r);
      } else if (r === "jp") {
        mergedMap.set(displayKey, "jp");
      }
    });
    const entries = Array.from(mergedMap.entries())
      .map(([displayKey, targetReg]) => ({ displayKey, targetReg }))
      .sort((a, b) => orderRank(a.displayKey, GALLERY_REGION_ORDER) - orderRank(b.displayKey, GALLERY_REGION_ORDER) || a.displayKey.localeCompare(b.displayKey));
    if (entries.length < 2) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }
    const curNorm = String(state.previewRegion || "").trim().toLowerCase();
    const curMatches = entries.some((e) => (e.displayKey === "jp" ? isJpOrAsiaRegion(curNorm) : e.targetReg === curNorm));
    if (!curNorm || !curMatches) {
      const defNorm = String(w.default_region || "").trim().toLowerCase();
      const defEntry = entries.find((e) => (e.displayKey === "jp" ? isJpOrAsiaRegion(defNorm) : e.targetReg === defNorm)) || entries[0];
      state.previewRegion = isJpOrAsiaRegion(defNorm) && normalized.includes(defNorm) ? defNorm : defEntry.targetReg;
    }
    box.innerHTML = entries.map((e) => {
      const active = e.displayKey === "jp" ? isJpOrAsiaRegion(state.previewRegion) : e.targetReg === state.previewRegion;
      return `<button type="button" class="stage-region-btn ${active ? "active" : ""}" data-preview-reg="${escHtml(e.targetReg)}" data-region-key="${escHtml(e.displayKey)}">${escHtml(regionDisplayLabel(e.displayKey))}</button>`;
    }).join("");
    box.classList.remove("hidden");
    box.querySelectorAll("[data-preview-reg]").forEach((btn) => {
      btn.onclick = () => {
        const reg = btn.dataset.previewReg || "";
        if (!reg) return;
        state.previewRegion = reg;
        stopPreviewVideo();
        box.querySelectorAll("[data-preview-reg]").forEach((b) => b.classList.toggle("active", b === btn));
      };
    });
  }

  function selectWork(w, scroll = false) {
    state.selectedWork = w;
    state.previewRegion = String(w?.default_region || "").trim().toLowerCase();
    const groupKey = workGroupInfo(w).key;
    if (state.collapsedGroups.has(groupKey)) {
      state.collapsedGroups.delete(groupKey);
      renderWorksList();
    }
    document.querySelectorAll(".work-row").forEach((el) => {
      el.classList.toggle("active", el.dataset.key === w.work_key);
    });
    state.activeIndexKey = groupKey;
    updateIndexActive();
    if (scroll) ensureRowVisible(document.querySelector(".work-row.active"));

    // 先停掉上一个游戏的视频与倒计时
    stopPreviewVideo();

    const media = w.media_summary || {};
    $("preview-fanart").style.backgroundImage = media.fanart ? `url("${withTokenParam(media.fanart)}")` : "none";

    renderStageRegionSwitcher(w);
    updateStageCapsuleUI();

    $("fallback-plat").textContent = state.currentPlatform?.short || w.platform_id;
    $("fallback-title").textContent = displayTitle(w);
    showStaticMiximageOrFallback();
    startVideoAutoplayCountdown();

    $("meta-title").textContent = displayTitle(w);
    $("btn-open-detail").classList.remove("hidden");
    const qdl = $("btn-quick-download");
    const firstRel = (w.releases || [])[0];
    if (firstRel) {
      qdl.href = withTokenParam(`/api/v2/roms/${encodeURIComponent(firstRel.id)}/download`);
      qdl.classList.remove("hidden");
    } else {
      qdl.classList.add("hidden");
    }

    $("meta-grid").innerHTML = `
      <div><b>开发商</b>：${w.developer || "-"}</div>
      <div><b>发行商</b>：${w.publisher || "-"}</div>
      <div><b>发售日期</b>：${escHtml(formatDisplayDate(w.release_date) || w.year || "-")}</div>
      <div><b>类型</b>：${(w.genres || []).join(" / ") || "-"}</div>
      <div><b>人数</b>：${w.players || "-"}</div>
      <div><b>评分</b>：${escHtml(formatSsRating10(w.rating_ss))}</div>
    `;
    $("meta-synopsis").textContent = w.synopsis || "暂无简介，可在展示页编辑或关联 ScreenScraper / GameFAQs 数据。";
  }

  function applyUpdatedDetailWork(nextWork) {
    if (!nextWork) return;
    const prev = state.detailWork;
    const merged = prev && prev.work_key === nextWork.work_key
      ? {
          ...prev,
          ...nextWork,
          ss_metadata: nextWork.ss_metadata ?? prev.ss_metadata,
          gamefaqs_data: nextWork.gamefaqs_data ?? prev.gamefaqs_data,
          saves: Array.isArray(nextWork.saves) ? nextWork.saves : prev.saves,
        }
      : nextWork;
    state.detailWork = merged;
    if (Array.isArray(state.allWorks) && state.allWorks.length) {
      const idx = state.allWorks.findIndex((it) => it.work_key === merged.work_key);
      if (idx >= 0) {
        state.allWorks[idx] = { ...state.allWorks[idx], ...merged };
      }
    }
    if (state.selectedWork?.work_key === merged.work_key) {
      state.selectedWork = { ...state.selectedWork, ...merged };
    }
  }

  async function openDetail(workKey) {
    stopPreviewVideo();
    const data = await api(`/api/v2/works/${encodeURIComponent(workKey)}`);
    const w = data.work;
    state.detailWork = w;
    state.selectedReleaseId = w.releases?.[0]?.id || null;
    showPage("detail");
    renderDetail();
  }

  function renderDetail() {
    const w = state.detailWork;
    if (!w) return;
    const media = w.media_summary || {};
    $("detail-fanart").style.backgroundImage = media.fanart ? `url("${withTokenParam(media.fanart)}")` : "none";

    const dMix = $("detail-miximage");
    const dFb = $("detail-fallback-box");
    if (media.miximage) {
      const sep = media.miximage.includes("?") ? "&" : "?";
      const mixUrl = state.cacheBust ? `${media.miximage}${sep}v=${state.cacheBust}` : media.miximage;
      dMix.onerror = () => { dMix.classList.add("hidden"); dFb.classList.remove("hidden"); };
      dMix.onload = () => { dMix.classList.remove("hidden"); dFb.classList.add("hidden"); };
      dMix.src = withTokenParam(mixUrl);
    } else {
      dMix.classList.add("hidden");
      dFb.classList.remove("hidden");
    }
    dFb.textContent = displayTitle(w);

    const ssBadgeText = w.bind_status === "bound"
      ? `ScreenScraper${w.ss_game_id ? ` #${w.ss_game_id}` : ""}`
      : (w.bind_status === "pending_confirm"
        ? `ScreenScraper 待确认${w.ss_game_id ? ` #${w.ss_game_id}` : ""}`
        : "未绑定 ScreenScraper");
    $("detail-badges").innerHTML = `
      <span class="tag">${escHtml(w.platform_id)}</span>
      <span class="tag ${w.bind_status === "bound" ? "ok" : "warn"}">${escHtml(ssBadgeText)}</span>
      ${w.gamefaqs_id ? `<span class="tag ok">GameFAQs #${escHtml(w.gamefaqs_id)}</span>` : ""}
    `;
    $("detail-title").textContent = displayTitle(w);
    $("detail-subtitles").textContent = [w.title_en, w.title_jp].filter(Boolean).join(" / ");
    populateDetailTitlePicker(w);
    $("detail-specs").innerHTML = `
      <div><b>开发商</b>：${w.developer || "-"}</div>
      <div><b>发行商</b>：${w.publisher || "-"}</div>
      <div><b>发售日期</b>：${escHtml(formatDisplayDate(w.release_date) || w.year || "-")}</div>
      <div><b>类型</b>：${(w.genres || []).join(" / ") || "-"}</div>
      <div><b>人数</b>：${w.players || "-"}</div>
      <div><b>评分</b>：${escHtml(formatSsRating10(w.rating_ss))}</div>
    `;
    $("detail-synopsis").textContent = w.synopsis || "暂无简介";

    const downloadedMedia = (w.ss_metadata?.media_inventory || []).filter((it) => it.downloaded).length;
    const hasMetadata = Boolean(w.ss_game_id && w.ss_metadata && downloadedMedia > 0);
    const heroActions = $("detail-hero-actions");
    if (heroActions) heroActions.classList.toggle("hidden", hasMetadata);
    const gsScrapeBtn = $("btn-gs-scrape");
    if (gsScrapeBtn) {
      gsScrapeBtn.textContent = hasMetadata ? "⚡ 刮削 / 重抓此游戏 (SS)" : "⚡ 刮削此游戏 (SS)";
    }

    const regBar = $("detail-regions-bar");
    const dlInv = (w.ss_metadata?.media_inventory || []).filter((it) => it.downloaded);
    const regionCounts = {};
    for (const it of dlInv) {
      const reg = String(it.region || "wor").toLowerCase() || "wor";
      regionCounts[reg] = (regionCounts[reg] || 0) + 1;
    }
    const regsFetched = Object.keys(regionCounts).sort(
      (a, b) => orderRank(a, GALLERY_REGION_ORDER) - orderRank(b, GALLERY_REGION_ORDER) || a.localeCompare(b)
    );
    const candRegions = ["wor", "jp", "asi", "us", "eu", "cn", "tw", "hk", "kr", "es", "fr", "de"];
    const chipsHtml = regsFetched.length
      ? regsFetched.map((r) => `
          <span class="gs-region-pill">
            <span>${escHtml(regionDisplayLabel(r))} (${regionCounts[r]})</span>
            <button class="btn-chip-del" data-region="${escHtml(r)}" type="button" title="删除 ${escHtml(regionDisplayLabel(r))} 区域媒体">✕</button>
          </span>
        `).join("")
      : `<span class="muted">暂无已下载区域媒体</span>`;
    const opts = candRegions.map((r) => `<option value="${r}">${regionDisplayLabel(r)}</option>`).join("");
    if (w.ss_game_id) {
      regBar.innerHTML = `
        <div class="gs-region-chips">
          <span><b>已收录区域</b>：</span>
          ${chipsHtml}
        </div>
        <div class="inline-row" style="flex-wrap:wrap; gap:8px;">
          <select id="fetch-region-select" class="select select-sm">${opts}</select>
          <button id="btn-fetch-region" class="btn btn-sm btn-ghost" type="button">⬇ 补抓该区</button>
          <button id="btn-gs-upload-asset" class="btn btn-sm btn-blue" type="button">⬆ 上传/替换区域媒体</button>
          <span id="fetch-region-msg" class="muted"></span>
        </div>
      `;
      $("btn-fetch-region").onclick = fetchSingleRegionForDetail;
    } else {
      regBar.innerHTML = `
        <div class="gs-region-chips">
          <span><b>已收录区域</b>：</span>
          ${chipsHtml}
        </div>
        <div class="inline-row" style="flex-wrap:wrap; gap:8px;">
          <span class="muted">关联 ScreenScraper ID 后可在线补抓；也可手动上传：</span>
          <button id="btn-gs-upload-asset" class="btn btn-sm btn-blue" type="button">⬆ 上传/替换区域媒体</button>
          <span id="fetch-region-msg" class="muted"></span>
        </div>
      `;
    }
    regBar.querySelectorAll(".btn-chip-del").forEach((btn) => {
      btn.onclick = () => deleteRegionForDetail(btn.dataset.region);
    });
    const gsUploadBtn = $("btn-gs-upload-asset");
    if (gsUploadBtn) {
      gsUploadBtn.onclick = () => {
        $("game-settings-modal")?.classList.add("hidden");
        $("asset-upload-msg").textContent = "";
        $("asset-upload-modal").classList.remove("hidden");
      };
    }

    const manualBtn = $("btn-open-manual");
    if (media.manual) {
      manualBtn.href = withTokenParam(media.manual);
      manualBtn.classList.remove("hidden");
    } else {
      manualBtn.classList.add("hidden");
    }

    const gfBtn = $("btn-open-gamefaqs");
    const directGfUrl = w.gamefaqs_data?.header?.game_url;
    const firstRel = (w.releases || [])[0] || {};
    const gfQuery = (w.title_en || firstRel.clean_title_en || w.title_zh || "").trim();
    if (directGfUrl) {
      gfBtn.href = directGfUrl;
      gfBtn.textContent = "📘 打开 GameFAQs";
      gfBtn.classList.remove("hidden");
    } else if (gfQuery) {
      gfBtn.href = `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(gfQuery)}`;
      gfBtn.textContent = "🔍 去 GameFAQs 搜索";
      gfBtn.classList.remove("hidden");
    } else {
      gfBtn.classList.add("hidden");
    }

    const hasSs = Boolean(w.ss_game_id);
    const hasGf = Boolean(w.gamefaqs_key || w.gamefaqs_data);
    $("btn-view-raw").classList.toggle("hidden", !hasSs && !hasGf);
    $("btn-audit-backfill").classList.toggle("hidden", !hasSs);

    renderGameSettingsReleases(w);

    renderReleases();
    renderDetailGfShowcase();
    renderMediaGallery();
    renderEditorsAndSaves();
  }

  function formatDisplayDate(raw) {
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

  const TITLE_REGION_PRIORITY = ["chs", "zh", "cn", "cht", "tw", "hk", "jp", "us", "en", "wor", "ss", "eu"];

  function populateDetailTitlePicker(w) {
    const wrap = $("detail-title-picker-wrap");
    const sel = $("detail-title-picker");
    if (!wrap || !sel) return;

    const candidates = [];
    const seen = new Set();
    const pushCand = (title, tag) => {
      const t = String(title || "").trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      candidates.push({ title: t, tag });
    };

    const sortedRels = [...(w.releases || [])].sort((a, b) => {
      const ra = orderRank(a.region, TITLE_REGION_PRIORITY);
      const rb = orderRank(b.region, TITLE_REGION_PRIORITY);
      return ra - rb || String(a.file_name || "").localeCompare(String(b.file_name || ""));
    });

    // 严格按 CHS - CHT - JP - EN - 其他顺序采集收录版本标题
    sortedRels.forEach((r) => {
      const reg = String(r.region || "wor").toUpperCase();
      if (r.title_zh && r.title_zh !== r.title_en) {
        pushCand(r.title_zh, `${reg} · ROM名称`);
      }
      if (r.clean_title_en || r.title_en) {
        pushCand(r.clean_title_en || r.title_en, `${reg} · 原名`);
      }
    });

    const ssTitles = w.ss_metadata?.titles || {};
    const ssKeys = Object.keys(ssTitles).sort((a, b) => orderRank(a, TITLE_REGION_PRIORITY) - orderRank(b, TITLE_REGION_PRIORITY) || a.localeCompare(b));
    ssKeys.forEach((k) => {
      pushCand(ssTitles[k], `${k.toUpperCase()} · SS`);
    });

    const cur = displayTitle(w);
    if (cur) pushCand(cur, "当前");

    if (candidates.length <= 1) {
      wrap.classList.add("hidden");
      return;
    }
    wrap.classList.remove("hidden");
    sel.innerHTML = candidates.map((c) => `<option value="${escHtml(c.title)}">${escHtml(`[${c.tag}] ${c.title}`)}</option>`).join("");
    sel.value = cur;
    sel.onchange = async () => {
      const picked = sel.value.trim();
      if (!picked || !state.detailWork) return;
      if (!state.detailWork.ss_game_id) {
        $("detail-title").textContent = picked;
        $("detail-status-msg").textContent = "已临时切换显示名称（绑定 SS ID 后可永久保存）";
        return;
      }
      try {
        const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/metadata`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title_zh: picked }),
        });
        applyUpdatedDetailWork(res.work);
        renderDetail();
        $("detail-status-msg").textContent = `已切换并保存显示名称：${picked}`;
      } catch (err) {
        alert(`切换名称失败: ${err.message}`);
      }
    };
  }

  function releaseDocSourceLabel(source) {
    return source === "zip" ? "ZIP 内" : source === "store" ? "文档库" : source === "guide" ? "攻略库" : "同目录";
  }

  function closeReleaseDocs() {
    $("release-docs-modal")?.classList.add("hidden");
  }

  function renderReleaseDocsModal() {
    const docs = activeReleaseDocs;
    const doc = docs[activeReleaseDocIndex];
    if (!doc) {
      closeReleaseDocs();
      return;
    }
    const tabs = $("release-docs-tabs");
    if (tabs) {
      if (docs.length > 1) {
        tabs.classList.remove("hidden");
        tabs.innerHTML = docs.map((item, idx) => `
          <button type="button" class="release-doc-tab ${idx === activeReleaseDocIndex ? "active" : ""}" data-index="${idx}">${escHtml(item.name || `文档 ${idx + 1}`)}</button>
        `).join("");
        tabs.querySelectorAll(".release-doc-tab").forEach((btn) => {
          btn.onclick = () => {
            activeReleaseDocIndex = Number(btn.dataset.index) || 0;
            renderReleaseDocsModal();
          };
        });
      } else {
        tabs.classList.add("hidden");
        tabs.innerHTML = "";
      }
    }
    $("release-docs-meta").textContent = `${releaseDocSourceLabel(doc.source)} · ${doc.name || "说明文档"}`;
    const textEl = $("release-docs-text");
    textEl.textContent = doc.text || "";
    textEl.scrollTop = 0;
  }

  function openReleaseDocs(rel, kind = "docs") {
    const docs = ((kind === "guides" ? rel?.guides : rel?.documents) || [])
      .filter((doc) => String(doc.text || "").trim());
    if (!docs.length) return;
    activeReleaseDocs = docs;
    activeReleaseDocIndex = 0;
    $("release-docs-title").textContent = kind === "guides" ? "攻略 / 附加文档" : "汉化说明 / 附加文档";
    $("release-docs-subtitle").textContent = rel.file_name || "";
    renderReleaseDocsModal();
    $("release-docs-modal").classList.remove("hidden");
  }

  function selectedDocRelease() {
    const w = state.detailWork;
    const releases = w?.releases || [];
    const relId = $("doc-upload-release")?.value || "";
    return releases.find((r) => r.id === relId) || releases[0] || null;
  }

  function syncDocUploadReleaseInfo() {
    const rel = selectedDocRelease();
    const docs = (rel?.documents || []).filter((doc) => String(doc.text || "").trim());
    const info = $("doc-upload-existing");
    if (info) {
      info.textContent = docs.length
        ? `当前 ROM 已有 ${docs.length} 份说明：${docs.map((doc) => doc.name || "说明文档").join("、")}`
        : "当前 ROM 暂无汉化说明";
    }
    const viewBtn = $("btn-doc-view-existing");
    if (viewBtn) {
      viewBtn.disabled = !docs.length;
      viewBtn.textContent = docs.length ? `👁 查看已有说明 (${docs.length})` : "👁 暂无已有说明";
    }
  }

  function syncDocUploadModeUI() {
    document.querySelectorAll("[data-doc-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.docMode === docUploadMode);
    });
    $("doc-pane-file")?.classList.toggle("hidden", docUploadMode !== "file");
    $("doc-pane-text")?.classList.toggle("hidden", docUploadMode !== "text");
  }

  function openDocUploadModal() {
    const w = state.detailWork;
    if (!w) return;
    const releases = w.releases || [];
    if (!releases.length) {
      alert("当前作品没有可关联的 ROM 文件");
      return;
    }
    const sel = $("doc-upload-release");
    if (sel) {
      const targetId = state.selectedReleaseId && releases.some((r) => r.id === state.selectedReleaseId)
        ? state.selectedReleaseId
        : releases[0].id;
      sel.innerHTML = releases.map((r) => `<option value="${escHtml(r.id)}">${escHtml(r.file_name || r.rel_path || r.id)}</option>`).join("");
      sel.value = targetId;
    }
    $("doc-upload-file").value = "";
    $("doc-upload-name").value = "";
    $("doc-text-name").value = "汉化说明.txt";
    $("doc-text-content").value = "";
    $("doc-upload-msg").textContent = "";
    docUploadMode = "file";
    syncDocUploadModeUI();
    syncDocUploadReleaseInfo();
    $("doc-upload-modal").classList.remove("hidden");
  }

  function closeDocUploadModal() {
    $("doc-upload-modal")?.classList.add("hidden");
    $("doc-upload-msg").textContent = "";
    $("doc-upload-file").value = "";
  }

  async function saveDocUpload() {
    const w = state.detailWork;
    if (!w) return;
    const rel = selectedDocRelease();
    if (!rel) return alert("请选择要关联的 ROM 文件");
    const btn = $("btn-doc-save");
    const msg = $("doc-upload-msg");
    let blob = null;
    let fname = "";
    if (docUploadMode === "file") {
      const file = $("doc-upload-file")?.files?.[0];
      if (!file) return alert("请先选择要上传的说明文档（.txt / .md / .nfo）");
      if (!/\.(txt|md|nfo)$/i.test(file.name)) {
        return alert("仅支持 .txt / .md / .nfo 文本说明文档");
      }
      const custom = $("doc-upload-name").value.trim();
      fname = custom || file.name;
      const fileExt = (file.name.match(/\.[^.]+$/) || [".txt"])[0];
      if (!/\.(txt|md|nfo)$/i.test(fname)) fname += fileExt;
      blob = file;
    } else {
      const text = $("doc-text-content").value;
      if (!text.trim()) return alert("请先输入或粘贴汉化说明内容");
      fname = $("doc-text-name").value.trim() || "汉化说明.txt";
      if (!/\.(txt|md|nfo)$/i.test(fname)) fname += ".txt";
      blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = "保存中...";
    }
    if (msg) msg.textContent = "正在保存汉化说明...";
    try {
      const mode = docUploadMode === "file" ? "upload" : "paste";
      const url = `/api/v2/works/${encodeURIComponent(w.work_key)}/documents/upload?release_id=${encodeURIComponent(rel.id)}&filename=${encodeURIComponent(fname)}&mode=${mode}`;
      const res = await uploadBinaryFile(url, blob, (loaded, total) => {
        if (msg && total) msg.textContent = `保存中 ${Math.round((loaded / total) * 100)}%`;
      });
      await openDetail(w.work_key);
      closeDocUploadModal();
      const barMsg = $("doc-upload-bar-msg");
      if (barMsg) barMsg.textContent = `已保存汉化说明：${res.document?.name || fname}`;
    } catch (err) {
      if (msg) msg.textContent = `保存失败：${err.message}`;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "💾 保存汉化说明";
      }
    }
  }

  function renderReleases() {
    const w = state.detailWork;
    const box = $("detail-releases");
    box.innerHTML = "";
    const releases = w.releases || [];
    const relInfo = classifyWorkReleases(releases);
    if (relInfo.isMultiVersion || relInfo.isMultiDisc) {
      const summaryBar = document.createElement("div");
      summaryBar.className = "releases-summary-bar";
      summaryBar.innerHTML = `
        ${relInfo.isMultiVersion ? `<span class="tag tag-ver">🔀 多版本：共 ${relInfo.versionCount} 个版本</span>` : `<span class="tag">单版本 (${relInfo.versionCount})</span>`}
        ${relInfo.isMultiDisc ? `<span class="tag tag-disc">💿 多碟结构：共 ${relInfo.discCount} 碟</span>` : ""}
        <span class="muted">（共 ${relInfo.totalFiles} 个主入口文件）</span>
      `;
      box.appendChild(summaryBar);
    }

    relInfo.perRelease.forEach(({ rel: r, discLabel, companionDiscList, nonDiscTags }) => {
      const div = document.createElement("div");
      div.className = `release-item ${state.selectedReleaseId === r.id ? "active" : ""}`;
      const tags = nonDiscTags.join(" · ");
      const compCount = (r.companion_files || []).length;
      const docs = (r.documents || []).filter((doc) => String(doc.text || "").trim());
      const guides = (r.guides || []).filter((doc) => String(doc.text || "").trim());
      const dlHref = withTokenParam(`/api/v2/roms/${encodeURIComponent(r.id)}/download`);
      const docBtn = docs.length
        ? `<button class="btn btn-sm btn-ghost btn-doc-rel" type="button" title="查看汉化说明">📄 说明${docs.length > 1 ? ` (${docs.length})` : ""}</button>`
        : "";
      const guideBtn = guides.length
        ? `<button class="btn btn-sm btn-ghost btn-guide-rel" type="button" title="查看攻略">📖 攻略${guides.length > 1 ? ` (${guides.length})` : ""}</button>`
        : "";
      const discBadge = discLabel
        ? `<span class="tag tag-disc">💿 ${escHtml(discLabel)}</span>`
        : (companionDiscList.length > 1 ? `<span class="tag tag-disc">💿 多碟合集 (${companionDiscList.length} 碟)</span>` : "");
      const compNamesHtml = companionDiscList.length > 0
        ? `<div class="release-companions">📀 附属碟片：${companionDiscList.map((p) => escHtml(String(p).split("/").pop() || p)).join(" · ")}</div>`
        : "";
      div.innerHTML = `
        <div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><b>${escHtml(r.file_name)}</b>${discBadge}</div>
          <div class="muted">${escHtml(r.region.toUpperCase())} · ${fmtBytes(r.file_size)}${r.crc32 ? ` · CRC ${escHtml(r.crc32)}` : ""}${tags ? ` · ${escHtml(tags)}` : ""}${compCount ? ` · 含 ${compCount} 个附属文件` : ""}</div>
          ${compNamesHtml}
        </div>
        <div class="inline-row">
          ${docBtn}
          ${guideBtn}
          <a class="btn btn-sm btn-ghost btn-dl-rel" href="${dlHref}" download>⬇ 下载</a>
        </div>
      `;
      const docButton = div.querySelector(".btn-doc-rel");
      if (docButton) {
        docButton.onclick = (ev) => {
          ev.stopPropagation();
          openReleaseDocs(r, "docs");
        };
      }
      const guideButton = div.querySelector(".btn-guide-rel");
      if (guideButton) {
        guideButton.onclick = (ev) => {
          ev.stopPropagation();
          openReleaseDocs(r, "guides");
        };
      }
      div.onclick = (ev) => {
        if (ev.target.closest(".btn-dl-rel") || ev.target.closest(".btn-doc-rel") || ev.target.closest(".btn-guide-rel")) return;
        state.selectedReleaseId = r.id;
        renderReleases();
        updateDownloadLink();
      };
      box.appendChild(div);
    });
    updateDownloadLink();
  }

  function updateDownloadLink() {
    const btn = $("btn-download-rom");
    if (!btn) return;
    if (state.selectedReleaseId) {
      btn.href = withTokenParam(`/api/v2/roms/${encodeURIComponent(state.selectedReleaseId)}/download`);
      btn.classList.remove("hidden");
    } else {
      btn.classList.add("hidden");
    }
  }

  const GALLERY_TYPE_ORDER = [
    "box2dfront",
    "box3d",
    "box2dside",
    "box2dback",
    "support",
    "wheel",
    "screenshottitle",
    "screenshot",
    "fanart",
    "manual",
    "video",
  ];
    const GALLERY_REGION_ORDER = ["wor", "ss", "jp", "asi", "asi2", "us", "en", "eu", "cn", "tw", "hk"];

  function regionDisplayLabel(reg) {
    const r = String(reg || "").trim().toLowerCase();
    if (!r) return "";
    if (r === "asi" || r === "asia") return "ASIA";
    const m = r.match(/^asia(\d+)$/);
    if (m) return `ASIA${m[1]}`;
    const a = r.match(/^asi(\d+)$/);
    if (a) return `ASIA${a[1]}`;
    const n = r.match(/^([a-z]+?)(\d+)$/);
    if (n) return `${n[1].toUpperCase()}${n[2]}`;
    return r.toUpperCase();
  }

  function isAsiaRegion(reg) {
    return /^asi(?:a)?(?:\d+)?$/i.test(String(reg || "").trim());
  }

  function isJpOrAsiaRegion(reg) {
    const r = String(reg || "").trim().toLowerCase();
    return r === "jp" || isAsiaRegion(r);
  }

  function formatGallerySubRegion(reg) {
    const r = String(reg || "").trim().toLowerCase();
    if (!r) return "wor";
    if (r === "asi" || r === "asia") return "asia";
    const m = r.match(/^asi(?:a)?(\d+)$/);
    if (m) return `asia${m[1]}`;
    return r;
  }

  function formatMergedJpAsiaLabel(items) {
    const hasJp = items.some((it) => String(it.region || "").trim().toLowerCase() === "jp");
    const asiaRegs = Array.from(new Set(items.map((it) => String(it.region || "").trim().toLowerCase()).filter((r) => isAsiaRegion(r))));
    if (hasJp && asiaRegs.length) return "jp / asia";
    if (hasJp) return "jp";
    if (asiaRegs.length === 1) return formatGallerySubRegion(asiaRegs[0]);
    return "asia";
  }

  function orderRank(val, orderList) {
    const idx = orderList.indexOf(String(val || "").toLowerCase());
    return idx >= 0 ? idx : orderList.length + 10;
  }

  function buildGalleryCardEl(w, it, groupBy, opts = {}) {
    const card = document.createElement("div");
    card.className = "gallery-card";
    const rawUrl = it.url || `/media/${w.platform_id}/${w.ss_game_id}/${it.filename}`;
    const sep = rawUrl.includes("?") ? "&" : "?";
    const u = withTokenParam(state.cacheBust ? `${rawUrl}${sep}v=${state.cacheBust}` : rawUrl);
    const dim = it.width && it.height ? `${it.width}×${it.height}` : "";
    const reg = it.region || "wor";
    const subReg = formatGallerySubRegion(reg);
    const customBadge = it.borrowed_from
      ? ` <span class="tag ok" title="借用来源：${escHtml(it.borrowed_from)}">借用</span>`
      : (it.custom ? ` <span class="tag ok">自定义</span>` : "");

    let mainLabel = "";
    if (groupBy === "region") {
      mainLabel = opts.showRegionOnConflict
        ? `${escHtml(it.type || "media")} (${escHtml(subReg)})`
        : escHtml(it.type || "media");
    } else if (groupBy === "type") {
      mainLabel = escHtml(subReg);
    } else {
      mainLabel = `${escHtml(it.type || "media")} (${escHtml(subReg)})`;
    }
    const dimLine = dim ? `<div class="gallery-caption-sub">${escHtml(dim)}</div>` : "";
    const borrowLine = it.borrowed_from
      ? `<div class="gallery-caption-sub gallery-borrow-src" title="${escHtml(it.borrowed_from)}">来源: ${escHtml(it.borrowed_from)}</div>`
      : "";
    const subLine = `${dimLine}${borrowLine}`;

    let thumbHtml = "";
    if (it.format === "mp4" || it.type === "video") {
      thumbHtml = `<video src="${u}" controls preload="metadata"></video>`;
    } else if (it.format === "pdf" || it.type === "manual") {
      thumbHtml = `<a href="${u}" target="_blank" rel="noopener" style="color:var(--accent-2);text-decoration:none;">📄 PDF 说明书</a>`;
    } else {
      thumbHtml = `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${escHtml(it.filename || it.type || "")}" loading="lazy" /></a>`;
    }

    card.innerHTML = `
      <div class="gallery-thumb-box">${thumbHtml}</div>
      <div class="gallery-caption">${mainLabel}${customBadge}${subLine}</div>
    `;
    return card;
  }

  function setGalleryGroupBy(mode) {
    state.galleryGroupBy = ["region", "type", "flat"].includes(mode) ? mode : "region";
    renderMediaGallery();
  }

  function renderMediaGallery() {
    const w = state.detailWork;
    const gal = $("detail-media-gallery");
    gal.innerHTML = "";
    const inv = w.ss_metadata?.media_inventory || [];
    const downloadedAll = inv.filter((it) => it.downloaded);

    document.querySelectorAll(".gallery-group-tabs button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.group === state.galleryGroupBy);
    });

    const typeSel = $("gallery-filter-type");
    const regSel = $("gallery-filter-region");
    const prevType = typeSel.value;
    const prevReg = regSel.value;
    const types = Array.from(new Set(downloadedAll.map((it) => it.type).filter(Boolean))).sort(
      (a, b) => orderRank(a, GALLERY_TYPE_ORDER) - orderRank(b, GALLERY_TYPE_ORDER) || a.localeCompare(b),
    );
    const rawRegs = Array.from(new Set(downloadedAll.map((it) => String(it.region || "").trim().toLowerCase()).filter(Boolean)))
      .sort((a, b) => orderRank(a, GALLERY_REGION_ORDER) - orderRank(b, GALLERY_REGION_ORDER) || a.localeCompare(b));
    const regFilterOptions = [];
    let addedJpAsiaOpt = false;
    rawRegs.forEach((r) => {
      if (isJpOrAsiaRegion(r)) {
        if (!addedJpAsiaOpt) {
          addedJpAsiaOpt = true;
          const jpAsiaItems = downloadedAll.filter((it) => isJpOrAsiaRegion(it.region));
          regFilterOptions.push({ value: "__jp_asia__", label: formatMergedJpAsiaLabel(jpAsiaItems) });
        }
      } else {
        regFilterOptions.push({ value: r, label: r });
      }
    });
    regFilterOptions.sort((a, b) => {
      const ka = a.value === "__jp_asia__" ? "jp" : a.value;
      const kb = b.value === "__jp_asia__" ? "jp" : b.value;
      return orderRank(ka, GALLERY_REGION_ORDER) - orderRank(kb, GALLERY_REGION_ORDER) || a.label.localeCompare(b.label);
    });
    typeSel.innerHTML = `<option value="">全部类型 (${downloadedAll.length})</option>` + types.map((t) => `<option value="${t}">${t}</option>`).join("");
    regSel.innerHTML = `<option value="">全部区域</option>` + regFilterOptions.map((o) => `<option value="${escHtml(o.value)}">${escHtml(o.label)}</option>`).join("");
    if (types.includes(prevType)) typeSel.value = prevType;
    if (regFilterOptions.some((o) => o.value === prevReg)) regSel.value = prevReg;

    const fType = typeSel.value;
    const fReg = regSel.value;
    const filtered = downloadedAll.filter((it) => {
      const typeOk = !fType || it.type === fType;
      const reg = String(it.region || "").toLowerCase();
      const fRegLow = String(fReg || "").toLowerCase();
      const regOk = !fRegLow
        || reg === "wor"
        || (fRegLow === "__jp_asia__" ? isJpOrAsiaRegion(reg) : reg === fRegLow);
      return typeOk && regOk;
    });
    if (!filtered.length) {
      gal.classList.remove("grouped");
      gal.innerHTML = `<div class="muted">当前筛选条件下暂无本地下载的媒体文件</div>`;
      return;
    }

    const mode = state.galleryGroupBy || "region";
    if (mode === "flat") {
      gal.classList.remove("grouped");
      filtered.slice(0, 96).forEach((it) => {
        gal.appendChild(buildGalleryCardEl(w, it, "flat"));
      });
      return;
    }

    gal.classList.add("grouped");
    const groups = new Map();
    filtered.slice(0, 120).forEach((it) => {
      const rawReg = String(it.region || "wor").trim().toLowerCase();
      const k = mode === "region" ? (isJpOrAsiaRegion(rawReg) ? "__jp_asia__" : rawReg) : (it.type || "other");
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    });

    const primaryOrder = mode === "region" ? GALLERY_REGION_ORDER : GALLERY_TYPE_ORDER;
    const innerOrder = mode === "region" ? GALLERY_TYPE_ORDER : GALLERY_REGION_ORDER;
    const rankGroupKey = (k) => (mode === "region" && k === "__jp_asia__" ? "jp" : k);
    const sortedKeys = Array.from(groups.keys()).sort((a, b) => {
      const ra = orderRank(rankGroupKey(a), primaryOrder);
      const rb = orderRank(rankGroupKey(b), primaryOrder);
      return ra - rb || String(a).localeCompare(String(b));
    });

    sortedKeys.forEach((groupKey) => {
      const items = groups.get(groupKey) || [];
      items.sort((a, b) => {
        const va = mode === "region" ? a.type : a.region;
        const vb = mode === "region" ? b.type : b.region;
        const cmp = orderRank(va, innerOrder) - orderRank(vb, innerOrder) || String(va || "").localeCompare(String(vb || ""));
        if (cmp !== 0) return cmp;
        const sa = mode === "region" ? a.region : a.type;
        const sb = mode === "region" ? b.region : b.type;
        const secOrder = mode === "region" ? GALLERY_REGION_ORDER : GALLERY_TYPE_ORDER;
        return orderRank(sa, secOrder) - orderRank(sb, secOrder) || String(sa || "").localeCompare(String(sb || ""));
      });

      const typeCounts = {};
      if (mode === "region") {
        items.forEach((it) => {
          const t = String(it.type || "media");
          typeCounts[t] = (typeCounts[t] || 0) + 1;
        });
      }
      const groupTitle = mode === "region" && groupKey === "__jp_asia__"
        ? formatMergedJpAsiaLabel(items)
        : groupKey;

      const sec = document.createElement("div");
      sec.className = "media-group-section";
      sec.innerHTML = `
        <div class="media-group-bar">
          <span class="media-group-key">${mode === "region" ? "区域:" : "类型:"}</span>
          <span class="media-group-val">${escHtml(groupTitle)}</span>
          <span class="media-group-count">${items.length} 项</span>
        </div>
        <div class="media-group-grid"></div>
      `;
      const grid = sec.querySelector(".media-group-grid");
      items.forEach((it) => {
        const conflict = mode === "region" && (typeCounts[String(it.type || "media")] || 0) > 1;
        grid.appendChild(buildGalleryCardEl(w, it, mode, { showRegionOnConflict: conflict }));
      });
      gal.appendChild(sec);
    });
  }

  function renderEditorsAndSaves() {
    const w = state.detailWork;
    $("bind-ssid-input").value = w.ss_game_id || "";
    $("ss-search-input").value = w.title_en || w.title_zh || "";
    $("ss-search-results").classList.add("hidden");
    $("ss-search-results").innerHTML = "";
    $("edit-title-zh").value = w.title_zh || "";
    $("edit-developer").value = w.developer || "";
    $("edit-release-date").value = formatDisplayDate(w.release_date) || (w.year ? String(w.year) : "");
    $("edit-synopsis").value = w.synopsis || "";
    $("detail-status-msg").textContent = "";
    $("asset-upload-msg").textContent = "";

    const saves = w.saves || [];
    const savesBox = $("detail-saves-box");
    if (savesBox) {
      const safeSlug = String(displayTitle(w) || w.work_key || "save").replace(/[^\w\u4e00-\u9fff.-]+/g, "_");
      const savesListHtml = saves.length
        ? saves.map((s) => {
            const dlName = `${safeSlug}_v${s.version}.zip`;
            const dlUrl = withTokenParam(`/api/v2/saves/${encodeURIComponent(s.save_key)}/download?name=${encodeURIComponent(dlName)}`);
            const histArr = Array.isArray(s.history) ? s.history : [];
            const histOpts = histArr.slice(0, 8).map((h) => `<option value="${escHtml(h.filename)}">${escHtml(h.filename)} (${fmtBytes(h.size_bytes)})</option>`).join("");
            const histPicker = histArr.length
              ? `<select class="select select-sm save-hist-sel" data-key="${escHtml(s.save_key)}" style="max-width:170px;"><option value="">历史快照 (${histArr.length})...</option>${histOpts}</select>`
              : "";
            const relShort = String(s.rom_rel_path || "").split(/[\\/]/).pop() || s.release_key || s.save_key;
            return `
              <div class="save-item-row">
                <div>
                  <div><b>v${s.version}</b> · ${escHtml(relShort)} ${s.size_bytes ? `(${fmtBytes(s.size_bytes)})` : ""}</div>
                  <div class="muted" style="font-size:11px;">设备 ${escHtml(s.last_device_id || "-")} · ${escHtml(s.updated_at || "")}</div>
                </div>
                <div class="inline-row">
                  ${histPicker}
                  <a class="btn btn-sm btn-ghost" href="${dlUrl}" download="${escHtml(dlName)}">⬇ 导出存档</a>
                </div>
              </div>
            `;
          }).join("")
        : `<div class="muted">暂无云存档记录（可从下方导入本地 .zip / .srm / .sav 存档，或通过客户端同步）</div>`;

      const relOpts = (w.releases || []).map((r) => `<option value="${escHtml(r.id)}"${r.id === state.selectedReleaseId ? " selected" : ""}>${escHtml(r.file_name)}</option>`).join("");
      const docCount = (w.releases || []).reduce(
        (n, r) => n + (Array.isArray(r.documents) ? r.documents.filter((doc) => String(doc.text || "").trim()).length : 0),
        0,
      );
      savesBox.innerHTML = `
        ${savesListHtml}
        <div class="save-import-bar">
          ${relOpts ? `<select id="save-import-release" class="select select-sm" style="max-width:220px;">${relOpts}</select>` : ""}
          <input id="save-import-file" class="input input-sm" type="file" accept=".zip,.srm,.sav,.eep,.fla,.rtc,.mcr,.mcd,.dsv,.state*" style="max-width:220px;" />
          <button id="btn-import-save" class="btn btn-sm btn-accent" type="button">⬆ 导入存档</button>
          <span id="save-import-msg" class="muted"></span>
        </div>
        <div class="save-import-bar doc-upload-bar">
          <button id="btn-open-doc-upload" class="btn btn-sm btn-blue" type="button">📄 上传汉化说明</button>
          <span id="doc-upload-bar-msg" class="muted">${docCount ? `当前作品已有 ${docCount} 份汉化/附加说明` : "当前作品暂无汉化说明，可上传文档或直接粘贴"}</span>
        </div>
      `;
      savesBox.querySelectorAll(".save-hist-sel").forEach((sel) => {
        sel.onchange = () => {
          const hist = sel.value;
          if (!hist) return;
          const sk = sel.dataset.key;
          const hName = `${safeSlug}_${hist}`;
          window.open(withTokenParam(`/api/v2/saves/${encodeURIComponent(sk)}/download?history=${encodeURIComponent(hist)}&name=${encodeURIComponent(hName)}`), "_blank");
          sel.value = "";
        };
      });
      const impBtn = $("btn-import-save");
      if (impBtn) impBtn.onclick = importCloudSaveForDetail;
      const docBtn = $("btn-open-doc-upload");
      if (docBtn) docBtn.onclick = openDocUploadModal;
    }

    const gf = w.gamefaqs_data?.game;
    let gfHtml = "";
    if (gf) {
      const gfPageUrl = w.gamefaqs_data?.header?.game_url;
      const gfCoverCand = [gf.covers?.jp, gf.covers?.us, gf.covers?.eu, gf.cover_url, gf.cover_thumb_url]
        .find((u) => u && !String(u).includes("gamefaqs.gamespot.com")) || "";
      gfHtml += `
        <div><b>已关联档案</b>：${gfPageUrl ? `<a href="${escHtml(gfPageUrl)}" target="_blank" rel="noopener" style="color:var(--accent-2);">${escHtml(gf.title)} ↗</a>` : escHtml(gf.title)} · 评分 ${gf.community_stats?.rating?.score ?? "-"} · 难度 ${gf.community_stats?.difficulty?.level ?? gf.community_stats?.difficulty?.consensus ?? "-"} · 时长 ${gf.community_stats?.length?.hours ?? gf.community_stats?.length?.consensus ?? "-"}h${gfCoverCand ? ` · <a href="${escHtml(gfCoverCand)}" target="_blank" rel="noopener" style="color:var(--accent-2);">封面外链 ↗</a>` : ""}</div>
      `;
    } else {
      const firstRel = (w.releases || [])[0] || {};
      const gfQuery = (w.title_en || firstRel.clean_title_en || w.title_zh || "").trim();
      const searchHref = gfQuery ? `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(gfQuery)}` : "https://gamefaqs.gamespot.com/";
      gfHtml += `<div class="muted">暂未关联 GameFAQs JSON · <a href="${searchHref}" target="_blank" rel="noopener" style="color:var(--accent-2);">前往 GameFAQs 搜索直传 ↗</a></div>`;
    }
    gfHtml += `
      <div class="gf-bind-row">
        <select id="detail-gf-select" class="select select-sm" style="min-width:220px;"><option value="">选择已导入 GameFAQs 条目...</option></select>
        <button id="btn-detail-gf-bind" class="btn btn-sm btn-accent" type="button">绑定 GameFAQs</button>
        ${w.gamefaqs_key ? `<button id="btn-detail-gf-unbind" class="btn btn-sm btn-ghost" type="button">解除绑定</button>` : ""}
        <button id="btn-detail-open-gf-mgr" class="btn btn-sm btn-ghost" type="button">管理 / 导入</button>
      </div>
    `;
    const gfManageEl = $("detail-gf-manage");
    if (gfManageEl) {
      gfManageEl.innerHTML = gfHtml;
      $("btn-detail-open-gf-mgr").onclick = openGfModal;
      $("btn-detail-gf-bind").onclick = bindSelectedGfToDetail;
      const unbindBtn = $("btn-detail-gf-unbind");
      if (unbindBtn) unbindBtn.onclick = unbindGfFromDetail;
    }
    populateDetailGfSelect();
  }

  async function importCloudSaveForDetail() {
    if (!state.detailWork) return;
    const fileInput = $("save-import-file");
    const file = fileInput?.files?.[0];
    if (!file) return alert("请先选择要导入的存档文件（.zip / .srm / .sav 等）");
    const relId = $("save-import-release")?.value || state.selectedReleaseId || "";
    const msg = $("save-import-msg");
    msg.textContent = "正在导入...";
    try {
      const url = `/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/saves/import?release_id=${encodeURIComponent(relId)}&filename=${encodeURIComponent(file.name)}&device_id=web-ui`;
      const res = await uploadBinaryFile(url, file, (loaded, total) => {
        const pct = Math.round((loaded / Math.max(1, total)) * 100);
        msg.textContent = `导入中 ${pct}%`;
      });
      fileInput.value = "";
      await openDetail(state.detailWork.work_key);
      const newVer = res?.save?.version ? ` v${res.save.version}` : "";
      if ($("save-import-msg")) $("save-import-msg").textContent = `导入成功${newVer}`;
    } catch (err) {
      msg.textContent = `导入失败: ${err.message}`;
    }
  }

  async function populateDetailGfSelect() {
    const sel = $("detail-gf-select");
    if (!sel || !state.detailWork) return;
    try {
      const data = await api("/api/v2/gamefaqs");
      state.gfItems = data.items || [];
      const pid = state.detailWork.platform_id;
      const sorted = [...state.gfItems].sort((a, b) => {
        const am = a.platform === pid ? 0 : 1;
        const bm = b.platform === pid ? 0 : 1;
        return am - bm || a.title.localeCompare(b.title);
      });
      sel.innerHTML = `<option value="">选择已导入 GameFAQs 条目 (${sorted.length})...</option>` + sorted.map((it) => {
        const tag = it.platform === pid ? "★同平台 " : `[${it.platform}] `;
        const cur = it.key === state.detailWork.gamefaqs_key ? " selected" : "";
        return `<option value="${it.key}"${cur}>${tag}${it.title}${it.rating ? ` (${it.rating})` : ""}</option>`;
      }).join("");
    } catch (_err) {
      // ignore background list fetch failure
    }
  }

  async function bindSelectedGfToDetail() {
    if (!state.detailWork) return;
    const gfKey = $("detail-gf-select")?.value;
    if (!gfKey) return alert("请先选择一个 GameFAQs 条目");
    try {
      await api("/api/v2/gamefaqs/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_key: state.detailWork.work_key, gf_key: gfKey }),
      });
      await openDetail(state.detailWork.work_key);
      $("detail-status-msg").textContent = "已关联 GameFAQs 数据";
    } catch (err) {
      alert(`绑定失败: ${err.message}`);
    }
  }

  async function unbindGfFromDetail() {
    if (!state.detailWork) return;
    try {
      await api("/api/v2/gamefaqs/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unbind", work_key: state.detailWork.work_key }),
      });
      await openDetail(state.detailWork.work_key);
      $("detail-status-msg").textContent = "已解除 GameFAQs 关联";
    } catch (err) {
      alert(`解绑失败: ${err.message}`);
    }
  }

  async function fetchSingleRegionForDetail() {
    if (!state.detailWork) return;
    const reg = $("fetch-region-select").value;
    const msg = $("fetch-region-msg");
    msg.textContent = `正在补抓 ${reg.toUpperCase()} ...`;
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/fetch-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region: reg }),
      });
      state.cacheBust = Date.now();
      await openDetail(state.detailWork.work_key);
      $("fetch-region-msg").textContent = `补抓完成：新增 ${res.downloaded_count} 个媒体`;
    } catch (err) {
      msg.textContent = `补抓失败: ${err.message}`;
    }
  }

  async function deleteRegionForDetail(region) {
    if (!state.detailWork || !region) return;
    const label = region.toUpperCase();
    if (!confirm(`确定删除 ${label} 区域的本地媒体文件与清单记录吗？`)) return;
    const msg = $("fetch-region-msg");
    if (msg) msg.textContent = `正在删除 ${label} 区域媒体...`;
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/delete-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region }),
      });
      state.cacheBust = Date.now();
      await openDetail(state.detailWork.work_key);
      if ($("fetch-region-msg")) {
        $("fetch-region-msg").textContent = `已删除 ${label} 区域 ${res.deleted_files || 0} 个媒体文件`;
      }
    } catch (err) {
      if (msg) msg.textContent = `删除失败: ${err.message}`;
    }
  }

  function populateMixRegionControls(w) {
    const regions = [];
    for (const r of [...(w.regions || []), w.default_region, ...Object.values(w.ss_metadata?.miximage_regions || {})]) {
      const reg = String(r || "").trim().toLowerCase();
      if (reg && !regions.includes(reg)) regions.push(reg);
    }
    regions.sort((a, b) => a.localeCompare(b));
    const options = regions.map((r) => `<option value="${escHtml(r)}">${escHtml(regionDisplayLabel(r))}</option>`).join("");
    const defaultSel = $("gs-mix-default-region");
    if (defaultSel) {
      defaultSel.innerHTML = options;
      defaultSel.value = String(w.default_region || regions[0] || "wor").toLowerCase();
    }
    const prefs = w.ss_metadata?.miximage_regions || {};
    for (const layer of ["screenshot", "box", "support", "wheel"]) {
      const sel = $(`gs-mix-region-${layer}`);
      if (!sel) continue;
      sel.innerHTML = `<option value="">跟随默认</option>${options}`;
      const value = String(prefs[layer] || "").toLowerCase();
      sel.value = regions.includes(value) ? value : "";
    }
  }

  async function buildDetailMiximage() {
    const w = state.detailWork;
    if (!w) return;
    const btn = $("btn-gs-build-mix");
    const msg = $("gs-mix-msg");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "合成中...";
    }
    if (msg) msg.textContent = "正在按当前布局与区域选择合成 Miximage...";
    try {
      const defaultRegion = $("gs-mix-default-region")?.value || w.default_region || "wor";
      const layerRegions = {};
      for (const layer of ["screenshot", "box", "support", "wheel"]) {
        const value = String($(`gs-mix-region-${layer}`)?.value || "").trim();
        if (value) layerRegions[layer] = value;
      }
      const res = await api("/api/v2/miximages/prebuild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          work_key: w.work_key,
          force: true,
          default_region: defaultRegion,
          layer_regions: layerRegions,
        }),
      });
      state.cacheBust = Date.now();
      await openDetail(w.work_key);
      if (res.default_region && $("gs-mix-default-region")) {
        $("gs-mix-default-region").value = String(res.default_region).toLowerCase();
      }
      if (state.currentPlatform) await fetchPlatformWorks();
      if (msg) {
        msg.textContent = res.built
          ? `已重新合成：${res.miximage || "miximage"}`
          : "没有可用的合成素材，请先补齐 media 图片";
      }
    } catch (err) {
      if (msg) msg.textContent = `合成失败：${err.message}`;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🖼 合成 Miximage";
      }
    }
  }

  async function openGameSettingsModal() {
    if (!state.detailWork) return;
    const w = state.detailWork;
    $("gs-modal-title").textContent = `⚙ 游戏设置 · ${displayTitle(w)}`;
    if (!state.works.length || state.works[0]?.platform_id !== w.platform_id) {
      try {
        const res = await api(`/api/v2/platforms/${encodeURIComponent(w.platform_id)}/works`);
        state.works = res.works || [];
      } catch (_) {}
    }
    populateMixRegionControls(w);
    renderGameSettingsReleases(w);
    $("game-settings-modal").classList.remove("hidden");
  }

  function renderGameSettingsReleases(w, filterText = "") {
    const box = $("gs-releases-manage");
    if (!box || !w) return;
    const releases = w.releases || [];
    const relItemsHtml = releases.map((r) => {
      const tags = [
        r.disc_label || "",
        (r.region || "").toUpperCase(),
        fmtBytes(r.file_size || 0),
        r.crc32 ? `CRC ${r.crc32}` : "",
      ].filter(Boolean).join(" · ");
      return `
        <div class="gs-release-item">
          <div class="gs-release-info">
            <div class="gs-release-name">${escHtml(r.file_name || r.rel_path || r.id)}</div>
            <div class="muted">${escHtml(tags || "-")}</div>
          </div>
          ${releases.length > 1
            ? `<button class="btn btn-sm btn-ghost btn-gs-split" data-rid="${escHtml(r.id)}" type="button">拆出为独立作品</button>`
            : `<span class="tag">唯一版本</span>`}
        </div>
      `;
    }).join("");

    const kw = String(filterText || "").trim().toLowerCase();
    const candidates = (state.works || []).filter((item) => {
      if (!item || item.platform_id !== w.platform_id || item.work_key === w.work_key) return false;
      if (!kw) return true;
      const hay = `${displayTitle(item)} ${item.title_en || ""} ${item.title_jp || ""} ${(item.releases || []).map((x) => x.file_name || "").join(" ")}`.toLowerCase();
      return hay.includes(kw);
    });
    const mergeOpts = candidates.length
      ? candidates.slice(0, 200).map((item) => {
        const cnt = (item.releases || []).length;
        return `<option value="${escHtml(item.work_key)}">${escHtml(displayTitle(item))} (${cnt} 文件)</option>`;
      }).join("")
      : `<option value="">当前平台无其他可合并作品</option>`;

    box.innerHTML = `
      ${relItemsHtml || '<div class="muted">暂无关联文件</div>'}
      <div class="gs-merge-row">
        <input id="gs-merge-filter" class="input" type="search" value="${escHtml(filterText)}" placeholder="筛选同平台作品..." style="max-width:180px;" />
        <select id="gs-merge-select" class="select">${mergeOpts}</select>
        <button id="btn-gs-merge" class="btn btn-sm btn-primary" type="button" ${candidates.length ? "" : "disabled"}>🔗 合并到当前作品</button>
        <span id="gs-merge-msg" class="muted"></span>
      </div>
    `;
    box.querySelectorAll(".btn-gs-split").forEach((btn) => {
      btn.onclick = () => splitRelease(btn.dataset.rid);
    });
    const filterInput = $("gs-merge-filter");
    if (filterInput) {
      filterInput.oninput = () => {
        const val = filterInput.value;
        renderGameSettingsReleases(state.detailWork, val);
        const nextInput = $("gs-merge-filter");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(val.length, val.length);
        }
      };
    }
    const mergeBtn = $("btn-gs-merge");
    if (mergeBtn) mergeBtn.onclick = mergeWorkIntoDetail;
  }

  async function mergeWorkIntoDetail() {
    if (!state.detailWork) return;
    const sel = $("gs-merge-select");
    const sourceKey = sel ? sel.value : "";
    if (!sourceKey) return;
    if (!confirm("确定将所选作品的所有入口文件合并到当前作品中吗？")) return;
    const msg = $("gs-merge-msg");
    if (msg) msg.textContent = "正在合并...";
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/bind`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", source_work_key: sourceKey }),
      });
      state.cacheBust = Date.now();
      await fetchPlatformWorks();
      await openDetail(res.merged_work_key || res.bound_work_key || state.detailWork.work_key);
      if ($("gs-merge-msg")) {
        $("gs-merge-msg").textContent = `已合并 ${res.merged_count || 0} 个入口文件`;
      }
    } catch (err) {
      if (msg) msg.textContent = `合并失败: ${err.message}`;
    }
  }

  const ASSET_TYPE_LABELS = {
    box2dfront: "2D 封面",
    box3d: "3D 盒装",
    box2dside: "侧封",
    box2dback: "封底",
    support: "卡带/光盘",
    wheel: "标题 Logo",
    screenshottitle: "标题画面",
    screenshot: "实机截图",
    fanart: "同人背景",
    manual: "说明书 PDF",
    video: "演示视频 MP4",
  };
  const ASSET_EXTRA_SS_SYSTEMS = [
    ["fds", "FDS 磁碟机 (#106)"],
    ["gw", "Game & Watch (#52)"],
    ["satellaview", "Satellaview (#107)"],
  ];
  const assetModalState = {
    targetRegion: "jp",
    onlyMissing: false,
    selectedType: "wheel",
    actionMode: "borrow",
    borrowSrc: "ss",
    borrowSeq: 0,
  };

  function openAssetUploadModal() {
    const w = state.detailWork;
    if (!w) return;
    if (!w.ss_game_id) {
      alert("请先绑定或刮削 ScreenScraper ID 后再管理/借用媒体资产");
      return;
    }
    const rawGalReg = ($("gallery-filter-region")?.value || "").trim().toLowerCase();
    const defReg = String(w.default_region || "wor").toLowerCase();
    const galReg = rawGalReg === "__jp_asia__" ? (isJpOrAsiaRegion(defReg) ? defReg : "jp") : rawGalReg;
    assetModalState.targetRegion = galReg || defReg || "wor";
    assetModalState.onlyMissing = false;
    $("asset-only-missing").checked = false;
    $("asset-upload-msg").textContent = "";
    $("asset-upload-file").value = "";
    if ($("asset-append-mode")) $("asset-append-mode").checked = false;
    $("asset-modal-title").textContent = `上传 / 替换与借用媒体资产 · ${displayTitle(w)}`;

    // 初始化类型下拉与关键词
    const typeSel = $("borrow-filter-type");
    typeSel.innerHTML = GALLERY_TYPE_ORDER.map((t) => `<option value="${t}">${escHtml(ASSET_TYPE_LABELS[t] || t)} (${t})</option>`).join("");
    const inv = (w.ss_metadata?.media_inventory || []).filter((it) => it.downloaded);
    const curSet = new Set(inv.filter((it) => String(it.region || "wor").toLowerCase() === assetModalState.targetRegion).map((it) => it.type));
    const firstMissing = GALLERY_TYPE_ORDER.find((t) => !curSet.has(t));
    assetModalState.selectedType = (!curSet.has("wheel") ? "wheel" : firstMissing) || GALLERY_TYPE_ORDER[0];
    assetModalState.actionMode = "borrow";
    assetModalState.borrowSrc = "ss";

    $("borrow-query-input").value = w.title_en || w.title_jp || w.title_zh || "";
    $("borrow-ssid-input").value = "";
    $("borrow-filter-type").value = assetModalState.selectedType;
    $("borrow-filter-region").value = assetModalState.targetRegion;
    $("borrow-include-variants").checked = false;
    $("borrow-results-grid").innerHTML = "";
    $("borrow-results-status").textContent = "可选择筛选条件后点击「🔍 搜索素材」，或切换「本作品其他区域 / 本地馆藏」。";

    syncAssetActionModeUI();
    syncBorrowSourceUI();
    renderAssetModalGrid();
    $("asset-upload-modal").classList.remove("hidden");
  }

  function syncAssetActionModeUI() {
    const mode = assetModalState.actionMode;
    document.querySelectorAll(".asset-mode-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === mode);
    });
    $("asset-pane-borrow").classList.toggle("hidden", mode !== "borrow");
    $("asset-pane-upload").classList.toggle("hidden", mode !== "upload");
  }

  function syncBorrowSourceUI() {
    const src = assetModalState.borrowSrc;
    document.querySelectorAll(".borrow-src-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.src === src);
    });
    const mtype = $("borrow-filter-type").value || assetModalState.selectedType || "wheel";
    $("borrow-platform-wrap").classList.toggle("hidden", src === "self");
    $("borrow-query-wrap").classList.toggle("hidden", src === "self");
    $("borrow-ssid-wrap").classList.toggle("hidden", src !== "ss");
    $("borrow-variants-wrap").classList.toggle("hidden", !((src === "ss" || src === "self") && mtype === "wheel"));
    $("btn-borrow-search").classList.toggle("hidden", src === "self");

    const platSel = $("borrow-filter-platform");
    const prevPlat = platSel.value;
    const allPlats = state.allPlatforms?.length ? state.allPlatforms : (state.platforms || []);
    if (src === "ss") {
      const extraOpts = ASSET_EXTRA_SS_SYSTEMS.map(([val, lbl]) => `<option value="${val}">${escHtml(lbl)}</option>`).join("");
      const catOpts = allPlats
        .filter((p) => p.ss_id)
        .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.short || p.id)} · ${escHtml(p.name)} (#${p.ss_id})</option>`)
        .join("");
      platSel.innerHTML = `<option value="related">✨ 智能关联平台 (推荐)</option>${extraOpts}${catOpts}`;
      if ([...platSel.options].some((o) => o.value === prevPlat)) {
        platSel.value = prevPlat;
      } else {
        platSel.value = state.detailWork?.platform_id === "famicom" ? "fds" : "related";
      }
    } else if (src === "local") {
      const catOpts = allPlats
        .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.short || p.id)} · ${escHtml(p.name)}</option>`)
        .join("");
      platSel.innerHTML = `<option value="">全部本地平台</option>${catOpts}`;
      if ([...platSel.options].some((o) => o.value === prevPlat)) {
        platSel.value = prevPlat;
      }
    }
    if (src === "self") {
      runBorrowSearch();
    }
  }

  function renderAssetModalGrid() {
    const w = state.detailWork;
    if (!w) return;
    const inv = (w.ss_metadata?.media_inventory || []).filter((it) => it.downloaded);
    const targetReg = assetModalState.targetRegion || "wor";

    const regCounts = new Map();
    inv.forEach((it) => {
      const r = String(it.region || "wor").toLowerCase();
      if (!regCounts.has(r)) regCounts.set(r, new Set());
      if (GALLERY_TYPE_ORDER.includes(it.type)) regCounts.get(r).add(it.type);
    });
    const allRegs = Array.from(new Set([...GALLERY_REGION_ORDER, ...regCounts.keys(), targetReg])).filter(Boolean);
    $("asset-region-tabs").innerHTML = allRegs.map((r) => {
      const cnt = regCounts.get(r)?.size || 0;
      const cls = `asset-reg-btn${cnt > 0 ? " has-data" : ""}${r === targetReg ? " active" : ""}`;
      return `<button class="${cls}" type="button" data-reg="${escHtml(r)}">${escHtml(regionDisplayLabel(r))}${cnt ? ` (${cnt})` : ""}</button>`;
    }).join("");
    $("asset-region-tabs").querySelectorAll(".asset-reg-btn").forEach((btn) => {
      btn.onclick = () => {
        assetModalState.targetRegion = btn.dataset.reg;
        if (assetModalState.borrowSrc !== "self") {
          $("borrow-filter-region").value = assetModalState.targetRegion;
        }
        renderAssetModalGrid();
        if (assetModalState.borrowSrc === "self") runBorrowSearch();
      };
    });

    const slotsByType = new Map();
    const worSharedByType = new Map();
    inv.forEach((it) => {
      const r = String(it.region || "wor").toLowerCase();
      if (r === targetReg) {
        if (!slotsByType.has(it.type)) slotsByType.set(it.type, []);
        slotsByType.get(it.type).push(it);
      }
      if (r === "wor" && !worSharedByType.has(it.type)) {
        worSharedByType.set(it.type, it);
      }
    });
    const slotByType = new Map([...slotsByType].map(([type, items]) => [type, items[0]]));

    const readyCount = GALLERY_TYPE_ORDER.filter((t) => slotByType.has(t)).length;
    const typesToShow = assetModalState.onlyMissing
      ? GALLERY_TYPE_ORDER.filter((t) => !slotByType.has(t))
      : GALLERY_TYPE_ORDER;

    const gridWrap = $("asset-slot-grid");
    gridWrap.innerHTML = "";
    const sec = document.createElement("div");
    sec.className = "media-group-section";
    sec.innerHTML = `
      <div class="media-group-bar">
        <span class="media-group-key">区域:</span>
        <span class="media-group-val">${escHtml(targetReg)}</span>
        <span class="media-group-count">已就绪 ${readyCount} / ${GALLERY_TYPE_ORDER.length} 项（点击任意框体上传或借用）</span>
      </div>
      <div class="media-group-grid"></div>
    `;
    const grid = sec.querySelector(".media-group-grid");
    if (!typesToShow.length) {
      grid.innerHTML = `<div class="muted" style="grid-column:1/-1;padding:12px;">当前区域全部 ${GALLERY_TYPE_ORDER.length} 类媒体均已齐备。</div>`;
    } else {
      typesToShow.forEach((mtype) => {
        const items = slotsByType.get(mtype) || [];
        const it = items[0] || null;
        const isSelected = assetModalState.selectedType === mtype;
        const card = document.createElement("div");
        card.className = `gallery-card asset-slot-card${items.length ? "" : " is-empty"}${isSelected ? " active" : ""}`;
        const labelCn = ASSET_TYPE_LABELS[mtype] || mtype;
        if (items.length) {
          const thumbs = items.map((item) => {
            const rawUrl = item.url || `/media/${w.platform_id}/${w.ss_game_id}/${item.filename}`;
            const sep = rawUrl.includes("?") ? "&" : "?";
            const u = withTokenParam(state.cacheBust ? `${rawUrl}${sep}v=${state.cacheBust}` : rawUrl);
            if (item.format === "mp4" || item.type === "video") {
              return `<div class="asset-slot-thumb"><video src="${u}" muted preload="metadata"></video></div>`;
            }
            if (item.format === "pdf" || item.type === "manual") {
              return `<div class="asset-slot-thumb" style="display:flex;align-items:center;justify-content:center;color:var(--accent-2);font-size:11px;">📄 PDF</div>`;
            }
            return `<div class="asset-slot-thumb"><img src="${u}" alt="${escHtml(item.filename || mtype)}" loading="lazy" /></div>`;
          }).join("");
          const dim = it.width && it.height ? `${it.width}×${it.height}` : "";
          const borrowSources = [...new Set(items.map((item) => item.borrowed_from).filter(Boolean))];
          const badge = items.length > 1
            ? ` <span class="tag ok">${items.length} 项</span>`
            : (it.borrowed_from ? ` <span class="tag ok" title="借用来源：${escHtml(it.borrowed_from)}">借用</span>` : (it.custom ? ` <span class="tag ok">自定义</span>` : ""));
          const borrowSub = borrowSources.length
            ? `<div class="gallery-caption-sub gallery-borrow-src" title="${escHtml(borrowSources.join("、"))}">来源: ${escHtml(borrowSources.join("、"))}</div>`
            : "";
          card.innerHTML = `
            <div class="gallery-thumb-box asset-slot-multi">${thumbs}</div>
            <div class="gallery-caption">${escHtml(mtype)}${badge}<div class="gallery-caption-sub">${escHtml(labelCn)}${dim ? ` · ${escHtml(dim)}` : ""}</div>${borrowSub}</div>
          `;
        } else {
          const worHint = targetReg !== "wor" && ["fanart", "video", "screenshot", "screenshottitle"].includes(mtype) && worSharedByType.has(mtype)
            ? "（wor 已有共享）"
            : "";
          card.innerHTML = `
            <div class="gallery-thumb-box">
              <div class="asset-empty-placeholder">
                <div class="asset-empty-title">无数据</div>
                <div class="asset-empty-sub">点击上传 / 借用${escHtml(worHint)}</div>
              </div>
            </div>
            <div class="gallery-caption">${escHtml(mtype)} <span class="tag">缺失</span><div class="gallery-caption-sub">${escHtml(labelCn)}</div></div>
          `;
        }
        card.onclick = () => {
          assetModalState.selectedType = mtype;
          $("borrow-filter-type").value = mtype;
          syncBorrowSourceUI();
          renderAssetModalGrid();
          $("asset-slot-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        };
        grid.appendChild(card);
      });
    }
    gridWrap.appendChild(sec);

    // 更新底部槽位操作栏状态
    const selType = assetModalState.selectedType;
    const selLabel = ASSET_TYPE_LABELS[selType] || selType;
    const curItems = slotsByType.get(selType) || [];
    const curItem = curItems[0] || null;
    $("asset-slot-title").textContent = `当前槽位：${selLabel} (${selType}) · 区域 ${targetReg.toUpperCase()}`;
    $("asset-slot-status").textContent = curItems.length
      ? `已有 ${curItems.length} 个文件：${curItems.map((item) => item.filename).join("、")}`
      : "当前槽位无数据，可从下方借用或上传本地文件";
    const appendWrap = $("asset-append-wrap");
    const appendChk = $("asset-append-mode");
    const canAppend = !["video", "manual"].includes(selType);
    if (appendWrap) appendWrap.classList.toggle("hidden", !canAppend);
    if (!canAppend && appendChk) appendChk.checked = false;
    const fileInput = $("asset-upload-file");
    if (selType === "video") fileInput.accept = "video/mp4,video/webm,.mp4,.webm";
    else if (selType === "manual") fileInput.accept = "application/pdf,.pdf";
    else fileInput.accept = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";
  }

  async function runBorrowSearch() {
    const w = state.detailWork;
    if (!w) return;
    const src = assetModalState.borrowSrc;
    const mtype = $("borrow-filter-type").value || assetModalState.selectedType || "wheel";
    const reg = $("borrow-filter-region").value;
    const plat = $("borrow-filter-platform").value;
    const q = $("borrow-query-input").value.trim();
    const ssid = $("borrow-ssid-input").value.trim();
    const incVars = $("borrow-include-variants").checked ? "1" : "0";
    const statusEl = $("borrow-results-status");
    const gridEl = $("borrow-results-grid");
    const seq = ++assetModalState.borrowSeq;

    if (src === "self") {
      statusEl.textContent = "正在检索本作品其他区域素材（含已下载与 ScreenScraper 未下载）...";
      gridEl.innerHTML = "";
      try {
        const qs = new URLSearchParams({
          media_type: mtype,
          region: reg,
          exclude_region: assetModalState.targetRegion,
          include_variants: incVars,
        });
        const data = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/assets/self-candidates?${qs.toString()}`);
        if (seq !== assetModalState.borrowSeq) return;
        const list = data.items || [];
        statusEl.textContent = list.length
          ? `本作品其他区域共找到 ${list.length} 项 ${mtype} 素材（含未下载的 SS 区域，点击「⬇ 借用导入」即可直接拉取）`
          : `本作品其他区域暂无可借用的 ${mtype} 素材（可勾选「含 carbon/steel」或切换「🌐 ScreenScraper 跨平台」）`;
        renderBorrowCandidates(list);
      } catch (err) {
        if (seq !== assetModalState.borrowSeq) return;
        statusEl.textContent = `检索失败: ${err.message}`;
        gridEl.innerHTML = "";
      }
      return;
    }

    if (src === "ss" && !q && !ssid) {
      statusEl.textContent = "请输入关键词或 SS ID 后点击搜索";
      gridEl.innerHTML = "";
      return;
    }

    statusEl.textContent = src === "ss" ? "正在跨平台检索 ScreenScraper 素材..." : "正在检索本地媒体库...";
    gridEl.innerHTML = "";
    try {
      let data;
      if (src === "ss") {
        const qs = new URLSearchParams({
          platform: plat || "related",
          source_platform: w.platform_id,
          q,
          ss_game_id: ssid,
          media_type: mtype,
          region: reg,
          include_variants: incVars,
        });
        data = await api(`/api/v2/ss/borrow/search?${qs.toString()}`);
      } else {
        const qs = new URLSearchParams({
          platform: plat,
          q,
          media_type: mtype,
          region: reg,
          exclude_work_key: w.work_key,
        });
        data = await api(`/api/v2/assets/local-search?${qs.toString()}`);
      }
      if (seq !== assetModalState.borrowSeq) return;
      const items = data.items || [];
      statusEl.textContent = items.length
        ? `共找到 ${items.length} 条可借用素材（点击「借用导入」即写入 ${assetModalState.targetRegion.toUpperCase()} 区 ${assetModalState.selectedType}）`
        : "未找到匹配的素材，可尝试切换来源平台、将区域改为「全部区域」或勾选「含 carbon/steel」后重试。";
      renderBorrowCandidates(items);
    } catch (err) {
      if (seq !== assetModalState.borrowSeq) return;
      statusEl.textContent = `检索失败: ${err.message}`;
      gridEl.innerHTML = "";
    }
  }

  function renderBorrowCandidates(items) {
    const grid = $("borrow-results-grid");
    grid.innerHTML = "";
    items.forEach((it) => {
      const card = document.createElement("div");
      card.className = "borrow-cand-card";
      const sep = String(it.preview_url || "").includes("?") ? "&" : "?";
      const u = it.preview_url
        ? withTokenParam(it.source === "ss" ? it.preview_url : `${it.preview_url}${state.cacheBust ? `${sep}v=${state.cacheBust}` : ""}`)
        : "";
      let previewHtml = `<span class="muted">无预览</span>`;
      if (it.format === "mp4" || it.media_type === "video") {
        previewHtml = u ? `<video src="${u}" muted preload="metadata"></video>` : previewHtml;
      } else if (it.format === "pdf" || it.media_type === "manual") {
        previewHtml = `<span style="color:var(--accent-2);font-size:12px;">📄 PDF</span>`;
      } else if (u) {
        previewHtml = `<img src="${u}" alt="${escHtml(it.game_title || "")}" loading="lazy" />`;
      }
      const sysLabel = it.system_name || it.platform_name || it.platform_id || "";
      const dlTag = it.downloaded === false ? `<span class="tag warn">SS未下载</span>` : "";
      card.innerHTML = `
        <div class="gallery-thumb-box">${previewHtml}</div>
        <div class="borrow-cand-meta"><b>${escHtml(it.game_title || "-")}</b></div>
        <div class="borrow-cand-tags">
          <span class="tag">${escHtml(String(it.region || "wor").toUpperCase())}</span>
          <span class="tag">${escHtml(it.raw_type || it.media_type)}</span>
          ${dlTag}
          ${sysLabel ? `<span class="tag">${escHtml(sysLabel)}</span>` : ""}
        </div>
        <button class="btn btn-sm btn-blue borrow-apply-btn" type="button">⬇ 借用导入</button>
      `;
      card.querySelector(".borrow-apply-btn").onclick = () => applyBorrowCandidate(it, card.querySelector(".borrow-apply-btn"));
      grid.appendChild(card);
    });
  }

  async function applyBorrowCandidate(cand, btnEl) {
    const w = state.detailWork;
    if (!w) return;
    const msg = $("asset-upload-msg");
    const targetType = assetModalState.selectedType;
    const targetReg = assetModalState.targetRegion;
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "导入中...";
    }
    msg.textContent = `正在导入 ${cand.borrowed_from || cand.raw_type} 到 ${targetType} (${targetReg})...`;
    try {
      await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/assets/borrow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: cand.source,
          media_type: targetType,
          target_region: targetReg,
          token: cand.token || "",
          format: cand.format || "png",
          source_work_key: cand.source_work_key || "",
          source_filename: cand.source_filename || cand.filename || "",
          borrowed_from: cand.borrowed_from || "",
          append: Boolean($("asset-append-mode")?.checked),
        }),
      });
      bumpCacheBust();
      await openDetail(w.work_key);
      renderAssetModalGrid();
      msg.textContent = `已${$("asset-append-mode")?.checked ? "追加" : "导入"}到 ${targetType} (${targetReg.toUpperCase()}) 并重置 Miximage`;
    } catch (err) {
      msg.textContent = `借用导入失败: ${err.message}`;
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = "⬇ 借用导入";
      }
    }
  }

  async function uploadCustomAssetForDetail() {
    if (!state.detailWork) return;
    const fileInput = $("asset-upload-file");
    const file = fileInput.files?.[0];
    if (!file) return alert("请先选择要上传的图片/视频/PDF 文件");
    const mtype = assetModalState.selectedType || "box2dfront";
    const reg = assetModalState.targetRegion || "wor";
    const msg = $("asset-upload-msg");
    msg.textContent = "正在上传...";
    try {
      const append = Boolean($("asset-append-mode")?.checked);
      const url = `/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/assets/upload?media_type=${encodeURIComponent(mtype)}&region=${encodeURIComponent(reg)}&filename=${encodeURIComponent(file.name)}${append ? "&append=1" : ""}`;
      await uploadBinaryFile(url, file, (loaded, total) => {
        const pct = Math.round((loaded / Math.max(1, total)) * 100);
        msg.textContent = `上传中 ${pct}%`;
      });
      fileInput.value = "";
      bumpCacheBust();
      await openDetail(state.detailWork.work_key);
      renderAssetModalGrid();
      $("asset-upload-msg").textContent = `已${append ? "追加" : "上传替换"} ${mtype} (${reg.toUpperCase()}) 并重置 Miximage`;
    } catch (err) {
      msg.textContent = `上传失败: ${err.message}`;
    }
  }

  async function splitRelease(releaseId) {
    if (!state.detailWork) return;
    if (!confirm("确定将该入口文件拆出为独立作品吗？")) return;
    const curKey = state.detailWork.work_key;
    await api(`/api/v2/works/${encodeURIComponent(curKey)}/bind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "split", release_id: releaseId }),
    });
    await fetchPlatformWorks();
    try {
      await openDetail(curKey);
    } catch (_) {
      $("game-settings-modal")?.classList.add("hidden");
      showPage("gamelist");
    }
  }

  async function bindSsid() {
    if (!state.detailWork) return;
    const ssId = $("bind-ssid-input").value.trim();
    if (!ssId) return;
    const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/bind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "bind", ss_game_id: ssId }),
    });
    await openDetail(res.bound_work_key);
    $("detail-status-msg").textContent = "已绑定并重新聚合";
  }

  async function saveOverrides() {
    if (!state.detailWork) return;
    const rawDt = $("edit-release-date").value.trim();
    const payload = {
      title_zh: $("edit-title-zh").value.trim(),
      developer: $("edit-developer").value.trim(),
      release_date: rawDt,
      synopsis: $("edit-synopsis").value.trim(),
    };
    const res = await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/metadata`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    applyUpdatedDetailWork(res.work);
    renderDetail();
    $("detail-status-msg").textContent = "已保存到 metadata.json overrides";
  }

  const SW_MEDIA_OPTIONS = [
    ["box2dfront", "2D封面", true],
    ["box3d", "3D盒装", true],
    ["box2dback", "封底", true],
    ["box2dside", "侧封", true],
    ["wheel", "Logo", true],
    ["support", "卡带/光盘", true],
    ["screenshot", "实机截图", true],
    ["screenshottitle", "标题画面", true],
    ["fanart", "同人背景", true],
    ["manual", "说明书", true],
    ["video", "演示视频", true],
  ];

  async function openSingleWorkScrapeModal(presetSsId = "") {
    if (!state.detailWork) return;
    const w = state.detailWork;
    const firstRel = (w.releases || [])[0] || {};
    $("scrape-work-modal").classList.remove("hidden");
    $("sw-modal-title").textContent = `刮削游戏（ES-DE 模式）· ${displayTitle(w)}`;
    $("sw-rom-hint").textContent = firstRel.file_name
      ? `ROM: ${firstRel.file_name}${firstRel.crc32 ? ` · CRC ${firstRel.crc32.toUpperCase()}` : ""}`
      : `Work: ${w.work_key}`;
    $("sw-query-input").value = w.title_en || firstRel.title_en || w.title_zh || "";
    $("sw-manual-ssid").value = presetSsId || w.ss_game_id || "";
    $("sw-progress-wrap").classList.add("hidden");
    $("sw-progress-bar").style.width = "0%";
    $("sw-progress-pct").textContent = "0%";
    $("sw-progress-logs").innerHTML = "";
    $("sw-status-msg").textContent = "请选择左侧候选游戏或指定 SS ID，调整区域/媒体选项后开始刮削。";
    $("btn-sw-start").disabled = false;
    $("btn-sw-start").textContent = "⚡ 开始刮削所选作品";

    // 初始化媒体多选
    $("sw-media-checks").innerHTML = SW_MEDIA_OPTIONS.map(([val, label, defChecked]) => `
      <label class="toggle-inline">
        <input type="checkbox" class="sw-media-chk" value="${val}" ${defChecked ? "checked" : ""} />
        <span>${label}</span>
      </label>
    `).join("");

    // 加载全局默认区域（默认去掉 EU -> jp / us / wor）
    let defRegs = ["jp", "us", "wor"];
    try {
      const regRes = await api("/api/v2/ss/regions");
      if (Array.isArray(regRes.fetch_regions) && regRes.fetch_regions.length) {
        defRegs = regRes.fetch_regions;
      }
    } catch (_e) {
      // fallback default regions
    }
    const defSet = new Set(defRegs);
    const allRegs = ["wor", "jp", "asi", "us", "eu", "cn", "tw", "hk", "kr", "es", "fr", "de"];
    $("sw-regions-checks").innerHTML = allRegs.map((r) => `
      <label class="toggle-inline">
        <input type="checkbox" class="sw-region-chk" value="${r}" ${defSet.has(r) ? "checked" : ""} />
        <span>${regionDisplayLabel(r)}</span>
      </label>
    `).join("");

    await searchScrapeModalCandidates(true);
  }

  async function searchScrapeModalCandidates(probeFp = false) {
    if (!state.detailWork) return;
    const w = state.detailWork;
    const q = $("sw-query-input").value.trim();
    const listEl = $("sw-candidates-list");
    const cntEl = $("sw-cand-count");
    listEl.innerHTML = `<div class="muted" style="padding:14px;">正在从 ScreenScraper 搜索候选游戏...</div>`;
    cntEl.textContent = "";
    try {
      const url = `/api/v2/ss/search?platform=${encodeURIComponent(w.platform_id)}&q=${encodeURIComponent(q)}&work_key=${encodeURIComponent(w.work_key)}&probe=${probeFp ? "1" : "0"}`;
      const data = await api(url);
      const list = data.results || [];
      cntEl.textContent = `共 ${list.length} 个候选`;
      if (!list.length) {
        listEl.innerHTML = `<div class="muted" style="padding:14px;">未搜到候选，可缩短上方英文关键词后重试，或直接填写右侧 SS ID。</div>`;
        return;
      }
      listEl.innerHTML = "";
      const curManual = $("sw-manual-ssid").value.trim();
      let selectedId = curManual;
      if (!selectedId && list[0]?.fingerprint_match) {
        selectedId = list[0].ss_game_id;
        $("sw-manual-ssid").value = selectedId;
      }

      list.forEach((it) => {
        const card = document.createElement("div");
        const isSel = selectedId && selectedId === it.ss_game_id;
        card.className = `sw-cand-card ${isSel ? "active" : ""}`;
        card.dataset.ssid = it.ss_game_id;
        const thumbHtml = it.thumb_url
          ? `<img class="sw-cand-thumb" src="${withTokenParam(it.thumb_url)}" alt="${escHtml(it.title)}" loading="lazy" />`
          : `<div class="sw-cand-no-thumb">无封面</div>`;
        const badges = [
          it.fingerprint_match ? `<span class="tag ok">指纹精确匹配</span>` : "",
          `<span class="tag">SS:${escHtml(it.ss_game_id)}</span>`,
          it.media_count ? `<span class="tag">${it.media_count} 素材</span>` : "",
        ].filter(Boolean).join(" ");
        const subMeta = [it.title_jp, it.title_us, it.year, it.developer, it.rating ? `评分 ${it.rating}/20` : ""].filter(Boolean).join(" · ");
        card.innerHTML = `
          ${thumbHtml}
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <b>${escHtml(it.title)}</b>
              ${badges}
            </div>
            <div class="muted" style="font-size:11px;margin-top:2px;">${escHtml(subMeta || "-")}</div>
            ${it.synopsis ? `<div class="sw-cand-syn">${escHtml(it.synopsis)}</div>` : ""}
          </div>
        `;
        card.onclick = () => {
          $("sw-manual-ssid").value = it.ss_game_id;
          listEl.querySelectorAll(".sw-cand-card").forEach((el) => el.classList.toggle("active", el.dataset.ssid === it.ss_game_id));
        };
        listEl.appendChild(card);
      });
    } catch (err) {
      listEl.innerHTML = `<div class="muted" style="padding:14px;">搜索失败：${escHtml(err.message)}</div>`;
    }
  }

  async function runSingleWorkScrapeFromModal() {
    if (!state.detailWork) return;
    const regions = Array.from(document.querySelectorAll(".sw-region-chk:checked")).map((el) => el.value);
    const mediaTypes = Array.from(document.querySelectorAll(".sw-media-chk:checked")).map((el) => el.value);
    if (!regions.length) return alert("请至少勾选 1 个抓取区域");

    await executeTrackedSingleWorkScrape({
      ssGameId: $("sw-manual-ssid").value.trim(),
      regions,
      mediaTypes,
      overwrite: $("sw-overwrite").checked,
      buildMiximage: $("sw-build-mix").checked,
      inModal: true,
    });
  }

  async function executeTrackedSingleWorkScrape({
    ssGameId = "",
    regions = null,
    mediaTypes = null,
    overwrite = false,
    buildMiximage = true,
    inModal = false,
  } = {}) {
    if (!state.detailWork) return;
    const w = state.detailWork;
    const modalBtn = $("btn-sw-start");
    const detailBtn = $("btn-scrape-work");
    const gsScrapeBtn = $("btn-gs-scrape");
    const wrap = $("sw-progress-wrap");
    const bar = $("sw-progress-bar");
    const pctEl = $("sw-progress-pct");
    const lblEl = $("sw-progress-label");
    const logsEl = $("sw-progress-logs");
    const msgEl = $("sw-status-msg");

    if (inModal) {
      modalBtn.disabled = true;
      modalBtn.textContent = "刮削进行中...";
      wrap.classList.remove("hidden");
      bar.style.width = "2%";
      pctEl.textContent = "2%";
      lblEl.textContent = "正在提交刮削任务...";
      logsEl.innerHTML = "";
      msgEl.textContent = "正在通过 ScreenScraper 刮削并下载所选媒体...";
    }
    if (detailBtn) {
      detailBtn.disabled = true;
      detailBtn.textContent = "刮削中...";
    }
    if (gsScrapeBtn) {
      gsScrapeBtn.disabled = true;
      gsScrapeBtn.textContent = "刮削中...";
    }
    $("detail-status-msg").textContent = "正在执行带进度的单游戏刮削...";

    try {
      const payload = {
        async: true,
        overwrite: Boolean(overwrite),
        build_miximage: Boolean(buildMiximage),
      };
      if (ssGameId) payload.ss_game_id = String(ssGameId);
      if (regions) payload.regions = regions;
      if (mediaTypes) payload.media_types = mediaTypes;

      const startRes = await api(`/api/v2/works/${encodeURIComponent(w.work_key)}/scrape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const finalJob = await runTrackedJob(startRes.job.job_id, (st) => {
        if (!inModal) return;
        const total = Math.max(1, Number(st.total || 100));
        const cur = Math.min(total, Number(st.current || 0));
        const pct = Math.round((cur / total) * 100);
        bar.style.width = `${pct}%`;
        pctEl.textContent = `${pct}%`;
        lblEl.textContent = formatJobText(st);
        const logs = Array.isArray(st.logs) ? st.logs : [];
        if (logs.length) {
          logsEl.innerHTML = logs.map((line) => `<div>• ${escHtml(line)}</div>`).join("");
          logsEl.scrollTop = logsEl.scrollHeight;
        }
      }, { kind: "scrape_work", workKey: w.work_key, title: displayTitle(w), page: "detail" });

      const res = finalJob.result || {};
      state.cacheBust = Date.now();
      await openDetail(res.work_key || w.work_key);
      await loadHealth();
      if (state.detailWork?.platform_id) {
        const platform = findPlatformById(state.detailWork.platform_id);
        if (platform) state.currentPlatform = platform;
        await fetchPlatformWorks();
      }
      const okText = `刮削完成！SS #${res.ss_game_id}（新增/更新媒体 ${res.downloaded_files ?? 0} 项，耗时 ${res.elapsed_sec ?? "-"}s）`;
      $("detail-status-msg").textContent = okText;
      if (inModal) {
        bar.style.width = "100%";
        pctEl.textContent = "100%";
        lblEl.textContent = okText;
        msgEl.textContent = okText;
        setTimeout(() => {
          $("scrape-work-modal")?.classList.add("hidden");
        }, 500);
      }
    } catch (err) {
      $("detail-status-msg").textContent = `刮削失败: ${err.message}`;
      if (inModal) {
        lblEl.textContent = `刮削失败: ${err.message}`;
        msgEl.textContent = `刮削失败: ${err.message}`;
      }
    } finally {
      if (detailBtn) {
        detailBtn.disabled = false;
        detailBtn.textContent = "⚡ 刮削此游戏 (SS)";
      }
      if (gsScrapeBtn) {
        gsScrapeBtn.disabled = false;
        const hasMeta = Boolean(state.detailWork?.ss_game_id && state.detailWork?.ss_metadata);
        gsScrapeBtn.textContent = hasMeta ? "⚡ 刮削 / 重抓此游戏 (SS)" : "⚡ 刮削此游戏 (SS)";
      }
      if (inModal) {
        modalBtn.disabled = false;
        modalBtn.textContent = "⚡ 重新刮削所选作品";
      }
    }
  }

  async function scrapeSingleWork(manualSsId = "") {
    if (!state.detailWork) return;
    if (manualSsId) {
      await executeTrackedSingleWorkScrape({ ssGameId: manualSsId, inModal: false });
    } else {
      await openSingleWorkScrapeModal("");
    }
  }

  async function searchSsCandidates() {
    if (!state.detailWork) return;
    const q = $("ss-search-input").value.trim();
    if (!q) return;
    const box = $("ss-search-results");
    box.classList.remove("hidden");
    box.innerHTML = `<div class="muted">正在搜索 ScreenScraper...</div>`;
    try {
      const data = await api(`/api/v2/ss/search?platform=${encodeURIComponent(state.detailWork.platform_id)}&q=${encodeURIComponent(q)}`);
      const list = data.results || [];
      if (!list.length) {
        box.innerHTML = `<div class="muted">未搜到候选，可尝试缩短英文关键字（如去掉副标题）。</div>`;
        return;
      }
      box.innerHTML = "";
      list.forEach((it) => {
        const row = document.createElement("div");
        row.className = "ss-cand-row";
        row.innerHTML = `
          <div>
            <div><b>${escHtml(it.title)}</b> <span class="tag">SS:${escHtml(it.ss_game_id)}</span></div>
            <div class="muted">${escHtml([it.title_jp, it.title_us, it.year, it.developer].filter(Boolean).join(" · "))}</div>
          </div>
          <button class="btn btn-sm btn-accent" type="button">绑定并刮削</button>
        `;
        row.querySelector("button").onclick = () => scrapeSingleWork(it.ss_game_id);
        box.appendChild(row);
      });
    } catch (err) {
      box.innerHTML = `<div class="muted">搜索失败: ${escHtml(err.message)}</div>`;
    }
  }

  function mediaLabel(filename) {
    let s = String(filename || "").trim();
    if (!s) return "";
    s = s.replace(/\.[a-z0-9]+$/i, "");
    s = s.replace(/_(jp|us|eu|wor|de|fr|es|it|br|au|ca|cn|chs|cht|kr|tw|hk|asi|eur|ss)(?:_[a-z0-9]+)?$/i, "");
    return s || filename;
  }

  function formatJobText(st) {
    const kind = st?.kind || state.activeJob?.kind || "";
    const title = String(st?.title || "").trim();
    const stage = String(st?.stage || "").trim();
    const file = st?.filename ? mediaLabel(st.filename) : "";
    const fileTotal = Number(st?.file_total || 0);
    const fileCur = Number(st?.file_current || 0);
    const total = Number(st?.total || 0);
    const cur = Number(st?.current || 0);
    let count = "";
    if (fileTotal > 0) count = `（${fileCur}/${fileTotal}）`;
    else if (total > 1 && total !== 100) count = `（${cur}/${total}）`;
    else if (total === 100) count = `（${Math.round((cur / Math.max(1, total)) * 100)}%）`;
    const prefix = st?.state === "done"
      ? "已完成"
      : st?.state === "cancelled"
        ? "已停止"
        : st?.state === "error"
          ? "失败"
          : kind === "rebuild_miximages"
            ? "正在重建"
            : kind === "scan"
              ? "正在扫描"
              : ["fill", "fill_quick", "fill_full"].includes(st?.mode)
                ? "正在补全"
                : "正在刮削";
    if (title) {
      const detail = [stage, file].filter(Boolean).join(" · ");
      return `${prefix} ${title}${detail ? ` · ${detail}` : ""}${count}`;
    }
    return `${st?.label || "处理中..."}${count}`;
  }

  function updateMixInlineJobProgress(st) {
    const box = $("mix-job-inline");
    if (!box) return;
    const jobKind = st?.kind || state.activeJob?.kind || "";
    if (!st || jobKind !== "rebuild_miximages") {
      box.classList.add("hidden");
      return;
    }
    const { cur, total, pct } = jobProgress(st);
    box.classList.remove("hidden");
    if ($("mix-job-text")) $("mix-job-text").textContent = formatJobText(st);
    if ($("mix-job-pct")) $("mix-job-pct").textContent = `${cur} / ${total} (${pct}%)`;
    if ($("mix-job-bar")) $("mix-job-bar").style.width = `${st.state === "done" ? 100 : st.state === "cancelled" ? 0 : pct}%`;
    const logs = Array.isArray(st.logs) ? st.logs : [];
    const lastLog = logs.length ? logs[logs.length - 1] : (st.label || "");
    if ($("mix-job-log")) $("mix-job-log").textContent = lastLog || "";
    const stopBtn = $("btn-mix-job-stop");
    if (stopBtn) stopBtn.classList.toggle("hidden", st.state !== "running");
  }

  function jobProgress(st) {
    const total = Math.max(1, Number(st?.total || 1));
    const cur = Math.min(total, Number(st?.current || 0));
    return { cur, total, pct: Math.round((cur / total) * 100) };
  }

  function updateJobBanner(st) {
    const banner = $("job-banner");
    if (!banner || !st) return;
    banner.classList.remove("hidden");
    $("job-banner-text").textContent = formatJobText(st);
    const { cur, total, pct } = jobProgress(st);
    $("job-banner-pct").textContent = `${cur} / ${total} (${pct}%)`;
    $("job-banner-bar").style.width = `${pct}%`;
    updateMixInlineJobProgress(st);
  }

  function jobModeLabel(mode) {
    return {
      configured: "按设定刮削",
      quick: "快速刮削",
      full: "全量刮削",
      fill: "补全快速刮削缺失",
      fill_quick: "补全快速刮削缺失",
      fill_full: "补全全量刮削缺失",
    }[mode] || "刮削";
  }

  function jobOriginText(meta) {
    if (!meta) return "";
    if (meta.kind === "scrape_global") {
      const globalLabels = {
        configured: "按设定刮削",
        quick: "快速刮削",
        fill: "补全快速刮削缺失",
        fill_quick: "补全快速刮削缺失",
        fill_full: "补全全量刮削缺失",
      };
      return `全部平台 · ${globalLabels[meta.mode] || "刮削"}`;
    }
    if (meta.kind === "scrape_platform") {
      return `平台：${meta.title || meta.platformId || "-"} · ${jobModeLabel(meta.mode)}`;
    }
    if (meta.kind === "scrape_work") return `作品：${meta.title || meta.workKey || "-"}`;
    if (meta.kind === "scan") return `扫描：${meta.platformId || "全部平台"}`;
    if (meta.kind === "rebuild_miximages") {
      return meta.platformId ? `平台：${meta.platformId.toUpperCase()} · Miximage 重建` : "全部平台 · Miximage 重建";
    }
    return meta.label || "任务";
  }

  function jobReturnLabel(meta) {
    if (meta?.kind === "rebuild_miximages") return "返回 Miximage 工作室";
    if (meta?.kind === "scrape_work" && meta.workKey) return "返回详情页";
    if (meta?.kind === "scrape_global") return "返回设置";
    if (meta?.kind === "scrape_platform") return "返回列表页";
    return "返回当前页";
  }

  function updateJobSteps(stage, jobState, kind = "") {
    const s = String(stage || "");
    let active = 0;
    if (kind === "rebuild_miximages") {
      if (/校验|准备/.test(s)) active = 1;
      else if (/合成|重建|渲染/.test(s)) active = 2;
      else if (/完成/.test(s)) active = 3;
    } else {
      if (/下载/.test(s)) active = 1;
      else if (/写入|整理|合成|重建/.test(s)) active = 2;
      else if (/完成/.test(s)) active = 3;
    }
    document.querySelectorAll("#job-status-steps .job-step").forEach((el, idx) => {
      el.classList.toggle("done", jobState === "done" || idx < active);
      el.classList.toggle("active", jobState !== "done" && idx === active);
      el.classList.toggle("error", jobState === "error" && idx === active);
    });
  }

  function updateJobStatusModal(st) {
    const modal = $("job-status-modal");
    if (!modal || modal.classList.contains("hidden") || !st) return;
    const kind = st.kind || state.activeJob?.kind || "";
    const { cur, total, pct } = jobProgress(st);
    $("job-status-text").textContent = formatJobText(st);
    $("job-status-bar").style.width = `${pct}%`;
    $("job-status-pct").textContent = `${cur} / ${total} (${pct}%)`;
    const ring = $("job-status-ring");
    if (ring) ring.style.setProperty("--job-pct", String(pct));
    $("job-status-ring-pct").textContent = `${pct}%`;
    $("job-status-current-title").textContent = st.title || "—";
    $("job-status-current-title").title = st.title || "";
    $("job-status-stage").textContent = st.stage || st.label || "—";
    $("job-status-matched").textContent = Number(st.matched || 0).toLocaleString();
    const fileTotal = Number(st.file_total || 0);
    const fileCur = Number(st.file_current || 0);
    const fileLabel = st.filename ? mediaLabel(st.filename) : "";
    const fileText = fileTotal > 0
      ? `${fileLabel || "媒体"} · ${fileCur}/${fileTotal}`
      : st.filename
        ? mediaLabel(st.filename)
        : "—";
    $("job-status-file").textContent = fileText;
    $("job-status-file").title = st.filename || "";
    const jobState = st.state === "done" ? "done" : st.state === "error" ? "error" : "running";
    const stateEl = $("job-status-state");
    if (stateEl) {
      stateEl.className = `job-state-badge ${jobState}`;
      stateEl.textContent = jobState === "done" ? "已完成" : jobState === "error" ? "失败" : st.state === "cancelled" ? "已停止" : "运行中";
    }
    updateJobSteps(st.stage, jobState, kind);
    const logs = Array.isArray(st.logs) ? st.logs : [];
    const logsEl = $("job-status-logs");
    if (logs.length) {
      logsEl.innerHTML = logs.map((line) => `<div>• ${escHtml(line)}</div>`).join("");
      logsEl.scrollTop = logsEl.scrollHeight;
    } else {
      logsEl.innerHTML = "";
    }
  }

  function openJobStatusModal() {
    const job = state.activeJob;
    if (!job) {
      alert("当前没有可查看的任务");
      return;
    }
    const isMix = job.kind === "rebuild_miximages";
    if ($("job-fact-matched-label")) $("job-fact-matched-label").textContent = isMix ? "已合成" : "已匹配";
    const stepLabels = isMix
      ? ["扫描缓存", "校验指纹", "合成渲染", "重建完成"]
      : ["匹配资料", "下载媒体", "整理媒体", "合成完成"];
    stepLabels.forEach((txt, i) => {
      const el = $(`job-step-${i}-text`);
      if (el) el.textContent = txt;
    });
    const modal = $("job-status-modal");
    modal.classList.remove("hidden");
    $("job-status-title").textContent = job.kind === "scrape_platform"
      ? "平台刮削任务"
      : job.kind === "scrape_global"
        ? "全局刮削任务"
        : job.kind === "scrape_work"
          ? "游戏刮削任务"
          : isMix
            ? "Miximage 重建任务"
            : "任务进度";
    $("job-status-origin").textContent = jobOriginText(job);
    $("btn-job-go-page").textContent = jobReturnLabel(job);
    $("job-status-ring-pct").textContent = "0%";
    $("job-status-ring").style.setProperty("--job-pct", "0");
    $("job-status-current-title").textContent = "—";
    $("job-status-stage").textContent = "—";
    $("job-status-matched").textContent = "0";
    $("job-status-file").textContent = "—";
    $("job-status-state").className = "job-state-badge running";
    $("job-status-state").textContent = "运行中";
    updateJobSteps("", "running", job.kind);
    if (job.status) updateJobStatusModal(job.status);
    else {
      $("job-status-text").textContent = "正在获取任务状态...";
      $("job-status-bar").style.width = "0%";
      $("job-status-pct").textContent = "";
      $("job-status-logs").innerHTML = "";
    }
  }

  function goToJobPage() {
    const meta = state.activeJob || {};
    $("job-status-modal").classList.add("hidden");
    if (meta.kind === "rebuild_miximages") {
      if ($("mix-studio-modal")?.classList.contains("hidden")) openMixStudioModal();
      return;
    }
    if (meta.kind === "scrape_global") {
      return;
    }
    if (meta.kind === "scrape_work" && meta.workKey) {
      openDetail(meta.workKey);
      return;
    }
    if (state.currentPlatform) showPage("gamelist");
    else showPage("systems");
  }

  async function runTrackedJob(jobId, onProgress = null, meta = {}) {
    state.activeJob = { ...meta, jobId, status: null };
    try { localStorage.setItem("rgl_active_job", JSON.stringify({ jobId, meta, ts: Date.now() })); } catch (e) {}
    const banner = $("job-banner");
    banner.classList.remove("hidden");
    $("job-banner-bar").style.width = "0%";
    $("job-banner-pct").textContent = "0%";
    $("job-banner-text").textContent = "正在启动任务...";

    while (true) {
      await new Promise((r) => setTimeout(r, 260));
      const st = (await api(`/api/v2/jobs/${jobId}`)).job;
      state.activeJob.status = st;
      updateJobBanner(st);
      if (onProgress) onProgress(st);
      updateJobStatusModal(st);

      if (st.state === "done") {
        $("job-banner-bar").style.width = "100%";
        $("job-banner-pct").textContent = `${st.current ?? 0} / ${st.total ?? 0} (100%)`;
        $("job-banner-text").textContent = "任务完成";
        clearStoredJob();
        setTimeout(() => {
          if (!state.activeJob || state.activeJob.jobId === jobId) {
            $("job-banner")?.classList.add("hidden");
          }
        }, 2500);
        return st;
      }
      if (st.state === "cancelled") {
        $("job-banner-text").textContent = "任务已停止";
        $("job-banner-bar").style.width = "0%";
        $("job-banner-pct").textContent = "";
        clearStoredJob();
        setTimeout(() => { const b = $("job-banner"); if (b) b.classList.add("hidden"); }, 2000);
        return st;
      }
      if (st.state === "error") {
        $("job-banner-text").textContent = `失败：${st.error || "任务失败"}`;
        clearStoredJob();
        setTimeout(() => { const b = $("job-banner"); if (b) b.classList.add("hidden"); }, 8000);
        throw new Error(st.error || "任务失败");
      }
    }
  }

  function clearStoredJob() {
    try { localStorage.removeItem("rgl_active_job"); } catch (e) {}
  }

  async function cancelActiveJob() {
    const jobId = state.activeJob && state.activeJob.jobId;
    if (!jobId) return;
    const t = $("job-banner-text");
    if (t) t.textContent = "正在停止…";
    try {
      await api(`/api/v2/jobs/${jobId}/cancel`, { method: "POST" });
    } catch (err) {
      if (t) t.textContent = `停止失败：${err.message}`;
    }
  }

  async function resumeActiveJob() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("rgl_active_job") || "null"); } catch (e) {}
    if (!saved || !saved.jobId) return;
    try {
      const st = (await api(`/api/v2/jobs/${saved.jobId}`)).job;
      if (st && st.state === "running") {
        runTrackedJob(saved.jobId, null, saved.meta || {}).catch(() => {});
      } else {
        clearStoredJob();
      }
    } catch (e) {
      clearStoredJob();
    }
  }

  async function triggerScan() {
    $("settings-modal")?.classList.add("hidden");
    const btn = $("btn-scan");
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "扫描中...";
    try {
      const payload = {
        platform: state.page === "gamelist" && state.currentPlatform ? state.currentPlatform.id : "",
        enable_scrape: $("chk-scrape").checked,
      };
      const start = await api("/api/v2/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await runTrackedJob(start.job.job_id, null, {
        kind: "scan",
        platformId: payload.platform,
        page: state.page,
        title: payload.platform || "全部平台",
      });
      await loadHealth();
      await loadPlatforms();
      if (state.page === "gamelist") await fetchPlatformWorks();
    } catch (err) {
      alert(`扫描失败: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  function openPlatformScrapeModal() {
    if (!state.currentPlatform) return;
    const works = state.allWorks || [];
    const unbound = works.filter((w) => (w.bind_status || "unbound") !== "bound" || !w.ss_game_id).length;
    const bound = works.filter((w) => w.bind_status === "bound" && w.ss_game_id).length;
    $("ps-platform-name").textContent = `${state.currentPlatform.name} · ${unbound} 未绑定 / ${bound} 已绑定 / 共 ${works.length} 款`;
    const fillQuickBtn = $("btn-ps-fill-quick");
    if (fillQuickBtn) {
      fillQuickBtn.disabled = bound === 0;
      fillQuickBtn.title = bound === 0 ? "当前平台还没有已绑定作品" : "补全快速刮削缺失的展示图片";
    }
    const fillFullBtn = $("btn-ps-fill-full");
    if (fillFullBtn) {
      fillFullBtn.disabled = bound === 0;
      fillFullBtn.title = bound === 0 ? "当前平台还没有已绑定作品" : "补全全量刮削缺失的视频、说明书与全部区域媒体";
    }
    const running = state.activeJob?.status?.state === "running";
    $("ps-status").textContent = running
      ? "已有任务运行中；请等待当前任务完成或先停止后再开始新任务。"
      : "快速档只取展示图片并按 jp → asia → en 优先；全量档含视频、说明书与全部设定区域；两项补全模式均跳过已有文件，仅补充缺失项。";
    $("platform-scrape-modal").classList.remove("hidden");
  }

  async function startPlatformScrape(mode) {
    if (!state.currentPlatform) return;
    $("platform-scrape-modal").classList.add("hidden");
    const btn = $("btn-scrape-platform");
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "刮削中...";
    try {
      const start = await api(`/api/v2/platforms/${encodeURIComponent(state.currentPlatform.id)}/scrape`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      await runTrackedJob(start.job.job_id, null, {
        kind: "scrape_platform",
        platformId: state.currentPlatform.id,
        title: state.currentPlatform.name,
        mode,
        page: "gamelist",
      });
      await loadHealth();
      await loadPlatforms();
      await fetchPlatformWorks();
    } catch (err) {
      alert(`平台刮削失败: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = oldText || "⚡ 刮削本平台";
    }
  }

  function setGlobalScrapeButtons(disabled) {
    ["btn-global-configured", "btn-global-quick", "btn-global-fill-quick", "btn-global-fill-full"].forEach((id) => {
      const btn = $(id);
      if (btn) btn.disabled = disabled;
    });
  }

  async function startGlobalScrape(mode) {
    const labels = {
      configured: "按设定刮削",
      quick: "快速刮削",
      fill_quick: "补全快速刮削缺失",
      fill_full: "补全全量刮削缺失",
    };
    const label = labels[mode] || "全局刮削";
    const scope = mode === "fill_quick"
      ? "全部平台的已绑定作品（补全快速刮削缺失的展示图片）"
      : mode === "fill_full"
        ? "全部平台的已绑定作品（补全全量刮削缺失的视频、说明书与各区媒体）"
        : "全部平台的未绑定作品";
    if (!confirm(`确定对${scope}执行「${label}」吗？\n任务会按平台依次执行，可在顶部进度条查看状态。`)) return;
    const msg = $("ss-global-msg");
    setGlobalScrapeButtons(true);
    if (msg) msg.textContent = `正在启动${label}...`;
    try {
      const start = await api("/api/v2/scrape/global", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      await runTrackedJob(start.job.job_id, null, {
        kind: "scrape_global",
        mode,
        title: "全部平台",
        page: state.page,
      });
      await loadHealth();
      await loadPlatforms();
      if (state.currentPlatform) await fetchPlatformWorks();
      if (msg) msg.textContent = `${label}完成`;
    } catch (err) {
      if (msg) msg.textContent = `${label}失败：${err.message}`;
      alert(`全局刮削失败: ${err.message}`);
    } finally {
      setGlobalScrapeButtons(false);
    }
  }

  // -------------------------------------------------------------------------
  // 流式上传文件（用于 ROM 上传弹窗 & 文件管理弹窗）
  // -------------------------------------------------------------------------
  function uploadBinaryFile(url, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      const t = getToken();
      if (t) xhr.setRequestHeader("Authorization", `Bearer ${t}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) onProgress(ev.loaded, ev.total);
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
          else reject(new Error(data.error || `HTTP ${xhr.status}`));
        } catch {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };
      xhr.onerror = () => reject(new Error("网络传输中断"));
      xhr.send(file);
    });
  }

  function populateUploadPlatforms() {
    $("upload-progress-wrap").classList.add("hidden");
    const sel = $("upload-platform-select");
    sel.innerHTML = "";
    const list = state.allPlatforms.length ? state.allPlatforms : state.platforms;
    list.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `${p.id} · ${p.name}`;
      sel.appendChild(opt);
    });
    if (state.currentPlatform) {
      sel.value = state.currentPlatform.id;
    }
  }

  async function startRomUpload() {
    const pid = $("upload-platform-select").value;
    const files = Array.from($("upload-file-input").files || []);
    if (!pid || !files.length) {
      alert("请选择目标平台并至少选择一个 ROM 文件");
      return;
    }
    const overwrite = $("upload-overwrite").checked ? "1" : "0";
    const btn = $("btn-start-upload");
    btn.disabled = true;
    $("upload-progress-wrap").classList.remove("hidden");
    const bar = $("upload-progress-bar");
    const txt = $("upload-progress-text");

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const isLast = i === files.length - 1;
        const url = `/api/v2/roms/upload?platform=${encodeURIComponent(pid)}&filename=${encodeURIComponent(file.name)}&overwrite=${overwrite}&rescan=${isLast ? "1" : "0"}`;
        await uploadBinaryFile(url, file, (loaded, total) => {
          const pct = Math.round((loaded / Math.max(1, total)) * 100);
          bar.style.width = `${pct}%`;
          txt.textContent = `(${i + 1}/${files.length}) 正在上传 ${file.name} · ${pct}%`;
        });
      }
      bar.style.width = "100%";
      txt.textContent = `全部 ${files.length} 个 ROM 上传完成并已刷新 ${pid} 索引！`;
      $("upload-file-input").value = "";
      await loadHealth();
      await loadPlatforms();
      if (state.page === "gamelist" && state.currentPlatform?.id === pid) {
        await fetchPlatformWorks();
      }
    } catch (err) {
      txt.textContent = `上传失败: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  // -------------------------------------------------------------------------
  // 文件管理小工具 (ROMs、RetroGameLib 数据 & 集成上传 ROM)
  // -------------------------------------------------------------------------
  function switchFsTab(tab) {
    const isUpload = tab === "upload";
    $("tab-fs-roms").classList.toggle("active", tab === "roms");
    $("tab-fs-data").classList.toggle("active", tab === "data");
    $("tab-fs-upload").classList.toggle("active", isUpload);
    $("fs-browser-pane").classList.toggle("hidden", isUpload);
    $("fs-upload-pane").classList.toggle("hidden", !isUpload);

    if (isUpload) {
      populateUploadPlatforms();
    } else {
      state.fs.root = tab;
      state.fs.path = tab === "roms" && state.currentPlatform ? state.currentPlatform.id : "";
      $("fs-search").value = "";
      loadFsDir();
    }
  }

  function openFsModal() {
    $("fs-modal").classList.remove("hidden");
    switchFsTab(state.fs.root === "data" ? "data" : "roms");
  }

  async function loadFsDir() {
    $("fs-browser-pane").classList.remove("hidden");
    $("fs-upload-pane").classList.add("hidden");
    $("tab-fs-roms").classList.toggle("active", state.fs.root === "roms");
    $("tab-fs-data").classList.toggle("active", state.fs.root === "data");
    $("tab-fs-upload").classList.remove("active");
    $("fs-status").textContent = "加载中...";
    try {
      const q = $("fs-search").value.trim();
      const params = new URLSearchParams({ root: state.fs.root, path: state.fs.path });
      if (q) params.set("q", q);
      const data = await api(`/api/v2/fs/list?${params}`);
      state.fs.items = data.items || [];
      renderFsBreadcrumbs();
      renderFsTable();
      $("fs-status").textContent = `共 ${state.fs.items.length} 项`;
    } catch (err) {
      $("fs-status").textContent = `读取失败: ${err.message}`;
      $("fs-tbody").innerHTML = "";
    }
  }

  function renderFsBreadcrumbs() {
    const box = $("fs-breadcrumbs");
    box.innerHTML = "";
    const rootBtn = document.createElement("button");
    rootBtn.type = "button";
    rootBtn.className = "crumb-btn";
    rootBtn.textContent = state.fs.root === "roms" ? "ROMs 根目录" : "RetroGameLib 根目录";
    rootBtn.onclick = () => { state.fs.path = ""; loadFsDir(); };
    box.appendChild(rootBtn);

    const segs = state.fs.path ? state.fs.path.split("/").filter(Boolean) : [];
    let acc = "";
    segs.forEach((seg) => {
      const sep = document.createElement("span");
      sep.className = "muted";
      sep.textContent = "/";
      box.appendChild(sep);
      acc = acc ? `${acc}/${seg}` : seg;
      const targetPath = acc;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "crumb-btn";
      b.textContent = seg;
      b.onclick = () => { state.fs.path = targetPath; loadFsDir(); };
      box.appendChild(b);
    });
  }

  function renderFsTable() {
    const tbody = $("fs-tbody");
    tbody.innerHTML = "";
    if (!state.fs.items.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="muted">当前目录为空</td></tr>`;
      return;
    }
    state.fs.items.forEach((item) => {
      const tr = document.createElement("tr");
      const dlUrl = withTokenParam(`/api/v2/fs/download?root=${encodeURIComponent(state.fs.root)}&path=${encodeURIComponent(item.rel_path)}`);
      const icon = item.is_dir ? "📁" : "📄";
      tr.innerHTML = `
        <td>
          <button class="fs-name-btn ${item.is_dir ? "is-dir" : ""}" type="button">${icon} <span></span></button>
          ${item.protected ? `<span class="tag warn" style="margin-left:6px;">受保护</span>` : ""}
        </td>
        <td class="muted">${item.is_dir ? "-" : fmtBytes(item.size)}</td>
        <td class="muted">${fmtTime(item.mtime)}</td>
        <td style="text-align:right;">
          <div class="inline-row" style="justify-content:flex-end;">
            ${!item.is_dir && !item.protected ? `<a class="btn btn-sm btn-ghost" href="${dlUrl}" download>下载</a>` : ""}
            ${!item.protected ? `<button class="btn btn-sm btn-ghost btn-fs-rename" type="button">重命名</button>` : ""}
            ${!item.protected ? `<button class="btn btn-sm btn-danger btn-fs-del" type="button">删除</button>` : ""}
          </div>
        </td>
      `;
      const nameBtn = tr.querySelector(".fs-name-btn");
      nameBtn.querySelector("span").textContent = item.name;
      if (item.is_dir) {
        nameBtn.onclick = () => {
          state.fs.path = item.rel_path;
          $("fs-search").value = "";
          loadFsDir();
        };
      }
      const renBtn = tr.querySelector(".btn-fs-rename");
      if (renBtn) renBtn.onclick = () => fsRename(item);
      const delBtn = tr.querySelector(".btn-fs-del");
      if (delBtn) delBtn.onclick = () => fsDelete(item);
      tbody.appendChild(tr);
    });
  }

  async function fsMkdir() {
    const name = prompt("请输入新建文件夹名称：");
    if (!name || !name.trim()) return;
    try {
      await api("/api/v2/fs/mkdir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: state.fs.root, path: state.fs.path, name: name.trim() }),
      });
      await loadFsDir();
    } catch (err) {
      alert(`创建失败: ${err.message}`);
    }
  }

  async function fsRename(item) {
    const nextName = prompt("请输入新名称：", item.name);
    if (!nextName || !nextName.trim() || nextName.trim() === item.name) return;
    try {
      const res = await api("/api/v2/fs/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: state.fs.root, path: item.rel_path, new_name: nextName.trim(), rescan: true }),
      });
      await loadFsDir();
      if (res.scan) {
        await loadHealth();
        await loadPlatforms();
        if (state.page === "gamelist" && state.currentPlatform?.id === res.platform_id) {
          await fetchPlatformWorks();
        }
      }
    } catch (err) {
      alert(`重命名失败: ${err.message}`);
    }
  }

  async function fsDelete(item) {
    const kind = item.is_dir ? "文件夹及其全部内容" : "文件";
    if (!confirm(`确定要删除${kind}「${item.name}」吗？此操作不可撤销。`)) return;
    try {
      const res = await api("/api/v2/fs/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: state.fs.root, path: item.rel_path, rescan: true }),
      });
      await loadFsDir();
      if (res.scan) {
        await loadHealth();
        await loadPlatforms();
        if (state.page === "gamelist" && state.currentPlatform?.id === res.platform_id) {
          await fetchPlatformWorks();
        }
      }
    } catch (err) {
      alert(`删除失败: ${err.message}`);
    }
  }

  async function fsUploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const status = $("fs-status");
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const isLast = i === files.length - 1;
        const url = `/api/v2/fs/upload?root=${encodeURIComponent(state.fs.root)}&dir=${encodeURIComponent(state.fs.path)}&filename=${encodeURIComponent(f.name)}&overwrite=0&rescan=${isLast ? "1" : "0"}`;
        await uploadBinaryFile(url, f, (loaded, total) => {
          const pct = Math.round((loaded / Math.max(1, total)) * 100);
          status.textContent = `(${i + 1}/${files.length}) 正在上传 ${f.name} · ${pct}%`;
        });
      }
      await loadFsDir();
      await loadHealth();
      await loadPlatforms();
      if (state.page === "gamelist") await fetchPlatformWorks();
    } catch (err) {
      alert(`上传失败: ${err.message}`);
    } finally {
      $("fs-upload-input").value = "";
    }
  }

  // -------------------------------------------------------------------------
  // 局域网弹窗
  // -------------------------------------------------------------------------
  async function openLanModal(authPrompt = false) {
    $("lan-modal").classList.remove("hidden");
    const body = $("lan-modal-body");
    try {
      const net = await fetch("/api/v2/network").then((r) => r.json());
      state.lanInfo = net;
      const urls = net.lan_urls || [];
      const tokenVal = getToken();
      let html = "";
      if (authPrompt) {
        html += `<div class="lan-tip-box">服务端需要登录。请打开 <a href="/account" target="_blank" rel="noopener">账户中心</a> 登录账户；下面的旧共享 Token 仅用于兼容和自动化脚本。</div>`;
      }
      html += `<div><b>当前监听</b>：<code>${net.bind_host}:${net.port}</code>（主机名：<code>${net.hostname || "-"}</code>）</div>`;
      if (net.lan_enabled && urls.length) {
        html += `<div><b>局域网访问地址</b>（同一 Wi-Fi 下手机、掌机或其它电脑可直接打开）：</div>`;
        urls.forEach((u, idx) => {
          html += `
            <div class="lan-url-row">
              <span class="lan-url-code">${u}${idx === 0 ? " （主地址）" : ""}</span>
              <button class="btn btn-ghost btn-copy-url" data-url="${u}" type="button">复制</button>
            </div>
          `;
        });
      } else if (!net.lan_enabled) {
        html += `<div class="lan-tip-box">当前以仅本机模式（<code>127.0.0.1</code>）启动。去掉 <code>-LocalOnly</code> 重启即可开放局域网访问。</div>`;
      }
      html += `
        <div><b>客户端同步入口</b>：<code>${net.primary_lan_url || net.local_url}/api/v2/sync/manifest</code></div>
        <div style="border-top:1px solid var(--border); padding-top:10px;">
          <div style="margin-bottom:8px;"><a href="/account" target="_blank" rel="noopener">打开账户中心（登录 / 切换档案 / 查看已登记设备）</a></div>
          <label style="display:flex; flex-direction:column; gap:6px;">
            <span>旧共享访问 Token（兼容模式；账户模式登录后不需要填写）</span>
            <div class="inline-row">
              <input id="lan-token-input" class="input" type="password" value="${tokenVal}" placeholder="未开启鉴权可留空" />
              <button id="btn-save-token" class="btn btn-primary" type="button">保存并重连</button>
            </div>
          </label>
        </div>
      `;
      body.innerHTML = html;
      body.querySelectorAll(".btn-copy-url").forEach((btn) => {
        btn.onclick = () => copyText(btn.dataset.url, btn);
      });
      $("btn-save-token").onclick = async () => {
        const val = $("lan-token-input").value.trim();
        if (val) localStorage.setItem("retro_api_token", val);
        else localStorage.removeItem("retro_api_token");
        $("lan-modal").classList.add("hidden");
        await loadHealth();
        await loadPlatforms();
      };
    } catch (err) {
      body.innerHTML = `<div class="lan-tip-box">读取网络信息失败：${err.message}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // SS 凭据、配额与默认抓取区域弹窗
  // -------------------------------------------------------------------------
  async function openSsConfigModal() {
    $("ss-config-modal").classList.remove("hidden");
    renderScrapeMultiList();
    $("ss-cfg-msg").textContent = "";
    try {
      const [credsRes, regRes] = await Promise.all([
        api("/api/v2/ss/credentials"),
        api("/api/v2/ss/regions"),
      ]);
      const c = credsRes.credentials || {};
      $("ss-cfg-devid").value = c.devid || "";
      $("ss-cfg-devpw").value = "";
      $("ss-cfg-devpw").placeholder = c.has_devpassword ? `已设置 (${c.devpassword_masked})，留空保持不变` : "输入开发者密码";
      $("ss-cfg-ssid").value = c.ssid || "";
      $("ss-cfg-sspw").value = "";
      $("ss-cfg-sspw").placeholder = c.has_sspassword ? `已设置 (${c.sspassword_masked})，留空保持不变` : "输入账号密码";
      $("ss-cfg-soft").value = c.softname || "VITRINE";

      const selected = new Set(regRes.fetch_regions || ["wor", "jp", "us"]);
      const labels = regRes.region_labels || {};
      const allRegs = ["wor", "jp", "asi", "us", "eu", "cn", "tw", "hk", "kr", "es", "fr", "de"];
      $("ss-regions-checks").innerHTML = allRegs.map((r) => `
        <label class="toggle-inline">
          <input type="checkbox" class="ss-region-chk" value="${r}" ${selected.has(r) ? "checked" : ""} />
          <span>${labels[r] || r.toUpperCase()}</span>
        </label>
      `).join("");

      $("ss-quota-box").textContent = c.configured ? "凭据已配置，点击「测试凭据与配额」可实时查询每日剩余请求数。" : "凭据尚未完整配置，请填写后保存。";
      const running = state.activeJob?.status?.state === "running";
      setGlobalScrapeButtons(running);
      if ($("ss-global-msg")) {
        $("ss-global-msg").textContent = running ? "已有任务运行中；可先查看顶部进度条。" : "";
      }
    } catch (err) {
      $("ss-quota-box").textContent = `加载配置失败: ${err.message}`;
    }
  }

  async function checkSsQuota() {
    const box = $("ss-quota-box");
    box.textContent = "正在查询 ScreenScraper 配额...";
    try {
      const q = await api("/api/v2/ss/quota");
      if (q.ok) {
        box.innerHTML = `<b>✅ 连接正常</b> · 账号：<code>${q.pseudo}</code>（Lv.${q.niveau || "-"}）· 今日已用 <b>${q.requests_today}</b> / ${q.maxrequestsperday} · 剩余 <b>${q.remaining_today ?? "-"}</b> · 并发线程 ${q.maxthreads}`;
      } else {
        box.textContent = `⚠️ 查询失败：${q.error || "未知错误"}`;
      }
    } catch (err) {
      box.textContent = `⚠️ 查询异常：${err.message}`;
    }
  }

  async function saveSsCredentialsForm() {
    $("ss-cfg-msg").textContent = "正在保存到 _server/.env ...";
    try {
      const res = await api("/api/v2/ss/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          devid: $("ss-cfg-devid").value.trim(),
          devpassword: $("ss-cfg-devpw").value.trim(),
          ssid: $("ss-cfg-ssid").value.trim(),
          sspassword: $("ss-cfg-sspw").value.trim(),
          softname: $("ss-cfg-soft").value.trim() || "VITRINE",
          verify: true,
        }),
      });
      $("ss-cfg-devpw").value = "";
      $("ss-cfg-sspw").value = "";
      await loadHealth();
      if (res.quota?.ok) {
        $("ss-quota-box").innerHTML = `<b>✅ 凭据有效</b> · 账号：<code>${res.quota.pseudo}</code> · 今日剩余 <b>${res.quota.remaining_today ?? "-"}</b> / ${res.quota.maxrequestsperday}`;
      } else if (res.quota?.error) {
        $("ss-quota-box").textContent = `⚠️ 凭据已保存，但校验提示：${res.quota.error}`;
      }
      $("ss-cfg-msg").textContent = "已保存并即时生效（无需重启容器）";
    } catch (err) {
      $("ss-cfg-msg").textContent = `保存失败: ${err.message}`;
    }
  }

  async function saveSsRegionsForm() {
    const picked = Array.from(document.querySelectorAll(".ss-region-chk:checked")).map((el) => el.value);
    if (!picked.length) return alert("请至少勾选一个区域");
    try {
      const res = await api("/api/v2/ss/regions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fetch_regions: picked }),
      });
      $("ss-cfg-msg").textContent = `已保存默认抓取区域: ${(res.fetch_regions || []).join(", ")}`;
    } catch (err) {
      $("ss-cfg-msg").textContent = `保存区域失败: ${err.message}`;
    }
  }

  // -------------------------------------------------------------------------
  // GameFAQs Also Playing 封面外链级联构造与解析（参考 workbench ap_cover_resolver）
  // -------------------------------------------------------------------------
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
      const clean = variant
        .replace(/[&]/g, "_")
        .replace(/[/\\:*?"<>|]/g, "_")
        .replace(/\s+/g, " ")
        .trim();
      for (const repo of repos) {
        for (const rTag of regionTags) {
          const tagPart = rTag ? ` ${rTag}` : "";
          const fn = encodeURIComponent(`${clean}${tagPart}.png`);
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

  function renderApCardHtml(ap, fallbackPlatform) {
    const cands = getApCoverCandidates(ap, fallbackPlatform);
    const firstUrl = cands[0] || "";
    const restUrls = cands.slice(1);
    const title = ap?.title || "-";
    const plat = ap?.platform || fallbackPlatform || "";
    const href = ap?.url || (title && title !== "-" ? `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(title)}` : "#");
    const regTag = ap?.covers?.jp ? "JP" : (plat ? String(plat).toUpperCase().slice(0, 8) : "");
    const imgHtml = firstUrl
      ? `<img class="ap-thumb" src="${escHtml(firstUrl)}" data-fallbacks='${escHtml(JSON.stringify(restUrls))}' alt="${escHtml(title)}" loading="lazy" referrerpolicy="no-referrer" /><div class="ap-thumb-fallback hidden">🎮</div><div class="ap-rot-badge hidden" title="横版封面已顺时针旋转90°竖向展示">🔄 竖向</div>`
      : `<div class="ap-thumb-fallback">🎮</div>`;
    return `
      <a class="ap-card" href="${escHtml(href)}" target="_blank" rel="noopener" title="${escHtml(title)}${plat ? ` (${plat})` : ""}">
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

  function adjustApRotatedImage(img) {
    if (!img || !img.classList.contains("is-rotated-vertical")) return;
    const box = img.parentElement;
    if (!box) return;
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    if (!nw || !nh) return;
    const innerW = Math.max(40, (box.clientWidth || 120) - 8);
    const innerH = Math.max(40, (box.clientHeight || 160) - 8);
    const scale = Math.min(innerW / nh, innerH / nw);
    img.style.width = `${Math.floor(nw * scale)}px`;
    img.style.height = `${Math.floor(nh * scale)}px`;
    img.style.transform = "rotate(90deg)";
    img.style.transformOrigin = "center center";
  }

  let _apResizeWired = false;
  function wireFallbackImgs(root) {
    if (!root) return;
    if (!_apResizeWired) {
      _apResizeWired = true;
      let resizeTimer = null;
      window.addEventListener("resize", () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          document.querySelectorAll(".ap-thumb.is-rotated-vertical").forEach(adjustApRotatedImage);
        }, 150);
      });
    }
    root.querySelectorAll("img[data-fallbacks]").forEach((img) => {
      if (img.dataset.apWired) return;
      img.dataset.apWired = "1";
      const updateLandscapeOrientation = () => {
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
      if (img.complete && img.naturalWidth > 0) {
        updateLandscapeOrientation();
      }
      img.addEventListener("load", updateLandscapeOrientation);
      img.addEventListener("error", () => {
        img.classList.remove("is-rotated-vertical");
        img.style.width = "";
        img.style.height = "";
        img.style.transform = "";
        const rotBadge = img.parentElement?.querySelector(".ap-rot-badge");
        if (rotBadge) rotBadge.classList.add("hidden");
        let queue = [];
        try {
          queue = JSON.parse(img.dataset.fallbacks || "[]");
        } catch (_e) {
          queue = [];
        }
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
  }

  function wireGfVisualInteractions(root) {
    if (!root) return;
    wireFallbackImgs(root);
    root.querySelectorAll(".gf-credit-toggle").forEach((btn) => {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        const block = btn.closest(".gf-credit-plat");
        const extraEl = block?.querySelector(".gf-credit-extra");
        if (!extraEl) return;
        const expanded = extraEl.classList.toggle("hidden") === false;
        const total = btn.dataset.total || "";
        const extra = btn.dataset.extra || "";
        btn.textContent = expanded ? `▴ 收起其余 ${extra} 项` : `▾ 展开全部 ${total} 项职位（余 ${extra} 项）`;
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

  async function resolveGamefaqsAlsoPlayingCovers(force = false) {
    const gfKey = state.detailWork?.gamefaqs_key;
    if (!gfKey || (!rawViewState.gfRaw?.game && !state.detailWork?.gamefaqs_data?.game)) return;
    const btns = ["btn-raw-resolve-ap", "btn-showcase-resolve-ap"].map((id) => $(id)).filter(Boolean);
    btns.forEach((b) => {
      b.disabled = true;
      b.textContent = "解析 CDN 外链中...";
    });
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
      if (Array.isArray(res.items)) {
        if (rawViewState.gfRaw?.game) rawViewState.gfRaw.game.also_playing = res.items;
        if (state.detailWork?.gamefaqs_data?.game) {
          state.detailWork.gamefaqs_data.game.also_playing = res.items;
        }
      }
      btns.forEach((b) => {
        b.disabled = false;
        b.textContent = `✅ 外链 ${res.linked_count ?? 0} / 本地 ${res.cached_count ?? 0}`;
      });
      if (!$("raw-modal").classList.contains("hidden")) {
        updateRawModalView();
      }
      renderDetailGfShowcase();
      renderEditorsAndSaves();
    } catch (err) {
      btns.forEach((b) => {
        b.disabled = false;
        b.textContent = "🇯🇵 校准封面外链";
      });
      $("raw-action-msg").textContent = `Also Playing 封面解析失败: ${err.message}`;
    }
  }

  // -------------------------------------------------------------------------
  // Raw JSON & 离线审计回填弹窗（支持 ScreenScraper / GameFAQs 双源切换与可视化）
  // -------------------------------------------------------------------------
  const rawViewState = {
    source: "ss",
    mode: "visual",
    ssRaw: null,
    gfRaw: null,
    ssErr: "",
    gfErr: "",
    auditHtml: "",
    gfAuditHtml: "",
  };

  function updateRawModalView() {
    const isSs = rawViewState.source === "ss";
    const isVisual = rawViewState.mode === "visual";
    $("src-raw-ss").classList.toggle("active", isSs);
    $("src-raw-gf").classList.toggle("active", !isSs);
    $("tab-raw-visual").classList.toggle("active", isVisual);
    $("tab-raw-code").classList.toggle("active", !isVisual);

    $("raw-ss-actions").classList.toggle("hidden", !isSs || !state.detailWork?.ss_game_id);
    $("raw-audit-summary").innerHTML = isSs ? (rawViewState.auditHtml || "暂无 SS 审计数据") : (rawViewState.gfAuditHtml || "暂无 GameFAQs 关联数据");

    $("raw-visual-panel").classList.toggle("hidden", !isVisual);
    $("raw-json-pre").classList.toggle("hidden", isVisual);

    const activeData = isSs ? rawViewState.ssRaw : rawViewState.gfRaw;
    const activeErr = isSs ? rawViewState.ssErr : rawViewState.gfErr;
    $("raw-json-pre").textContent = activeData
      ? JSON.stringify(activeData, null, 2)
      : (activeErr || (isSs ? "当前作品暂无 ScreenScraper Raw JSON 缓存" : "当前作品尚未绑定 GameFAQs JSON"));

    if (isVisual) {
      if (isSs) renderRawVisual(rawViewState.ssRaw);
      else renderGamefaqsRawVisual(rawViewState.gfRaw);
    }
  }

  function switchRawSource(src) {
    rawViewState.source = src === "gf" ? "gf" : "ss";
    updateRawModalView();
  }

  function switchRawTab(mode) {
    rawViewState.mode = mode === "code" ? "code" : "visual";
    updateRawModalView();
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
    if (!entries.length) return `<div class="muted">暂无分布统计</div>`;
    return entries.map(([label, val]) => {
      const pctNum = parseGfPctNum(val);
      const wPct = pctNum !== null ? Math.min(100, Math.max(0, pctNum)) : 0;
      return `
        <div class="bar-row">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(label)}">${escHtml(label)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${wPct.toFixed(2)}%;${colorStyle}"></div></div>
          <span class="muted" style="text-align:right;">${escHtml(formatGfPct(val))}</span>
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
      .map((r) => ({ raw: String(r.release_date || ""), fmt: formatDisplayDate(r.release_date), reg: r.region || "" }))
      .filter((x) => /^\d{4}/.test(x.fmt))
      .sort((a, b) => a.raw.localeCompare(b.raw));
    const platFirst = platRelDates[0] || null;
    const sumFirstFmt = formatDisplayDate(sum.first_release);
    const origObj = sum.original_first_release;
    if (origObj?.date) {
      const origFmt = formatDisplayDate(origObj.date);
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

  function buildGfVisualHtml(gfObj, { compact = false, hideTopStrip = false, filterCredits = false, filterReleases = false, apBtnId = "btn-raw-resolve-ap", maxReleases = 30, maxAp = 24 } = {}) {
    const g = gfObj?.game;
    if (!gfObj || !g) return "";
    const hdr = gfObj.header || {};
    const sum = g.summary || {};
    const stats = g.community_stats || {};
    const rScore = stats.rating?.score ?? null;
    const rPct = rScore != null ? Math.min(100, Math.max(0, Math.round((Number(rScore) / 5) * 100))) : 0;
    const rVotes = stats.rating?.total_votes ?? stats.rating?.votes ?? null;
    const diffLvl = stats.difficulty?.level ?? stats.difficulty?.score ?? stats.difficulty?.consensus ?? null;
    const diffPct = typeof diffLvl === "number" ? Math.min(100, Math.max(0, Math.round((diffLvl / 5) * 100))) : 0;
    const diffVotes = stats.difficulty?.total_votes ?? stats.difficulty?.votes ?? null;
    const lenHours = stats.length?.hours ?? stats.length?.score ?? stats.length?.consensus ?? null;
    const lenVotes = stats.length?.total_votes ?? stats.length?.votes ?? null;

    const curNorm = normGfCreditPlat(g.platform);
    const allReleases = Array.isArray(g.release_data) ? g.release_data : [];
    const platReleases = allReleases.filter((rel) => {
      const p = rel?.canon_platform || rel?.platform;
      if (!p || !curNorm) return true;
      return normGfCreditPlat(p) === curNorm;
    });
    const releases = filterReleases ? platReleases : allReleases;
    const otherPlats = Array.isArray(g.other_platforms) ? g.other_platforms : [];
    const alsoPlaying = Array.isArray(g.also_playing) ? g.also_playing : (Array.isArray(stats.also_playing) ? stats.also_playing : []);
    const triviaObj = g.trivia || {};
    const quotesObj = g.quotes || {};
    const connObj = g.connections || {};
    const triviaEntries = Object.entries(triviaObj).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "冷知识", ...it })));
    const quoteEntries = Object.entries(quotesObj).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "台词", ...it })));
    const connEntries = Object.entries(connObj).flatMap(([p, arr]) => (Array.isArray(arr) ? arr : []).map((it) => ({ plat: p, kind: "关联", ...it })));
    const triviaCnt = triviaEntries.length;
    const quoteCnt = quoteEntries.length;
    const connCnt = connEntries.length;
    const creditCnt = Object.values(g.game_credits || {}).reduce((acc, roles) => acc + Object.values(roles || {}).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0), 0);

    const ratingBreakdown = stats.rating?.breakdown || {};
    const diffBreakdown = stats.difficulty?.breakdown || {};
    const lenBreakdown = stats.length?.breakdown || {};
    const ownBreakdown = stats.collection?.ownership?.breakdown || {};
    const progBreakdown = stats.collection?.progress?.breakdown || {};

    const aka = sum.also_known_as || {};
    const akaChips = Object.entries(aka).flatMap(([reg, arr]) =>
      (Array.isArray(arr) ? arr : [arr]).filter(Boolean).map((name) => `<span class="raw-chip"><b>${escHtml(reg)}</b>: ${escHtml(name)}</span>`)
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
      const dt = formatDisplayDate(rel?.release_date);
      const ym = String(dt || "").match(/^(\d{4})(?:-(\d{2})-(\d{2}))?/);
      if (pn && ym) {
        const y = parseInt(ym[1], 10);
        const dateKey = ym[2] && ym[3] ? `${ym[1]}-${ym[2]}-${ym[3]}` : `${ym[1]}-99-99`;
        const prev = platGameDateMap.get(pn);
        if (!prev || dateKey.localeCompare(prev.dateKey) < 0) {
          platGameDateMap.set(pn, { year: y, dateKey });
        }
      }
    });

    const catalogYearMap = new Map();
    (state.allPlatforms || state.platforms || []).forEach((pl) => {
      if (pl?.id && pl?.year) catalogYearMap.set(resolveGfPlatNorm(pl.id), Number(pl.year));
      if (pl?.short && pl?.year) catalogYearMap.set(resolveGfPlatNorm(pl.short), Number(pl.year));
    });

    const sortedOtherPlats = [...otherPlats].map((p) => {
      const pn = resolveGfPlatNorm(p);
      const rec = platGameDateMap.get(pn) || null;
      const hwY = catalogYearMap.get(pn) ?? GF_PLAT_DEFAULT_YEARS[pn] ?? 9999;
      return {
        label: p,
        relYear: rec ? rec.year : null,
        relDateKey: rec ? rec.dateKey : "",
        hwYear: hwY,
      };
    }).sort((a, b) => {
      const aHas = a.relYear !== null ? 0 : 1;
      const bHas = b.relYear !== null ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (aHas === 0) {
        return a.relDateKey.localeCompare(b.relDateKey) || a.label.localeCompare(b.label);
      }
      return a.hwYear - b.hwYear || a.label.localeCompare(b.label);
    });

    const otherPlatChips = sortedOtherPlats.length
      ? sortedOtherPlats.map((it) => `<span class="gf-plat-pill">${escHtml(it.label)}${it.relYear ? `<span class="gf-plat-yr">${it.relYear}</span>` : ""}</span>`).join("")
      : `<span class="muted" style="font-size:11px;">仅当前平台 / 暂无其他平台记录</span>`;

    const relRows = releases.slice(0, maxReleases).map((rel) => `
      <tr>
        ${filterReleases ? "" : `<td><span class="tag">${escHtml(rel.platform || g.platform || "-")}</span></td>`}
        <td>${escHtml(rel.title || "-")}</td>
        <td>${escHtml(rel.region || "-")}</td>
        <td>${escHtml(formatDisplayDate(rel.release_date) || "-")}</td>
        <td>${escHtml(rel.publisher || "-")}</td>
        <td><code>${escHtml(rel.product_id || "-")}</code></td>
        <td>${escHtml(rel.age_rating || "-")}</td>
      </tr>
    `).join("") || `<tr><td colspan="${filterReleases ? 6 : 7}" class="muted">当前平台暂无发行记录</td></tr>`;

    const shownAp = alsoPlaying.slice(0, maxAp);
    const apCardsHtml = shownAp.map((ap) => renderApCardHtml(ap, g.platform)).join("")
      || `<span class="muted">无推荐记录</span>`;

    const firstRelSummary = computeGfFirstReleaseSummary(g, sum, platReleases, otherPlats);

    // 长度分布（左半宽度） + 右侧竖向排列 Ownership & Progress
    const hasLen = Object.keys(lenBreakdown).length > 0;
    const hasOwn = Object.keys(ownBreakdown).length > 0;
    const hasProg = Object.keys(progBreakdown).length > 0;
    const lenAndColHtml = (hasLen || hasOwn || hasProg) ? `
      <div class="raw-two-col">
        <div class="raw-card">
          <h4>通关耗时分布 (Length)</h4>
          ${renderGfBreakdownRows(lenBreakdown, "background:#34d399;")}
        </div>
        <div class="gf-col-stack">
          ${hasOwn ? `<div class="raw-card"><h4>收藏拥有分布 (Ownership)</h4>${renderGfBreakdownRows(ownBreakdown, "background:#a78bfa;")}</div>` : ""}
          ${hasProg ? `<div class="raw-card"><h4>游玩进度分布 (Progress)</h4>${renderGfBreakdownRows(progBreakdown, "background:#34d399;")}</div>` : ""}
          ${(!hasOwn && !hasProg) ? `<div class="raw-card"><h4>收藏与游玩分布</h4><div class="muted">暂无收藏/进度数据</div></div>` : ""}
        </div>
      </div>
    ` : "";

    // 开发团队 (game_credits)：总览仅显示本平台与原版（如 Arcade / original_first_release），双列展示并支持按需展开
    const creditsObj = g.game_credits || {};
    const origRawPlat = sum.original_first_release?.platform || "";
    const hasArcadeHint = otherPlats.some((p) => /arcade|arc/i.test(p)) || Object.keys(creditsObj).some((k) => normGfCreditPlat(k) === "arcade");
    const origNorm = origRawPlat ? normGfCreditPlat(origRawPlat) : (hasArcadeHint && curNorm !== "arcade" ? "arcade" : "");

    const allCreditPlats = Object.keys(creditsObj);
    const creditPlats = (filterCredits ? allCreditPlats.filter((cp) => {
      const n = normGfCreditPlat(cp);
      return n === curNorm || (origNorm && n === origNorm);
    }) : allCreditPlats).sort((a, b) => {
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
    const rolePreviewLimit = compact ? 12 : 24;
    const creditsHtml = creditPlats.length ? creditPlats.map((cp) => {
      const roles = creditsObj[cp] || {};
      const roleEntries = Object.entries(roles).filter(([, names]) => Array.isArray(names) && names.length);
      if (!roleEntries.length) return "";
      const headRoles = roleEntries.slice(0, rolePreviewLimit);
      const tailRoles = roleEntries.slice(rolePreviewLimit);
      const n = normGfCreditPlat(cp);
      const tagNote = n === curNorm ? " · 本平台" : (origNorm && n === origNorm ? " · 原版" : "");
      return `
        <div class="gf-credit-plat">
          <div><span class="tag">${escHtml(cp)}${tagNote} (${roleEntries.length} 项职位)</span></div>
          <div class="gf-credit-grid">${headRoles.map(renderCreditRow).join("")}</div>
          ${tailRoles.length ? `
            <div class="gf-credit-grid gf-credit-extra hidden">${tailRoles.map(renderCreditRow).join("")}</div>
            <button type="button" class="btn btn-sm btn-ghost gf-credit-toggle" data-total="${roleEntries.length}" data-extra="${tailRoles.length}">▾ 展开全部 ${roleEntries.length} 项职位（余 ${tailRoles.length} 项）</button>
          ` : ""}
        </div>
      `;
    }).join("") : `<div class="muted">${allCreditPlats.length ? "暂无本平台或原版开发团队记录" : "暂无开发团队记录"}</div>`;

    const esrbDesc = Array.isArray(sum.esrb_descriptors) && sum.esrb_descriptors.length
      ? sum.esrb_descriptors.join(", ")
      : "";
    const extraLoreAll = [...triviaEntries, ...quoteEntries, ...connEntries];
    const extraLoreHtml = extraLoreAll.length ? `
      <div style="margin-top:6px;">
        <button type="button" class="btn btn-sm btn-ghost gf-extra-info-toggle" data-count="${extraLoreAll.length}">▾ 展开冷知识 / 台词 / 系列关联 (${extraLoreAll.length})</button>
      </div>
      <div class="hidden" style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
        ${extraLoreAll.slice(0, 20).map((it) => `
          <div class="raw-syn-box">
            <b>[${escHtml(it.kind)}${it.plat ? ` · ${escHtml(it.plat)}` : ""}]</b>
            ${escHtml(it.content || it.text || it.title || JSON.stringify(it))}
            ${it.contributor ? `<span class="muted"> — ${escHtml(it.contributor)}</span>` : ""}
          </div>
        `).join("")}
      </div>
    ` : "";

    const topStripHtml = hideTopStrip ? "" : `
      <div class="gf-top-strip">
        <span><b>GameFAQs #${escHtml(hdr.gamefaqs_id || "-")}</b> · ${escHtml(g.platform || "-")}</span>
        <span class="muted">|</span>
        <span>${escHtml(firstRelSummary)}</span>
        <span class="muted">|</span>
        <span class="muted">${platReleases.length}/${allReleases.length} 发行记录 · ${alsoPlaying.length} 推荐 · 制作人 ${creditCnt} · 冷知识 ${triviaCnt} · 台词 ${quoteCnt}</span>
      </div>
    `;

    return `
      ${topStripHtml}

      <div class="gf-kpi-2col">
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">社区评分${stats.metascore != null ? ` · MC 评分 ${stats.metascore}` : ""}</div>
          <div class="raw-kpi-val">${rScore != null ? `${rScore} / 5.0` : "-"}</div>
          <div class="bar-track" style="margin-top:6px;"><div class="bar-fill" style="width:${rPct}%;"></div></div>
          <div class="raw-kpi-sub">${rVotes ? `${rVotes} 人评分` : "暂无票数"}${stats.rating?.summary ? ` · ${escHtml(stats.rating.summary)}` : ""}</div>
        </div>
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">难度 &amp; 平均时长</div>
          <div class="raw-kpi-val">${escHtml(stats.difficulty?.consensus || diffLvl || "-")} · ${lenHours != null ? `${lenHours}h` : "-"}</div>
          ${diffPct ? `<div class="bar-track" style="margin-top:6px;"><div class="bar-fill" style="width:${diffPct}%;background:#f59e0b;"></div></div>` : ""}
          <div class="raw-kpi-sub">${diffVotes ? `难度 ${diffVotes} 票` : ""}${lenVotes ? ` · 时长 ${lenVotes} 票` : ""}${!diffVotes && !lenVotes ? "暂无票数" : ""}</div>
        </div>
      </div>

      <div class="raw-two-col">
        <div class="raw-card">
          <h4>玩家评分星级分布</h4>
          ${renderGfBreakdownRows(ratingBreakdown)}
        </div>
        <div class="raw-card">
          <h4>社区难度分布</h4>
          ${renderGfBreakdownRows(diffBreakdown, "background:#38bdf8;")}
        </div>
      </div>

      ${lenAndColHtml}

      <div class="raw-card">
        <h4>开发商与跨平台概况</h4>
        <div class="raw-chips" style="margin-bottom:8px;">
          <span class="raw-chip"><b>开发</b>: ${escHtml(sum.developer || "-")}</span>
          <span class="raw-chip"><b>发行</b>: ${escHtml(sum.publisher || "-")}</span>
          <span class="raw-chip"><b>类型</b>: ${escHtml([sum.genre?.main, sum.genre?.sub].filter(Boolean).join(" / ") || "-")}</span>
          <span class="raw-chip"><b>系列</b>: ${escHtml(sum.franchise || "-")}</span>
          <span class="raw-chip"><b>分级</b>: ${escHtml(sum.esrb_rating || sum.esrb || "-")}</span>
          <span class="raw-chip"><b>MC 评分</b>: ${stats.metascore != null ? escHtml(String(stats.metascore)) : "-"}</span>
          <span class="raw-chip"><b>GF 评分</b>: ${rScore != null ? `${escHtml(String(rScore))} / 5.0${rVotes ? ` (${rVotes}票)` : ""}` : "-"}</span>
          ${(stats.rating?.rank || sum.rank) ? `<span class="raw-chip"><b>排名</b>: #${escHtml(String(stats.rating?.rank || sum.rank))}</span>` : ""}
          ${esrbDesc ? `<span class="raw-chip"><b>分级说明</b>: ${escHtml(esrbDesc)}</span>` : ""}
          ${(triviaCnt || quoteCnt || connCnt) ? `<span class="raw-chip"><b>扩展内容</b>: 冷知识 ${triviaCnt} · 台词 ${quoteCnt} · 关联 ${connCnt}</span>` : ""}
          ${hdr.game_url ? `<a class="raw-chip" href="${escHtml(hdr.game_url)}" target="_blank" rel="noopener" style="color:var(--accent-2);text-decoration:none;">🔗 GameFAQs 原页 ↗</a>` : ""}
        </div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px;"><b>首发与跨平台概况：</b>${escHtml(firstRelSummary)}</div>
        <div class="gf-plat-strip"><span class="gf-plat-label">其他登录平台：</span>${otherPlatChips}</div>
        ${akaChips ? `<div class="raw-chips" style="margin-bottom:8px;">${akaChips}</div>` : ""}
        ${extraLoreHtml}
        ${(!compact && sum.description) ? `<div class="raw-syn-box" style="margin-top:8px;">${escHtml(sum.description)}</div>` : ""}
      </div>

      <div class="raw-card">
        <h4>开发团队 Credits（共 ${filterCredits ? shownCreditCnt : creditCnt} 项）</h4>
        ${creditsHtml}
      </div>

      <div class="raw-card">
        <h4>${filterReleases ? `当前平台发行履历（${escHtml(g.platform || "-")} · 共 ${releases.length} 条${allReleases.length > releases.length ? ` / 全平台共 ${allReleases.length} 条` : ""}）` : `全平台发行履历（共 ${allReleases.length} 条 · 当前平台 ${platReleases.length} 条）`}</h4>
        <div class="fs-table-wrap" style="max-height:200px;">
          <table class="fs-table">
            <thead><tr>${filterReleases ? "" : '<th style="width:92px;">平台</th>'}<th>版本标题</th><th style="width:60px;">区域</th><th style="width:98px;">发售日</th><th style="width:110px;">发行商</th><th style="width:105px;">编号</th><th style="width:65px;">分级</th></tr></thead>
            <tbody>${relRows}</tbody>
          </table>
        </div>
      </div>

      <div class="raw-card">
        <div class="ap-header-row">
          <h4 style="margin:0;">同好在玩 Also Playing（${alsoPlaying.length > shownAp.length ? `显示 ${shownAp.length} / 共 ${alsoPlaying.length} 项，完整见 Raw JSON` : `${alsoPlaying.length} 项`}）</h4>
          ${alsoPlaying.length && state.detailWork?.gamefaqs_key ? `<button id="${escHtml(apBtnId)}" class="btn btn-sm btn-ghost" type="button">🇯🇵 校准封面外链</button>` : ""}
        </div>
        ${alsoPlaying.length ? `<div class="ap-grid"${compact ? ' style="grid-template-columns:repeat(auto-fill,minmax(108px,1fr));"' : ""}>${apCardsHtml}</div>` : apCardsHtml}
      </div>
    `;
  }

  function renderDetailGfShowcase() {
    const w = state.detailWork;
    const box = $("detail-gf-showcase");
    const panel = box?.closest(".panel");
    if (panel) panel.classList.toggle("hidden", !uiPrefs.detailShowGf);
    const badge = $("detail-gf-badge");
    if (!box || !w) return;
    const gfObj = w.gamefaqs_data;
    if (!gfObj?.game) {
      if (badge) badge.textContent = "未关联";
      const firstRel = (w.releases || [])[0] || {};
      const q = (w.title_en || firstRel.clean_title_en || w.title_zh || "").trim();
      const sHref = q ? `https://gamefaqs.gamespot.com/search?game=${encodeURIComponent(q)}` : "https://gamefaqs.gamespot.com/";
      box.innerHTML = `
        <div class="muted">当前作品尚未关联 GameFAQs JSON。可通过油猴脚本「直传工作台」或右下方管理导入后在此直接查看评分、百分比统计与发行履历。</div>
        <div class="inline-row">
          <a class="btn btn-sm btn-ghost" href="${sHref}" target="_blank" rel="noopener">🔍 前往 GameFAQs 搜索 ↗</a>
          <button id="btn-showcase-open-gf" class="btn btn-sm btn-accent" type="button">管理 / 导入 GameFAQs</button>
        </div>
      `;
      const ob = $("btn-showcase-open-gf");
      if (ob) ob.onclick = openGfModal;
      return;
    }
    const g = gfObj.game;
    const sum = g.summary || {};
    const curNorm = normGfCreditPlat(g.platform);
    const curPlatReleases = (g.release_data || []).filter((rel) => {
      const p = rel?.canon_platform || rel?.platform;
      return !p || !curNorm || normGfCreditPlat(p) === curNorm;
    });
    const platRelDates = curPlatReleases
      .map((r) => ({ raw: String(r.release_date || ""), fmt: formatDisplayDate(r.release_date), reg: r.region || "" }))
      .filter((x) => /^\d{4}/.test(x.fmt))
      .sort((a, b) => a.raw.localeCompare(b.raw));
    const platFirst = platRelDates[0] || null;
    const datePart = platFirst
      ? `${platFirst.fmt}${platFirst.reg ? ` (${platFirst.reg})` : ""}`
      : (formatDisplayDate(sum.first_release) ? `${formatDisplayDate(sum.first_release)}${sum.first_release_region ? ` (${sum.first_release_region})` : ""}` : "");
    if (badge) badge.textContent = `${g.platform || ""} · #${gfObj.header?.gamefaqs_id || "-"}${datePart ? ` · ${datePart}` : ""}`;
    box.innerHTML = buildGfVisualHtml(gfObj, { compact: true, hideTopStrip: true, filterCredits: true, filterReleases: true, apBtnId: "btn-showcase-resolve-ap", maxReleases: 20, maxAp: 10 });
    wireGfVisualInteractions(box);
    const btn = $("btn-showcase-resolve-ap");
    if (btn) btn.onclick = () => resolveGamefaqsAlsoPlayingCovers(true);

    const alsoPlaying = Array.isArray(g.also_playing) ? g.also_playing : (Array.isArray(g.community_stats?.also_playing) ? g.community_stats.also_playing : []);
    const unresolvedAp = alsoPlaying.some((ap) => !ap?.ss_resolved && !ap?.local_cover_url && !ap?.cover_url);
    const gfKey = w.gamefaqs_key;
    if (gfKey && unresolvedAp && !apAutoResolvedKeys.has(gfKey)) {
      apAutoResolvedKeys.add(gfKey);
      resolveGamefaqsAlsoPlayingCovers(false);
    }
  }

  function renderGamefaqsRawVisual(gfObj) {
    const panel = $("raw-visual-panel");
    const g = gfObj?.game;
    if (!gfObj || !g) {
      panel.innerHTML = `<div class="raw-card"><span class="muted">当前作品暂无已绑定的 GameFAQs JSON 数据，可通过「直传/批量/管理导入」关联后查看。</span></div>`;
      return;
    }

    const alsoPlaying = Array.isArray(g.also_playing) ? g.also_playing : (Array.isArray(g.community_stats?.also_playing) ? g.community_stats.also_playing : []);
    const unresolvedAp = alsoPlaying.some((ap) => !ap?.ss_resolved && !ap?.local_cover_url && !ap?.cover_url);
    panel.innerHTML = buildGfVisualHtml(gfObj, { compact: false, filterReleases: false, apBtnId: "btn-raw-resolve-ap", maxReleases: 30, maxAp: Math.max(24, alsoPlaying.length) });
    wireGfVisualInteractions(panel);
    const resBtn = $("btn-raw-resolve-ap");
    if (resBtn) {
      resBtn.onclick = () => resolveGamefaqsAlsoPlayingCovers(true);
    }
    const gfKey = state.detailWork?.gamefaqs_key;
    if (gfKey && unresolvedAp && !apAutoResolvedKeys.has(gfKey)) {
      apAutoResolvedKeys.add(gfKey);
      resolveGamefaqsAlsoPlayingCovers(false);
    }
  }

  function renderRawVisual(rawObj) {
    const panel = $("raw-visual-panel");
    const jeu = rawObj?.response?.jeu || rawObj?.jeu || (rawObj?.id ? rawObj : null);
    if (!jeu) {
      panel.innerHTML = `<div class="raw-card"><span class="muted">当前作品暂无可用的 Raw ScreenScraper 数据。</span></div>`;
      return;
    }

    const noms = Array.isArray(jeu.noms) ? jeu.noms : [];
    const dates = Array.isArray(jeu.dates) ? jeu.dates : [];
    const syns = Array.isArray(jeu.synopsis) ? jeu.synopsis : [];
    const genres = Array.isArray(jeu.genres) ? jeu.genres : [];
    const roms = Array.isArray(jeu.roms) ? jeu.roms : [];
    const medias = Array.isArray(jeu.medias) ? jeu.medias : [];

    const inv = state.detailWork?.ss_metadata?.media_inventory || [];
    const dlSet = new Set(inv.filter((it) => it.downloaded).map((it) => `${it.raw_type || it.type}::${String(it.region || "wor").toLowerCase()}`));
    const dlByType = {};
    inv.filter((it) => it.downloaded).forEach((it) => {
      const k = it.raw_type || it.type || "other";
      dlByType[k] = (dlByType[k] || 0) + 1;
    });

    const typeCounts = {};
    const regCounts = {};
    let downloadedTotal = 0;
    medias.forEach((m) => {
      const t = String(m.type || "unknown");
      const r = String(m.region || "wor").toLowerCase();
      typeCounts[t] = (typeCounts[t] || 0) + 1;
      regCounts[r] = (regCounts[r] || 0) + 1;
      if (dlSet.has(`${t}::${r}`)) downloadedTotal++;
    });

    const dlPct = medias.length ? Math.round((downloadedTotal / medias.length) * 100) : 0;
    const noteRaw = Number(jeu.note?.text || 0);
    const notePct = Math.min(100, Math.max(0, Math.round((noteRaw / 20) * 100)));
    const dev = jeu.developpeur?.text || "-";
    const pub = jeu.editeur?.text || "-";
    const players = jeu.joueurs?.text || "-";

    const maxTypeCnt = Math.max(1, ...Object.values(typeCounts));
    const typeRowsHtml = Object.entries(typeCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([t, cnt]) => {
        const dlCnt = Math.min(cnt, dlByType[t] || 0);
        const wAll = Math.round((cnt / maxTypeCnt) * 100);
        const wDl = Math.round((dlCnt / maxTypeCnt) * 100);
        return `
          <div class="bar-row">
            <span title="${escHtml(t)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(t)}</span>
            <div class="bar-track" title="本地已下载 ${dlCnt} / Raw 共 ${cnt}">
              <div class="bar-fill" style="width:${wAll}%;opacity:0.35;"></div>
              <div class="bar-fill-dl" style="width:${wDl}%;"></div>
            </div>
            <span class="muted" style="text-align:right;">${dlCnt}/${cnt}</span>
          </div>
        `;
      }).join("") || `<div class="muted">无媒体记录</div>`;

    const maxRegCnt = Math.max(1, ...Object.values(regCounts));
    const regRowsHtml = Object.entries(regCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([r, cnt]) => {
        const w = Math.round((cnt / maxRegCnt) * 100);
        return `
          <div class="bar-row">
    <span>${escHtml(regionDisplayLabel(r))}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${w}%;"></div></div>
            <span class="muted" style="text-align:right;">${cnt} 项</span>
          </div>
        `;
      }).join("") || `<div class="muted">无区域分布</div>`;

    const nomsHtml = noms.map((n) => `<span class="raw-chip"><b>${escHtml(String(n.region || "").toUpperCase())}</b>: ${escHtml(n.text || "")}</span>`).join("") || `<span class="muted">无</span>`;
    const datesHtml = dates.map((d) => `<span class="raw-chip"><b>${escHtml(String(d.region || "").toUpperCase())}</b>: ${escHtml(d.text || "")}</span>`).join("") || `<span class="muted">无</span>`;
    const genresHtml = genres.map((g) => {
      const gName = (g.noms || []).find((x) => x.langue === "en" || x.langue === "zh")?.text || g.noms?.[0]?.text || "";
      return gName ? `<span class="tag">${escHtml(gName)}</span>` : "";
    }).join("") || `<span class="muted">无</span>`;

    const synHtml = syns.slice(0, 4).map((s) => `
      <div class="raw-syn-box"><b>[${escHtml(String(s.langue || "").toUpperCase())}]</b> ${escHtml(s.text || "")}</div>
    `).join("") || `<div class="muted">暂无多语言简介</div>`;

    const localCrcs = new Set((state.detailWork?.releases || []).map((r) => String(r.crc32 || "").toLowerCase()).filter(Boolean));
    const localSha1s = new Set((state.detailWork?.releases || []).map((r) => String(r.sha1 || "").toLowerCase()).filter(Boolean));
    const romRowsHtml = roms.slice(0, 30).map((r) => {
      const crc = String(r.romcrc || "").toLowerCase();
      const sha1 = String(r.romsha1 || "").toLowerCase();
      const hit = (crc && localCrcs.has(crc)) || (sha1 && localSha1s.has(sha1));
      const sz = Number(r.romtaille || 0);
      return `
        <tr>
          <td>${hit ? `<span class="tag ok">本地命中</span> ` : ""}${escHtml(r.romfilename || "-")}</td>
          <td>${sz ? fmtBytes(sz) : "-"}</td>
          <td><code>${escHtml((r.romcrc || "-").toUpperCase())}</code></td>
          <td><code>${escHtml((r.romsha1 || "-").slice(0, 12).toUpperCase())}</code></td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="4" class="muted">Raw JSON 中无 ROM 指纹记录</td></tr>`;

    panel.innerHTML = `
      <div class="raw-kpi-grid">
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">ScreenScraper ID &amp; 评分</div>
          <div class="raw-kpi-val">#${escHtml(jeu.id || "-")} · ${noteRaw ? `${noteRaw}/20` : "暂无评分"}</div>
          <div class="bar-track" style="margin-top:6px;"><div class="bar-fill" style="width:${notePct}%;"></div></div>
        </div>
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">媒体资产落盘率（绿=本地 / 橙=Raw）</div>
          <div class="raw-kpi-val">${downloadedTotal} / ${medias.length} (${dlPct}%)</div>
          <div class="bar-track" style="margin-top:6px;"><div class="bar-fill-dl" style="width:${dlPct}%;"></div></div>
        </div>
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">多语言条目</div>
          <div class="raw-kpi-val">${noms.length} 名称 · ${syns.length} 简介</div>
          <div class="raw-kpi-sub">开发: ${escHtml(dev)} · 发行: ${escHtml(pub)}</div>
        </div>
        <div class="raw-kpi-card">
          <div class="raw-kpi-label">ROM 指纹 / 人数</div>
          <div class="raw-kpi-val">${roms.length} 个指纹 · ${escHtml(players)} 人</div>
          <div class="raw-kpi-sub">覆盖 ${Object.keys(regCounts).length} 个区域</div>
        </div>
      </div>

      <div class="raw-two-col">
        <div class="raw-card">
          <h4>媒体类型分布（本地已下 / Raw 总量）</h4>
          ${typeRowsHtml}
        </div>
        <div class="raw-card">
          <h4>各区域素材覆盖数量</h4>
          ${regRowsHtml}
        </div>
      </div>

      <div class="raw-card">
        <h4>多语言标题、发售日与类型</h4>
        <div class="raw-chips" style="margin-bottom:8px;">${nomsHtml}</div>
        <div class="raw-chips" style="margin-bottom:8px;">${datesHtml}</div>
        <div class="raw-chips">${genresHtml}</div>
        ${synHtml}
      </div>

      <div class="raw-card">
        <h4>Raw ROM 指纹清单（共 ${roms.length} 条${roms.length > 30 ? "，仅显示前 30 条" : ""}）</h4>
        <div class="fs-table-wrap" style="max-height:220px;">
          <table class="fs-table">
            <thead><tr><th>ROM 文件名</th><th style="width:90px;">大小</th><th style="width:100px;">CRC32</th><th style="width:130px;">SHA1 前缀</th></tr></thead>
            <tbody>${romRowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  async function openRawAndAuditModal(preferredSource = "") {
    if (!state.detailWork) return;
    const wk = state.detailWork.work_key;
    $("raw-modal").classList.remove("hidden");
    $("raw-modal-title").textContent = `原始数据查看与可视化 · ${displayTitle(state.detailWork)}`;
    $("raw-action-msg").textContent = "";

    rawViewState.ssRaw = null;
    rawViewState.gfRaw = state.detailWork.gamefaqs_data || null;
    rawViewState.ssErr = "";
    rawViewState.gfErr = "";
    rawViewState.auditHtml = state.detailWork.ss_game_id ? "正在审计 ScreenScraper..." : "当前作品尚未绑定 ScreenScraper ID";
    rawViewState.gfAuditHtml = state.detailWork.gamefaqs_key
      ? `<div><b>GameFAQs 档案</b>：✅ <code>${escHtml(state.detailWork.gamefaqs_key)}.json</code>${state.detailWork.gamefaqs_data?.header?.game_url ? ` · <a href="${escHtml(state.detailWork.gamefaqs_data.header.game_url)}" target="_blank" rel="noopener" style="color:var(--accent-2);">打开原页面 ↗</a>` : ""}</div>`
      : "当前作品尚未关联 GameFAQs JSON";

    if (preferredSource) {
      rawViewState.source = preferredSource;
    } else if (!state.detailWork.ss_game_id && rawViewState.gfRaw) {
      rawViewState.source = "gf";
    } else {
      rawViewState.source = "ss";
    }
    rawViewState.mode = "visual";
    $("raw-visual-panel").innerHTML = `<div class="muted">正在加载并解析数据...</div>`;
    updateRawModalView();

    if (state.detailWork.ss_game_id) {
      try {
        const audit = await api(`/api/v2/works/${encodeURIComponent(wk)}/audit`, { method: "POST" });
        rawViewState.auditHtml = `
          <div><b>SS Raw 缓存</b>：${audit.has_raw ? `✅ ${escHtml(audit.raw_file)}` : "❌ 暂无 raw JSON"} · <b>metadata.json</b>：${audit.has_metadata ? "✅ 存在" : "❌ 缺失"}</div>
          <div><b>缺口</b>：缺失文本字段 [${escHtml((audit.missing_fields || []).join(", ") || "无")}] · 未入库文件 ${audit.unmarked_files?.length || 0} 个 · 缺尺寸图片 ${audit.missing_dimensions?.length || 0} 张 · 0 字节残文件 ${audit.zero_byte_files?.length || 0} 个 · 目标区域待下媒体 ${audit.missing_media_count || 0} 个</div>
        `;
      } catch (err) {
        rawViewState.auditHtml = `SS 审计失败: ${escHtml(err.message)}`;
      }
    }

    try {
      const rawRes = await api(`/api/v2/works/${encodeURIComponent(wk)}/raw`);
      rawViewState.ssRaw = rawRes.raw || null;
      if (rawRes.gamefaqs) rawViewState.gfRaw = rawRes.gamefaqs;
      if (rawRes.gamefaqs_file) {
        const gfUrl = rawRes.gamefaqs?.header?.game_url;
        rawViewState.gfAuditHtml = `<div><b>GameFAQs 档案</b>：✅ <code>${escHtml(rawRes.gamefaqs_file)}</code>${gfUrl ? ` · <a href="${escHtml(gfUrl)}" target="_blank" rel="noopener" style="color:var(--accent-2);">打开原页面 ↗</a>` : ""}</div>`;
      }
      if (!preferredSource && !rawViewState.ssRaw && rawViewState.gfRaw) {
        rawViewState.source = "gf";
      }
    } catch (err) {
      rawViewState.ssErr = `未能加载 Raw JSON：${err.message}`;
    }
    updateRawModalView();
  }

  async function runWorkBackfill(downloadMissing) {
    if (!state.detailWork) return;
    const wk = state.detailWork.work_key;
    const msg = $("raw-action-msg");
    msg.textContent = downloadMissing ? "正在离线回填并补下载缺失媒体..." : "正在执行零配额离线回填...";
    try {
      const res = await api(`/api/v2/works/${encodeURIComponent(wk)}/backfill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ download_missing: Boolean(downloadMissing) }),
      });
      state.cacheBust = Date.now();
      await openDetail(wk);
      await openRawAndAuditModal();
      $("raw-action-msg").textContent = `完成！修复记录 ${res.fixed_file_records} 条，清理残文件 ${res.cleaned_zero_files} 个，补下媒体 ${res.downloaded_count} 个`;
    } catch (err) {
      msg.textContent = `回填失败: ${err.message}`;
    }
  }

  // -------------------------------------------------------------------------
  // GameFAQs 导入、绑定与封面缓存弹窗
  // -------------------------------------------------------------------------
  async function openGfModal() {
    $("gf-modal").classList.remove("hidden");
    await loadGfList();
  }

  async function loadGfList() {
    const tbody = $("gf-tbody");
    const status = $("gf-status");
    const st = $("gf-filter-status").value;
    const q = ($("gf-search").value || "").trim().toLowerCase();
    status.textContent = "加载中...";
    try {
      const res = await api(`/api/v2/gamefaqs?status=${encodeURIComponent(st)}`);
      state.gfItems = res.items || [];
      const rows = state.gfItems.filter((it) => !q || it.title.toLowerCase().includes(q) || it.platform.toLowerCase().includes(q));
      status.textContent = `共 ${rows.length} 条 GameFAQs 档案（库目录：RetroGameLib/gamefaqs/）`;
      tbody.innerHTML = "";
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:24px;">暂无匹配的 GameFAQs 数据，可点击右上角「导入 GameFAQs JSON」</td></tr>`;
        return;
      }
      rows.forEach((it) => {
        const tr = document.createElement("tr");
        const bindInfo = it.bound && it.mapping
          ? `<span class="tag ok">已绑 ${it.mapping.ss_platform || ""} #${it.mapping.ss_id || ""}</span>`
          : `<span class="tag warn">未绑定</span>`;
        const canBindCur = state.page === "detail" && state.detailWork && state.detailWork.ss_game_id;
        tr.innerHTML = `
          <td><div><b>${escHtml(it.title)}</b></div><div class="muted">${escHtml(it.filename)}</div></td>
          <td>${escHtml(it.platform)}</td>
          <td>${it.script_version ? `<span class="tag ${it.is_outdated ? "warn" : "ok"}">v${escHtml(it.script_version)}${it.is_outdated ? " 旧版" : ""}</span>` : `<span class="tag warn">未知</span>`}</td>
          <td>${bindInfo}</td>
          <td style="text-align:right; white-space:nowrap;">
            ${canBindCur ? `<button class="btn btn-sm btn-accent btn-gf-bind-cur" type="button">绑到当前游戏</button>` : ""}
            <button class="btn btn-sm btn-ghost btn-gf-del" type="button">删除</button>
          </td>
        `;
        const bindBtn = tr.querySelector(".btn-gf-bind-cur");
        if (bindBtn) {
          bindBtn.onclick = async () => {
            await api("/api/v2/gamefaqs/bind", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ work_key: state.detailWork.work_key, gf_key: it.key }),
            });
            $("gf-modal").classList.add("hidden");
            await openDetail(state.detailWork.work_key);
          };
        }
        tr.querySelector(".btn-gf-del").onclick = async () => {
          if (!confirm(`确定删除 GameFAQs 条目「${it.title}」吗？`)) return;
          await api("/api/v2/gamefaqs/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: it.key }),
          });
          await loadGfList();
        };
        tbody.appendChild(tr);
      });
    } catch (err) {
      status.textContent = `加载失败: ${err.message}`;
    }
  }

  async function importGfFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const status = $("gf-status");
    let okCount = 0;
    for (const f of files) {
      try {
        const text = await f.text();
        const jsonObj = JSON.parse(text);
        await api("/api/v2/gamefaqs/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(jsonObj),
        });
        okCount++;
      } catch (err) {
        alert(`导入 ${f.name} 失败: ${err.message}`);
      }
    }
    $("gf-import-file").value = "";
    status.textContent = `成功导入 ${okCount}/${files.length} 个 GameFAQs JSON`;
    await loadGfList();
    if (state.detailWork) await populateDetailGfSelect();
  }

  async function openSsMgrModal() {
    $("ss-mgr-modal").classList.remove("hidden");
    await loadSsArchivesList();
  }

  async function loadSsArchivesList() {
    const tbody = $("ss-mgr-tbody");
    const status = $("ss-mgr-status");
    const st = $("ss-mgr-filter-status").value;
    const q = ($("ss-mgr-search").value || "").trim().toLowerCase();
    status.textContent = "加载中...";
    try {
      const res = await api(`/api/v2/ss/archives?status=${encodeURIComponent(st)}`);
      state.ssArchives = res.items || [];
      const rows = state.ssArchives.filter((it) => {
        if (!q) return true;
        return String(it.title || "").toLowerCase().includes(q)
          || String(it.subtitle || "").toLowerCase().includes(q)
          || String(it.platform || "").toLowerCase().includes(q)
          || String(it.ss_id || "").toLowerCase().includes(q);
      });
      const rawCnt = rows.filter((r) => r.has_raw).length;
      status.textContent = `共 ${rows.length} 条 ScreenScraper 档案（已含 Raw JSON ${rawCnt} 条 · 目录：RetroGameLib/raw/ 与 media/）`;
      tbody.innerHTML = "";
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:24px;">暂无匹配的 ScreenScraper 档案，可点击右上角「导入 ScreenScraper JSON」</td></tr>`;
        return;
      }
      rows.forEach((it) => {
        const tr = document.createElement("tr");
        const bindInfo = it.bound
          ? `<span class="tag ok" title="${escHtml(it.bound_work_key)}">已绑 ${escHtml(it.bound_title || it.ss_id)}</span>`
          : `<span class="tag warn">未绑定</span>`;
        const canBindCur = state.page === "detail" && state.detailWork;
        const metaInfo = `#${escHtml(it.ss_id)} · ${it.media_downloaded ?? 0}/${it.media_total ?? 0} 媒体`;
        tr.innerHTML = `
          <td>
            <div><b>${escHtml(it.title)}</b>${it.rating_10 ? ` <span class="tag">${escHtml(it.rating_10)}</span>` : ""}</div>
            <div class="muted">${escHtml(it.filename)}${it.subtitle && it.subtitle !== it.title ? ` · ${escHtml(it.subtitle)}` : ""}</div>
          </td>
          <td>${escHtml(it.platform)}</td>
          <td>
            <div><code>${metaInfo}</code></div>
            <div class="muted">${it.has_raw ? "Raw ✅" : "仅 metadata"}</div>
          </td>
          <td>${bindInfo}</td>
          <td style="text-align:right; white-space:nowrap;">
            ${it.has_raw ? `<button class="btn btn-sm btn-ghost btn-ss-backfill-one" type="button">回填</button>` : ""}
            ${canBindCur ? `<button class="btn btn-sm btn-accent btn-ss-bind-cur" type="button">绑到当前游戏</button>` : ""}
            ${it.has_raw ? `<button class="btn btn-sm btn-ghost btn-ss-del" type="button">删除</button>` : ""}
          </td>
        `;
        const bfBtn = tr.querySelector(".btn-ss-backfill-one");
        if (bfBtn) {
          bfBtn.onclick = async () => {
            bfBtn.disabled = true;
            try {
              const bRes = await api("/api/v2/ss/archives/backfill", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ platform: it.platform, ss_id: it.ss_id }),
              });
              status.textContent = `已完成 ${it.platform}/${it.ss_id} 离线回填（修复文件 ${bRes.fixed_files ?? 0}）`;
              await loadSsArchivesList();
            } finally {
              bfBtn.disabled = false;
            }
          };
        }
        const bindBtn = tr.querySelector(".btn-ss-bind-cur");
        if (bindBtn) {
          bindBtn.onclick = async () => {
            await api(`/api/v2/works/${encodeURIComponent(state.detailWork.work_key)}/bind`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "bind", ss_game_id: it.ss_id }),
            });
            $("ss-mgr-modal").classList.add("hidden");
            await openDetail(state.detailWork.work_key);
          };
        }
        const delBtn = tr.querySelector(".btn-ss-del");
        if (delBtn) {
          delBtn.onclick = async () => {
            if (!confirm(`确定删除 Raw JSON「${it.filename}」吗？（不会删除已下载的媒体图片）`)) return;
            await api("/api/v2/ss/archives/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ key: it.key, platform: it.platform, ss_id: it.ss_id }),
            });
            await loadSsArchivesList();
          };
        }
        tbody.appendChild(tr);
      });
    } catch (err) {
      status.textContent = `加载失败: ${err.message}`;
    }
  }

  async function importSsArchiveFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const status = $("ss-mgr-status");
    let okCount = 0;
    for (const f of files) {
      try {
        const text = await f.text();
        const jsonObj = JSON.parse(text);
        await api("/api/v2/ss/archives/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: f.name, data: jsonObj }),
        });
        okCount++;
      } catch (err) {
        alert(`导入 ${f.name} 失败: ${err.message}`);
      }
    }
    $("ss-mgr-import-file").value = "";
    status.textContent = `成功导入 ${okCount}/${files.length} 个 ScreenScraper Raw JSON`;
    await loadSsArchivesList();
  }

  async function backfillAllSsArchives() {
    const status = $("ss-mgr-status");
    status.textContent = "正在离线回填所有 Raw JSON 的 metadata 与媒体索引...";
    try {
      const res = await api("/api/v2/ss/archives/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      status.textContent = `离线回填完成：共处理 ${res.processed ?? 0}/${res.total ?? 0} 个 Raw 档案`;
      await loadSsArchivesList();
    } catch (err) {
      status.textContent = `离线回填失败: ${err.message}`;
    }
  }

  async function resolveAllAlsoPlayingCovers() {
    const status = $("gf-status");
    status.textContent = "正在整理 GameFAQs 与 Also Playing 外链封面索引（不下载图片到磁盘）...";
    try {
      const res = await api("/api/v2/gamefaqs/resolve-playing-covers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ download_remote: false }),
      });
      status.textContent = `外链整理完成：共 ${res.total} 项（外链直接可用 ${res.linked_count ?? 0}，已有本地 ${res.cached_count}，未落盘下载）`;
    } catch (err) {
      status.textContent = `处理失败: ${err.message}`;
    }
  }

  // -------------------------------------------------------------------------
  // Miximage 四图布局调校与实机应用效果预览工作室
  // -------------------------------------------------------------------------
  const MIX_LAYER_META = {
    screenshot: { label: "实机截图", badge: "screenshot", color: "#38bdf8" },
    box: { label: "盒装封面", badge: "box", color: "#e07343" },
    support: { label: "卡带/光盘", badge: "support", color: "#34d399" },
    wheel: { label: "标题 Logo", badge: "wheel", color: "#f0b875" },
  };
  const MIX_ANCHORS = [
    ["top-left", "↖"], ["top-center", "↑"], ["top-right", "↗"],
    ["middle-left", "←"], ["center", "✚"], ["middle-right", "→"],
    ["bottom-left", "↙"], ["bottom-center", "↓"], ["bottom-right", "↘"],
  ];
  const MIX_PRESETS = {
    default: null, // 由后端 default_layout 提供
    compact_square: {
      canvas_width: 960,
      canvas_height: 720,
      layers: {
        screenshot: { visible: true, z: 1, anchor: "top-center", x: 0, y: 120, max_w: 640, max_h: 460, radius: 18, border_width: 2, border_alpha: 55, shadow_x: 0, shadow_y: 14, shadow_blur: 20, shadow_alpha: 150 },
        box: { visible: true, z: 2, anchor: "bottom-left", x: 64, y: 40, max_w: 330, max_h: 410, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 8, shadow_y: 16, shadow_blur: 20, shadow_alpha: 175 },
        support: { visible: true, z: 3, anchor: "bottom-right", x: 96, y: 34, max_w: 215, max_h: 200, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 4, shadow_y: 12, shadow_blur: 14, shadow_alpha: 160 },
        wheel: { visible: true, z: 4, anchor: "top-center", x: 0, y: 18, max_w: 500, max_h: 135, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 0, shadow_y: 8, shadow_blur: 12, shadow_alpha: 145 },
      },
    },
    centered_logo: {
      canvas_width: 960,
      canvas_height: 720,
      layers: {
        screenshot: { visible: true, z: 1, anchor: "top-center", x: 0, y: 134, max_w: 710, max_h: 500, radius: 20, border_width: 2, border_alpha: 60, shadow_x: 0, shadow_y: 16, shadow_blur: 22, shadow_alpha: 155 },
        box: { visible: true, z: 2, anchor: "bottom-left", x: 32, y: 24, max_w: 320, max_h: 400, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 8, shadow_y: 18, shadow_blur: 22, shadow_alpha: 175 },
        support: { visible: true, z: 3, anchor: "bottom-right", x: 56, y: 22, max_w: 225, max_h: 205, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 4, shadow_y: 12, shadow_blur: 14, shadow_alpha: 160 },
        wheel: { visible: true, z: 4, anchor: "top-center", x: 0, y: 16, max_w: 560, max_h: 145, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 0, shadow_y: 8, shadow_blur: 12, shadow_alpha: 150 },
      },
    },
    showcase_bigbox: {
      canvas_width: 960,
      canvas_height: 720,
      layers: {
        screenshot: { visible: true, z: 1, anchor: "top-right", x: 34, y: 130, max_w: 610, max_h: 450, radius: 16, border_width: 2, border_alpha: 50, shadow_x: 0, shadow_y: 16, shadow_blur: 20, shadow_alpha: 150 },
        box: { visible: true, z: 2, anchor: "bottom-left", x: 28, y: 28, max_w: 410, max_h: 490, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 10, shadow_y: 18, shadow_blur: 24, shadow_alpha: 185 },
        support: { visible: true, z: 3, anchor: "bottom-right", x: 64, y: 26, max_w: 230, max_h: 210, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 4, shadow_y: 12, shadow_blur: 14, shadow_alpha: 160 },
        wheel: { visible: true, z: 4, anchor: "top-left", x: 40, y: 20, max_w: 480, max_h: 145, radius: 0, border_width: 0, border_alpha: 0, shadow_x: 0, shadow_y: 8, shadow_blur: 12, shadow_alpha: 140 },
      },
    },
  };

  const mixStudio = {
    workingLayout: null,
    loadedBaselineLayout: null,
    loadedGameKey: "",
    layout: null, // server base_layout
    savedGlobalLayout: null,
    defaultLayout: null,
    profilesCfg: null,
    defaultProfiles: null,
    profilesMeta: {},
    profileOrder: [],
    rebuildPlatformPinned: false,
    bezels: [],
    activeLayer: "box",
    activeTab: "editor",
    guideMode: "active",
    samplePlatform: "",
    samplePlatforms: [],
    samples: [],
    allSamples: [],
    currentSample: null, // { platform_id, ss_game_id, region, title, platform_short, fanart_url, matched_profile, support_list, has_game_layout }
    images: { screenshot: null, box: null, support: null, wheel: null },
    cropCache: { key: "", canvas: null, info: null },
    customImagesB64: {},
    rects: {}, // { [key]: { px, py, w, h, rx, ry, rw, rh, alignX, alignY, handleX, handleY } }
    drag: null,
    pilTimer: null,
    configV2: null,
    serverPreview: { token: 0, loading: false, img: null, dataUrl: "", layout: null, recipe: null, ms: 0, error: "" },
    previewTimer: null,
    sourceAvailability: {},
    layerRegions: {},
    savedSnapshot: "",
    history: [],
    future: [],
    lastHistoryAt: 0,
    searchTimer: null,
  };

  function getActiveMixPlatformId() {
    return String(mixStudio.currentSample?.platform_id || mixStudio.samplePlatform || "").trim().toLowerCase();
  }

  function ensureLayerAlignFields(layoutObj) {
    if (!layoutObj || typeof layoutObj !== "object") return layoutObj;
    const defLayers = mixStudio.defaultLayout?.layers || {};
    const layers = layoutObj.layers || {};
    Object.keys(MIX_LAYER_META).forEach((k) => {
      if (!layers[k]) return;
      if (!layers[k].align_x) layers[k].align_x = defLayers[k]?.align_x || (k === "box" || k === "wheel" ? "left" : k === "support" ? "right" : "center");
      if (!layers[k].align_y) layers[k].align_y = defLayers[k]?.align_y || (k === "box" || k === "support" ? "bottom" : k === "wheel" ? "top" : "middle");
    });
    return layoutObj;
  }

  function mergeMixLayoutClient(baseLayout, diff) {
    const out = cloneJson(baseLayout || mixStudio.defaultLayout || {});
    if (!diff || typeof diff !== "object") return ensureLayerAlignFields(out);
    if (diff.canvas_width) out.canvas_width = diff.canvas_width;
    if (diff.canvas_height) out.canvas_height = diff.canvas_height;
    out.layers = out.layers || {};
    const dLayers = diff.layers || {};
    Object.keys(dLayers).forEach((k) => {
      if (dLayers[k] && typeof dLayers[k] === "object") {
        out.layers[k] = { ...(out.layers[k] || {}), ...cloneJson(dLayers[k]) };
      }
    });
    return ensureLayerAlignFields(out);
  }

  function getActiveMixLayout() {
    if (mixStudio.workingLayout) return mixStudio.workingLayout;
    return mixStudio.serverPreview?.layout || mixStudio.layout || mixStudio.defaultLayout;
  }

  function setActiveMixLayout(newLayout) {
    mixStudio.workingLayout = ensureLayerAlignFields(cloneJson(newLayout || mixStudio.defaultLayout || {}));
  }

  function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function setMixStatus(text) {
    const el = $("mix-studio-status");
    if (el) el.textContent = text;
  }

  function computeMixAnchoredPos(cw, ch, w, h, anchor, x, y) {
    const anc = MIX_ANCHORS.some(([k]) => k === anchor) ? anchor : "top-left";
    const [vp, hp] = anc === "center" ? ["middle", "center"] : anc.split("-");
    let px = x;
    if (hp === "center") px = Math.round((cw - w) / 2) + x;
    else if (hp === "right") px = cw - w - x;

    let py = y;
    if (vp === "middle") py = Math.round((ch - h) / 2) + y;
    else if (vp === "bottom") py = ch - h - y;
    return [px, py];
  }

  function computeMixRegionRect(cw, ch, key, cfg) {
    if (!cfg) return [0, 0, 100, 100];
    const scale = key === "screenshot"
      ? Math.max(0.6, Math.min(1.6, Number(cfg.mask_scale || 100) / 100))
      : 1;
    let rw = Math.max(24, Math.round(Number(cfg.max_w || 100) * scale));
    if (key === "support" && (mixStudio.rects?.support?.rw || 0) > rw) {
      rw = mixStudio.rects.support.rw;
    }
    const rh = Math.max(24, Math.round(Number(cfg.max_h || 100) * scale));
    const [rx, ry] = computeMixAnchoredPos(cw, ch, rw, rh, cfg.anchor, Number(cfg.x || 0), Number(cfg.y || 0));
    return [rx, ry, rw, rh];
  }

  function alignRectInRegion(rx, ry, rw, rh, w, h, alignX, alignY) {
    let px = rx + Math.round((rw - w) / 2);
    if (alignX === "left") px = rx;
    else if (alignX === "right") px = rx + (rw - w);

    let py = ry + Math.round((rh - h) / 2);
    if (alignY === "top") py = ry;
    else if (alignY === "bottom") py = ry + (rh - h);
    return [px, py];
  }

  function getLayerBoxSize(key) {
    const rect = mixStudio.rects?.[key];
    if (rect && rect.rw > 0 && rect.rh > 0) return [rect.rw, rect.rh];
    const cfg = getActiveMixLayout()?.layers?.[key];
    if (!cfg) return [100, 100];
    const scale = Math.max(0.6, Math.min(1.6, Number(cfg.mask_scale || 100) / 100));
    return [
      Math.max(24, Math.round(Number(cfg.max_w || 100) * scale)),
      Math.max(24, Math.round(Number(cfg.max_h || 100) * scale)),
    ];
  }

  function boxesToRects(boxes) {
    const out = {};
    Object.entries(boxes || {}).forEach(([key, b]) => {
      if (!b || !b.w || !b.h) return;
      out[key] = {
        px: b.x,
        py: b.y,
        w: b.w,
        h: b.h,
        rx: b.region_x ?? b.x,
        ry: b.region_y ?? b.y,
        rw: b.region_w ?? b.w,
        rh: b.region_h ?? b.h,
        alignX: b.align_x || "center",
        alignY: b.align_y || "middle",
        handleX: (b.region_x ?? b.x) + (b.region_w ?? b.w),
        handleY: (b.region_y ?? b.y) + (b.region_h ?? b.h),
        visible: b.visible,
        hasImage: b.has_image,
      };
    });
    return out;
  }

  function syncRectFromWorkingLayer(key) {
    const lay = getActiveMixLayout();
    const cfg = lay?.layers?.[key];
    const r = mixStudio.rects?.[key];
    if (!lay || !cfg || !r) return;
    const cw = lay.canvas_width || 960;
    const ch = lay.canvas_height || 720;
    const [rx, ry, rw, rh] = computeMixRegionRect(cw, ch, key, cfg);
    r.rx = rx;
    r.ry = ry;
    r.rw = rw;
    r.rh = rh;
    r.alignX = cfg.align_x || "center";
    r.alignY = cfg.align_y || "middle";
    const [px, py] = alignRectInRegion(rx, ry, rw, rh, r.w, r.h, r.alignX, r.alignY);
    r.px = px;
    r.py = py;
    r.handleX = rx + rw;
    r.handleY = ry + rh;
  }

  function getPreviewLayout() {
    return getActiveMixLayout() || mixStudio.serverPreview?.layout;
  }

  function resetMixServerPreview() {
    const token = (mixStudio.serverPreview?.token || 0) + 1;
    mixStudio.serverPreview = {
      token,
      loading: false,
      img: null,
      dataUrl: "",
      layout: null,
      recipe: null,
      ms: 0,
      error: "",
    };
    mixStudio.rects = {};
  }

  function composeMixToCanvas(canvasEl, { showOverlays = true } = {}) {
    const effective = getPreviewLayout();
    if (!canvasEl || !effective) return;
    const cw = effective.canvas_width || 960;
    const ch = effective.canvas_height || 720;
    if (canvasEl.width !== cw) canvasEl.width = cw;
    if (canvasEl.height !== ch) canvasEl.height = ch;
    const ctx = canvasEl.getContext("2d");
    ctx.clearRect(0, 0, cw, ch);

    const previewImg = mixStudio.serverPreview?.img;
    if (previewImg) {
      ctx.drawImage(previewImg, 0, 0, cw, ch);
    } else {
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      ctx.font = "16px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(mixStudio.serverPreview?.loading ? "服务端渲染中..." : "等待服务端渲染", cw / 2, ch / 2);
      ctx.textAlign = "start";
    }
    if (!showOverlays) return;

    const guideMode = $("mix-guide-mode")?.value || mixStudio.guideMode || "active";
    const rects = mixStudio.rects || {};

    // 辅助线与区域框绘制（精确反映 960x720 内每层的区域框与对齐方式）
    if (guideMode !== "off") {
      ctx.save();
      if (guideMode === "safe") {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        [cw / 3, (cw * 2) / 3].forEach((gx) => {
          ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, ch); ctx.stroke();
        });
        [ch / 3, (ch * 2) / 3].forEach((gy) => {
          ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(cw, gy); ctx.stroke();
        });
      }
      if (guideMode === "active" || guideMode === "safe") {
        ctx.strokeStyle = "rgba(240, 184, 117, 0.34)";
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.beginPath(); ctx.moveTo(cw / 2, 0); ctx.lineTo(cw / 2, ch); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, ch / 2); ctx.lineTo(cw, ch / 2); ctx.stroke();
      }
      if (guideMode === "all" || guideMode === "safe") {
        const sqLeft = (cw - ch) / 2;
        ctx.strokeStyle = "rgba(56, 189, 248, 0.42)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([8, 6]);
        ctx.strokeRect(sqLeft, 2, ch, ch - 4);
        ctx.fillStyle = "rgba(56, 189, 248, 0.85)";
        ctx.font = "12px sans-serif";
        ctx.fillText("1:1 中心平衡区", sqLeft + 8, 18);
      }

      const drawKeys = guideMode === "active" ? [mixStudio.activeLayer] : Object.keys(MIX_LAYER_META);
      drawKeys.forEach((key) => {
        const meta = MIX_LAYER_META[key];
        const cfg = effective.layers?.[key];
        if (!meta || !cfg || !cfg.visible) return;
        const r = rects[key];
        const [rx, ry, rw, rh] = r && r.rw > 0
          ? [r.rx, r.ry, r.rw, r.rh]
          : computeMixRegionRect(cw, ch, key, cfg);
        const isActive = key === mixStudio.activeLayer;
        ctx.save();
        if (isActive) {
          ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
          ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.strokeStyle = isActive ? "#38bdf8" : `${meta.color}77`;
        ctx.lineWidth = isActive ? 2 : 1;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(rx, ry, rw, rh);
        // 角落刻度标
        if (isActive) {
          const tick = 10;
          ctx.setLineDash([]);
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(rx, ry + tick); ctx.lineTo(rx, ry); ctx.lineTo(rx + tick, ry);
          ctx.moveTo(rx + rw - tick, ry); ctx.lineTo(rx + rw, ry); ctx.lineTo(rx + rw, ry + tick);
          ctx.moveTo(rx, ry + rh - tick); ctx.lineTo(rx, ry + rh); ctx.lineTo(rx + tick, ry + rh);
          ctx.stroke();

          const ax = cfg.align_x || r?.alignX || "center";
          const ay = cfg.align_y || r?.alignY || "middle";
          const tag = `区域 ${meta.label} (${rx},${ry}) ${rw}×${rh} [${ax}/${ay}]`;
          ctx.font = "bold 11px monospace";
          const tw = ctx.measureText(tag).width + 12;
          const ty = ry >= 24 ? ry - 22 : ry + 4;
          ctx.fillStyle = "rgba(12, 18, 24, 0.88)";
          ctx.fillRect(Math.max(4, rx), ty, tw, 18);
          ctx.fillStyle = "#7dd3fc";
          ctx.fillText(tag, Math.max(4, rx) + 6, ty + 13);

          // 右下角缩放区域框尺寸手柄
          ctx.fillStyle = "#e07343";
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(rx + rw, ry + rh, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      });
      ctx.restore();
    }

    // 实际渲染图轮廓框
    if ($("chk-mix-boxes")?.checked) {
      Object.entries(rects).forEach(([key, r]) => {
        const meta = MIX_LAYER_META[key];
        if (!meta) return;
        const isActive = key === mixStudio.activeLayer;
        ctx.save();
        ctx.strokeStyle = isActive ? "#e07343" : `${meta.color}66`;
        ctx.lineWidth = isActive ? 1.8 : 1;
        ctx.setLineDash(isActive ? [2, 2] : [3, 4]);
        ctx.strokeRect(r.px, r.py, r.w, r.h);
        if (isActive && guideMode === "off") {
          ctx.fillStyle = "#e07343";
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(r.handleX, r.handleY, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      });
    }
  }

  function renderMixCleanDataUrl() {
    if (mixStudio.serverPreview?.dataUrl) return mixStudio.serverPreview.dataUrl;
    const off = document.createElement("canvas");
    composeMixToCanvas(off, { showOverlays: false });
    return off.toDataURL("image/webp", 0.9);
  }

  function buildMixConfigDraft(overrides = {}) {
    const profiles = {};
    Object.entries(mixStudio.profilesCfg?.profiles || {}).forEach(([k, v]) => { profiles[k] = v; });
    const platformLayouts = cloneJson(mixStudio.profilesCfg?.platform_layouts || {});
    return {
      base_layout: cloneJson(mixStudio.layout || {}),
      enabled: Boolean(mixStudio.profilesCfg?.enabled),
      profile_diffs: profiles,
      platform_layout_diffs: platformLayouts,
      platform_aspects: cloneJson(mixStudio.profilesCfg?.platform_aspects || {}),
      rules: overrides.rules !== undefined ? overrides.rules : cloneJson(mixStudio.configV2?.rules || []),
      traits: overrides.traits !== undefined ? overrides.traits : cloneJson(mixStudio.configV2?.traits || {}),
    };
  }

  function scheduleMixPreview(immediate = false) {
    clearTimeout(mixStudio.previewTimer);
    mixStudio.previewTimer = setTimeout(() => { requestMixServerPreview(); }, immediate ? 40 : 180);
  }

  async function requestMixServerPreview({ resolveFromRules = false } = {}) {
    const s = mixStudio.currentSample || {};
    const hasCustom = Object.keys(mixStudio.customImagesB64 || {}).length > 0;
    const hasSample = Boolean(s.platform_id && s.ss_game_id);
    if (!hasCustom && !hasSample) {
      setMixStatus("当前无有效样本图片，请先选择游戏样本或打开工具内的占位比例样板。");
      return;
    }
    const token = ++mixStudio.serverPreview.token;
    mixStudio.serverPreview.loading = true;
    const metaEl = $("mix-preview-meta");
    if (metaEl) metaEl.textContent = "渲染中...";
    const t0 = performance.now();
    try {
      const payload = {
        platform_id: hasSample ? s.platform_id : "",
        ss_game_id: hasSample ? s.ss_game_id : "",
        region: hasSample ? (s.region || "wor") : "wor",
        layer_regions: hasSample ? (mixStudio.layerRegions || {}) : {},
        custom_images_b64: hasCustom ? mixStudio.customImagesB64 : null,
        apply_traits: $("chk-mix-apply-traits") ? Boolean($("chk-mix-apply-traits").checked) : true,
      };
      if (hasSample) {
        payload.config_draft = buildMixConfigDraft();
      }
      if (!resolveFromRules && mixStudio.workingLayout) {
        payload.layout = cloneJson(mixStudio.workingLayout);
      }
      const res = await api("/api/v2/miximages/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (token !== mixStudio.serverPreview.token) return;
      const img = await loadImageFromUrl(res.data_url);
      if (token !== mixStudio.serverPreview.token) return;
      mixStudio.serverPreview.img = img;
      mixStudio.serverPreview.dataUrl = res.data_url || "";
      mixStudio.serverPreview.layout = res.layout || getActiveMixLayout();
      mixStudio.serverPreview.recipe = res.recipe || null;
      mixStudio.serverPreview.ms = Math.round(performance.now() - t0);
      mixStudio.serverPreview.error = "";
      mixStudio.rects = boxesToRects(res.layer_boxes);
      if (resolveFromRules && res.layout) {
        setActiveMixLayout(res.layout);
      }
      if (res.recipe?.matched && mixStudio.currentSample) {
        mixStudio.currentSample.matched_profile = res.recipe.matched;
      }
      if (res.recipe?.sources) {
        const avail = {};
        ["screenshot", "box", "support", "wheel"].forEach((k) => {
          avail[k] = Boolean(res.recipe.sources[k]);
        });
        mixStudio.sourceAvailability = avail;
      }
      if (resolveFromRules) {
        renderMixProfileControls();
        renderMixInspector();
      }
      updateMixPreviewViews();
    } catch (err) {
      if (token !== mixStudio.serverPreview.token) return;
      mixStudio.serverPreview.error = err.message || "服务端渲染失败";
      if (metaEl) metaEl.textContent = "渲染失败";
      setMixStatus(`服务端渲染失败: ${mixStudio.serverPreview.error}`);
    } finally {
      if (token === mixStudio.serverPreview.token) mixStudio.serverPreview.loading = false;
    }
  }

  function formatMixLayerDiag(key) {
    const info = mixStudio.serverPreview?.recipe?.sources?.[key];
    if (!info) {
      return mixStudio.customImagesB64?.[key] ? "本地测试图" : "无对应媒体文件";
    }
    const parts = [info.type || key];
    if (info.type_fallback) parts.push("类型回退");
    if (info.region) {
      parts.push(info.fallback && info.requested_region
        ? `${info.region.toUpperCase()} (回退←${info.requested_region.toUpperCase()})`
        : info.region.toUpperCase());
    }
    if (info.disc_count > 1) parts.push(`${info.disc_count} 碟`);
    return `${parts.join(" · ")} · ${info.filename || ""}`;
  }

  function updateMixPreviewViews() {
    composeMixToCanvas($("mix-canvas"), { showOverlays: true });
    renderMixLayerCards();
    const actRect = mixStudio.rects?.[mixStudio.activeLayer];
    const actMeta = MIX_LAYER_META[mixStudio.activeLayer];
    if (actMeta && $("mix-active-layer-title")) {
      const sz = actRect ? ` · 实渲 ${actRect.w}×${actRect.h}px` : "";
      $("mix-active-layer-title").textContent = `${actMeta.label} (${actMeta.badge})${sz}`;
    }
    if ($("mix-active-source-diag")) {
      $("mix-active-source-diag").textContent = formatMixLayerDiag(mixStudio.activeLayer);
    }
    const url = mixStudio.serverPreview.dataUrl || "";
    if (url) {
      if ($("mix-real-img-a")) $("mix-real-img-a").src = url;
      if ($("mix-real-img-b")) $("mix-real-img-b").src = url;
    }
    if ($("mix-preview-meta")) {
      $("mix-preview-meta").textContent = mixStudio.serverPreview.ms ? `${mixStudio.serverPreview.ms}ms` : "";
    }
    updateMixMatchedBadge();
    updateMixDirtyState();
  }

  function refreshMixStudioViews() {
    // 作废尚未返回的旧预览，避免旧配置在短暂窗口内覆盖新视图
    mixStudio.serverPreview.token += 1;
    updateMixPreviewViews();
    scheduleMixPreview();
  }

  function stableMixStringify(value) {
    if (Array.isArray(value)) return `[${value.map((v) => stableMixStringify(v)).join(",")}]`;
    if (value && typeof value === "object") {
      return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableMixStringify(value[k])}`).join(",")}}`;
    }
    return JSON.stringify(value);
  }

  function captureMixEditableState() {
    return {
      workingLayout: cloneJson(mixStudio.workingLayout || {}),
      loadedGameKey: mixStudio.loadedGameKey || "",
      enabled: Boolean(mixStudio.profilesCfg?.enabled),
      platform_aspects: cloneJson(mixStudio.profilesCfg?.platform_aspects || {}),
      traits: cloneJson(mixStudio.configV2?.traits || {}),
      rules: cloneJson(mixStudio.configV2?.rules || []),
    };
  }

  function mixStateSignature() {
    return stableMixStringify(captureMixEditableState());
  }

  function hasMixChanges() {
    return Boolean(mixStudio.savedSnapshot) && mixStateSignature() !== mixStudio.savedSnapshot;
  }

  function markMixSaved() {
    mixStudio.savedSnapshot = mixStateSignature();
    updateMixDirtyState();
  }

  function updateMixDirtyState() {
    const el = $("mix-dirty-state");
    if (!el) return;
    const dirty = hasMixChanges();
    el.textContent = dirty ? "● 未保存" : "已保存";
    el.style.color = dirty ? "#f0b875" : "";
  }

  function pushMixHistory(coalesceMs = 0) {
    if (!mixStudio.workingLayout) return;
    const now = Date.now();
    if (coalesceMs && mixStudio.lastHistoryAt && now - mixStudio.lastHistoryAt < coalesceMs) {
      mixStudio.lastHistoryAt = now;
      return;
    }
    mixStudio.lastHistoryAt = now;
    mixStudio.history.push(captureMixEditableState());
    if (mixStudio.history.length > 40) mixStudio.history.shift();
    mixStudio.future = [];
  }

  function applyMixEditableState(st) {
    if (!st) return;
    setActiveMixLayout(st.workingLayout || mixStudio.defaultLayout || {});
    if (!mixStudio.profilesCfg) {
      mixStudio.profilesCfg = { enabled: false, profiles: {}, platform_aspects: {}, platform_layouts: {} };
    }
    mixStudio.profilesCfg.enabled = Boolean(st.enabled);
    mixStudio.profilesCfg.platform_aspects = cloneJson(st.platform_aspects || {});
    if (mixStudio.configV2) {
      mixStudio.configV2.rules = cloneJson(st.rules || []);
      mixStudio.configV2.traits = cloneJson(st.traits || {});
    }
    renderMixProfileControls();
    renderMixInspector();
    refreshMixStudioViews();
  }

  function undoMixEdit() {
    if (!mixStudio.history.length) {
      setMixStatus("没有可撤销的编辑");
      return;
    }
    mixStudio.future.push(captureMixEditableState());
    applyMixEditableState(mixStudio.history.pop());
    setMixStatus("已撤销上一步编辑");
  }

  function redoMixEdit() {
    if (!mixStudio.future.length) {
      setMixStatus("没有可重做的编辑");
      return;
    }
    mixStudio.history.push(captureMixEditableState());
    applyMixEditableState(mixStudio.future.pop());
    setMixStatus("已重做");
  }

  function loadImageFromUrl(url) {
    return new Promise((resolve) => {
      if (!url) {
        resolve(null);
        return;
      }
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => resolve(im);
      im.onerror = () => resolve(null);
      im.src = /^(data:|blob:)/i.test(url) ? url : withTokenParam(url);
    });
  }

  function makeMockCanvasDataUrl(w, h, bg, fg, title, sub, shape = "rect") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (shape === "disc") {
      const cx = w / 2;
      const cy = h / 2;
      const rad = Math.min(w, h) / 2 - 4;
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fillStyle = bg; ctx.fill();
      ctx.lineWidth = 5; ctx.strokeStyle = fg; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, rad * 0.22, 0, Math.PI * 2); ctx.fillStyle = "#161413"; ctx.fill();
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath(); ctx.arc(cx, cy, rad * 0.14, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    } else if (shape === "logo") {
      ctx.fillStyle = bg;
      drawRoundedClip(ctx, 12, 12, w - 24, h - 24, 24);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = fg;
      ctx.stroke();
    } else {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = fg;
      ctx.lineWidth = 6;
      ctx.strokeRect(4, 4, w - 8, h - 8);
    }
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.font = "bold 28px sans-serif";
    ctx.fillText(title, w / 2, h / 2 - 6);
    if (sub) {
      ctx.fillStyle = fg;
      ctx.font = "16px monospace";
      ctx.fillText(sub, w / 2, h / 2 + 24);
    }
    return c.toDataURL("image/png");
  }

  async function loadMixMockPreset(kind) {
    const specs = {
      fc: {
        title: "FC 横盒样板（如魂斗罗/恶魔城）",
        sub: "FC · Konami · 1988",
        short: "FC",
        screenshot: makeMockCanvasDataUrl(640, 480, "#1d2b44", "#60a5fa", "SCREENSHOT 4:3", "640 × 480"),
        box: makeMockCanvasDataUrl(440, 310, "#4c1d24", "#f87171", "FC 横版纸盒", "440 × 310", "rect"),
        support: makeMockCanvasDataUrl(290, 200, "#422006", "#facc15", "FC 卡带", "290 × 200", "rect"),
        wheel: makeMockCanvasDataUrl(520, 140, "rgba(180,55,40,0.92)", "#fde047", "TITLE WHEEL LOGO", "520 × 140", "logo"),
      },
      ps2: {
        title: "PS2 竖盒光盘样板",
        sub: "PS2 · SCEI · 2003",
        short: "PS2",
        screenshot: makeMockCanvasDataUrl(640, 480, "#102a38", "#38bdf8", "SCREENSHOT 4:3", "640 × 480"),
        box: makeMockCanvasDataUrl(310, 440, "#172554", "#60a5fa", "PS2 竖版盒", "310 × 440", "rect"),
        support: makeMockCanvasDataUrl(240, 240, "#334155", "#cbd5e1", "DVD 光盘", "240 × 240", "disc"),
        wheel: makeMockCanvasDataUrl(500, 130, "rgba(37,99,235,0.92)", "#93c5fd", "GAME LOGO", "500 × 130", "logo"),
      },
      gba: {
        title: "GBA 方形盒样板",
        sub: "GBA · Nintendo · 2002",
        short: "GBA",
        screenshot: makeMockCanvasDataUrl(600, 400, "#14332a", "#34d399", "SCREENSHOT 3:2", "600 × 400"),
        box: makeMockCanvasDataUrl(360, 360, "#312e81", "#a5b4fc", "GBA 方形盒", "360 × 360", "rect"),
        support: makeMockCanvasDataUrl(260, 165, "#1f2937", "#9ca3af", "GBA 卡带", "260 × 165", "rect"),
        wheel: makeMockCanvasDataUrl(480, 140, "rgba(79,70,229,0.92)", "#f0abfc", "GBA TITLE LOGO", "480 × 140", "logo"),
      },
    }[kind] || null;
    if (!specs) return;
    resetMixServerPreview();

    mixStudio.currentSample = {
      platform_id: "",
      ss_game_id: "",
      region: "wor",
      title: specs.title,
      platform_short: specs.short,
      sub: specs.sub,
      fanart_url: "",
      matched_profile: null,
      regions: ["wor"],
    };
    mixStudio.customImagesB64 = {
      screenshot: specs.screenshot,
      box: specs.box,
      support: specs.support,
      wheel: specs.wheel,
    };
    mixStudio.layerRegions = {};
    mixStudio.cropCache = { key: "", canvas: null, info: null };
    mixStudio.images = { screenshot: null, box: null, support: null, wheel: null };
    mixStudio.sourceAvailability = { screenshot: true, box: true, support: true, wheel: true };
    populateMixLayerRegionControls(["wor"], {});
    renderMixProfileControls();
    updateMixSampleTextAndFanart();
    refreshMixStudioViews();
    setMixStatus(`已加载占位比例样板：${specs.title}`);
  }

  function updateMixSampleTextAndFanart() {
    const s = mixStudio.currentSample || {};
    $("mix-real-title-a").textContent = s.title || "示例游戏";
    $("mix-real-title-b").textContent = s.title || "示例游戏";
    $("mix-real-sub-a").textContent = s.sub || `${s.platform_short || ""} · 区域 ${s.region || "wor"}`;
    $("mix-real-plat-b").textContent = s.platform_short || "RETRO";

    const fanartCss = s.fanart_url ? `url("${withTokenParam(s.fanart_url)}")` : "";
    $("mix-real-fanart-a").style.backgroundImage = fanartCss;
    $("mix-real-fanart-b").style.backgroundImage = fanartCss;
    if ($("mix-canvas-bg").value === "fanart") {
      $("mix-canvas-wrap").style.backgroundImage = fanartCss;
    } else {
      $("mix-canvas-wrap").style.backgroundImage = "";
    }
  }

  async function loadBezelImages(bezels) {
    // 遮罩图片与实际窗口均由服务端读取；前端只保留模板列表用于选择
    mixStudio.bezels = bezels || [];
  }

  function getMixPlatformLabel(pid) {
    const key = String(pid || "").trim().toLowerCase();
    const list = state.allPlatforms?.length ? state.allPlatforms : (state.platforms || []);
    const p = list.find((it) => String(it.id || "").toLowerCase() === key);
    return p ? `[${p.short || key.toUpperCase()}] ${p.name}` : key.toUpperCase();
  }

  function renderMixSamplePlatforms() {
    const sel = $("mix-sample-platform");
    if (!sel) return;
    const savedLayouts = mixStudio.profilesCfg?.platform_layouts || {};
    const list = (mixStudio.samplePlatforms || []).slice();
    if (!list.length) {
      sel.innerHTML = `<option value="">（无可用素材平台）</option>`;
      return;
    }
    const opts = [`<option value="">全部平台 (${list.reduce((s, it) => s + Number(it.count || 0), 0)})</option>`];
    list.forEach((p) => {
      const star = savedLayouts[p.id] ? " ★" : "";
      opts.push(`<option value="${escHtml(p.id)}">[${escHtml(p.short)}] ${escHtml(p.name)} (${p.count})${star}</option>`);
    });
    sel.innerHTML = opts.join("");
    if (mixStudio.samplePlatform && list.some((p) => p.id === mixStudio.samplePlatform)) {
      sel.value = mixStudio.samplePlatform;
    } else {
      sel.value = "";
      mixStudio.samplePlatform = "";
    }
  }

  function populateMixRebuildPlatforms() {
    const sel = $("mix-rebuild-platform");
    if (!sel) return;
    const prevVal = sel.value;
    const platMap = new Map();
    const addPlat = (pid, short, name) => {
      const k = String(pid || "").trim().toLowerCase();
      if (!k) return;
      if (!platMap.has(k)) {
        platMap.set(k, { id: k, short: short || k.toUpperCase(), name: name || k });
      }
    };
    (state.platforms || []).forEach((p) => addPlat(p.id, p.short, p.name));
    (mixStudio.samplePlatforms || []).forEach((p) => addPlat(p.id, p.short, p.name));
    (mixStudio.allSamples || mixStudio.samples || []).forEach((s) => addPlat(s.platform_id, s.platform_short, s.platform_id));
    Object.keys(mixStudio.profilesCfg?.platform_layouts || {}).forEach((k) => addPlat(k, k.toUpperCase(), k));

    const savedLayouts = mixStudio.profilesCfg?.platform_layouts || {};
    const items = Array.from(platMap.values()).sort((a, b) => a.short.localeCompare(b.short) || a.id.localeCompare(b.id));
    const opts = [`<option value="">全部平台</option>`];
    items.forEach((p) => {
      const hasCustom = Boolean(savedLayouts[p.id]);
      opts.push(`<option value="${escHtml(p.id)}">[${escHtml(p.short)}] ${escHtml(p.name)}${hasCustom ? " ★" : ""}</option>`);
    });
    sel.innerHTML = opts.join("");

    // 重制范围独立于当前样本与编辑目标，切换样本不会改变重制范围
    sel.value = prevVal && platMap.has(prevVal) ? prevVal : "";
    updateMixActionButtonsText();
  }

  function getCurrentBoxRegion() {
    const mp = mixStudio.currentSample?.matched_profile;
    const raw = mp?.box_region || mixStudio.layerRegions?.box || mixStudio.currentSample?.region || "";
    return String(raw || "").trim().toLowerCase();
  }

  function updateMixActionButtonsText() {
    const rebuildSel = $("mix-rebuild-platform");
    const targetPid = String(rebuildSel?.value || "").trim().toLowerCase();
    const btnRebuildOnly = $("btn-mix-rebuild-only");
    if (btnRebuildOnly) {
      btnRebuildOnly.textContent = targetPid ? `🔄 增量重制 ${targetPid.toUpperCase()}` : "🔄 增量重制";
    }
  }

  function formatMixTierLabel(mp, pid) {
    const tier = mp?.active_source_tier || "base";
    const pUp = pid ? pid.toUpperCase() : "";
    const boxReg = (mp?.box_region || getCurrentBoxRegion() || "").toUpperCase();
    if (tier === "game") return `🕹 本作专属★`;
    if (tier === "platform_region") return `🌏 ${pUp}:${boxReg}★`;
    if (tier === "platform") return `🎮 ${pUp}★`;
    if (tier === "profile") return `🧩 ${mp?.profile_name || mp?.profile_id || "规则"}`;
    return "🌐 全局默认";
  }

  function updateMixMatchedBadge() {
    const badge = $("mix-matched-badge");
    if (!badge) return;
    const pid = getActiveMixPlatformId();
    const mp = mixStudio.currentSample?.matched_profile || null;
    if (!pid && !mp) {
      badge.textContent = "占位样板";
      badge.title = "";
      return;
    }
    const tierLabel = formatMixTierLabel(mp, pid);
    const boxReg = mp?.box_region ? ` · box:${String(mp.box_region).toUpperCase()}` : "";
    const ruleName = mp?.profile_name || mp?.profile_id || "标准";
    const arParts = [];
    if (mp?.ss_ar) arParts.push(`截图AR:${mp.ss_ar}`);
    if (mp?.box_ar) arParts.push(`盒AR:${mp.box_ar}`);
    const traitKeys = Object.entries(mp?.applied_traits || {}).map(([k, v]) => `${k}=${v}`);
    badge.textContent = `生效: ${tierLabel}${boxReg} · ${ruleName}`;
    badge.title = [`实际加载来源: ${tierLabel}`, ...arParts, ...traitKeys, mp?.reason || "", mp?.profile_desc || ""].filter(Boolean).join(" | ");
  }

  function closeAllMixPopovers(exceptId = "") {
    ["mix-load-popover", "mix-tools-popover", "mix-reset-popover", "mix-save-popover", "mix-regions-popover"].forEach((id) => {
      if (id !== exceptId) $(id)?.classList.add("hidden");
    });
  }

  function toggleMixPopover(id) {
    const el = $(id);
    if (!el) return;
    const willOpen = el.classList.contains("hidden");
    closeAllMixPopovers(willOpen ? id : "");
    el.classList.toggle("hidden", !willOpen);
    if (willOpen && id === "mix-save-popover") updateMixSavePopoverSummary();
    if (willOpen && id === "mix-load-popover") populateMixLoadOptions();
  }

  function populateMixPlatformSelectOpts(sel, includeEmpty = false) {
    if (!sel) return;
    const platMap = new Map();
    const addPlat = (pid, short, name) => {
      const k = String(pid || "").trim().toLowerCase();
      if (!k || k.includes(":")) return;
      if (!platMap.has(k)) platMap.set(k, { id: k, short: short || k.toUpperCase(), name: name || k });
    };
    (state.platforms || []).forEach((p) => addPlat(p.id, p.short, p.name));
    (mixStudio.samplePlatforms || []).forEach((p) => addPlat(p.id, p.short, p.name));
    const items = Array.from(platMap.values()).sort((a, b) => a.short.localeCompare(b.short) || a.id.localeCompare(b.id));
    const opts = includeEmpty ? [`<option value="">全部平台</option>`] : [];
    items.forEach((p) => opts.push(`<option value="${escHtml(p.id)}">[${escHtml(p.short)}] ${escHtml(p.name)}</option>`));
    sel.innerHTML = opts.join("");
  }

  function populateMixLoadOptions() {
    const targetSel = $("mix-load-target-select");
    if (targetSel) {
      const diffs = mixStudio.configV2?.platform_layout_diffs || mixStudio.profilesCfg?.platform_layouts || {};
      const keys = Object.keys(diffs).sort();
      if (keys.length) {
        targetSel.innerHTML = keys.map((k) => {
          const [pid, reg] = k.split(":");
          const lbl = reg ? `🌏 ${pid.toUpperCase()}:${reg.toUpperCase()}（盒子地区）` : `🎮 ${pid.toUpperCase()}（整平台）`;
          return `<option value="${escHtml(k)}">${escHtml(lbl)}</option>`;
        }).join("");
        const curPid = getActiveMixPlatformId();
        const boxReg = getCurrentBoxRegion();
        const prKey = curPid && boxReg ? `${curPid}:${boxReg}` : "";
        if (prKey && keys.includes(prKey)) targetSel.value = prKey;
        else if (curPid && keys.includes(curPid)) targetSel.value = curPid;
      } else {
        targetSel.innerHTML = `<option value="">-- 暂无平台/地区覆盖 --</option>`;
      }
    }

    const profSel = $("mix-load-profile-select");
    if (profSel) {
      const opts = [`<option value="default">🌐 全局基础默认 (default)</option>`];
      (mixStudio.profileOrder || []).forEach((pk) => {
        const meta = mixStudio.profilesMeta?.[pk];
        const hasCustom = Boolean(mixStudio.configV2?.custom_profile_diffs?.[pk]);
        opts.push(`<option value="${escHtml(pk)}">🧩 ${escHtml(meta?.name || pk)}${hasCustom ? " ★" : ""}</option>`);
      });
      profSel.innerHTML = opts.join("");
      const mpId = mixStudio.currentSample?.matched_profile?.profile_id;
      if (mpId && (mixStudio.profileOrder || []).includes(mpId)) profSel.value = mpId;
    }

    const presetSel = $("mix-load-preset-select");
    if (presetSel) {
      const presets = mixStudio.configV2?.saved_presets || {};
      const names = Object.keys(presets).sort();
      presetSel.innerHTML = names.length
        ? names.map((n) => `<option value="${escHtml(n)}">📌 ${escHtml(n)}</option>`).join("")
        : `<option value="">-- 暂无自定义命名方案 --</option>`;
    }
  }

  function updateMixSavePopoverSummary() {
    const s = mixStudio.currentSample;
    const pid = getActiveMixPlatformId();
    const boxReg = getCurrentBoxRegion() || "wor";
    const mp = s?.matched_profile || {};
    const hasRealGame = Boolean(s?.platform_id && s?.ss_game_id);

    const gDesc = $("mix-save-desc-game");
    if (gDesc) {
      gDesc.textContent = hasRealGame
        ? `仅保存到「${s.title}」(${s.platform_id.toUpperCase()} #${s.ss_game_id})`
        : "当前为占位样板，请先选择库内作品";
    }
    const prDesc = $("mix-save-desc-platreg");
    if (prDesc) {
      prDesc.textContent = pid
        ? `仅作用于 ${pid.toUpperCase()} 下盒子为「${boxReg.toUpperCase()}」区的所有游戏 (键: ${pid}:${boxReg})`
        : "请先选择平台";
    }
    const pDesc = $("mix-save-desc-plat");
    if (pDesc) {
      pDesc.textContent = pid
        ? `作用于 ${pid.toUpperCase()} 默认规则（未配置地区覆盖的游戏）`
        : "请先选择平台";
    }
    const profDesc = $("mix-save-desc-profile");
    if (profDesc) {
      const pname = mp.profile_name || mp.profile_id || "标准横盒 4:3";
      profDesc.textContent = `更新规则模板「${pname}」(${mp.profile_id || "console_4_3"})，跨平台生效`;
    }

    const gRadio = document.querySelector('input[name="mix-save-target"][value="game"]');
    const prRadio = document.querySelector('input[name="mix-save-target"][value="platform_region"]');
    const pRadio = document.querySelector('input[name="mix-save-target"][value="platform"]');
    if (gRadio) gRadio.disabled = !hasRealGame;
    if (prRadio) prRadio.disabled = !pid;
    if (pRadio) pRadio.disabled = !pid;

    const customPlat = $("mix-save-custom-plat");
    if (customPlat) {
      const prev = customPlat.value;
      populateMixPlatformSelectOpts(customPlat, false);
      if (prev && Array.from(customPlat.options).some((o) => o.value === prev)) customPlat.value = prev;
      else if (pid) customPlat.value = pid;
    }
    const customReg = $("mix-save-custom-reg");
    if (customReg && !customReg.dataset.touched && boxReg) {
      if (Array.from(customReg.options).some((o) => o.value === boxReg)) customReg.value = boxReg;
    }

    // 默认选中当前游戏实际生效的来源层级，避免误覆盖
    const tier = mp.active_source_tier || "base";
    let preferredRadio = "platform_region";
    if (tier === "game" && hasRealGame) preferredRadio = "game";
    else if (tier === "platform_region" && pid) preferredRadio = "platform_region";
    else if (tier === "platform" && pid) preferredRadio = "platform";
    else if (tier === "profile") preferredRadio = "profile";
    else if (!pid) preferredRadio = "global";
    const targetRadio = document.querySelector(`input[name="mix-save-target"][value="${preferredRadio}"]`);
    if (targetRadio && !targetRadio.disabled) targetRadio.checked = true;
  }

  function renderMixProfileControls() {
    const chk = $("chk-mix-profiles-enabled");
    if (chk) chk.checked = Boolean(mixStudio.profilesCfg?.enabled);

    const pid = getActiveMixPlatformId();
    const platAspectSel = $("mix-platform-aspect-select");
    if (platAspectSel) {
      platAspectSel.disabled = !pid;
      platAspectSel.value = (pid && mixStudio.profilesCfg?.platform_aspects?.[pid]) || "";
    }
    const platBezelSel = $("mix-platform-bezel-select");
    if (platBezelSel) {
      const bezelMap = mixStudio.configV2?.traits?.bezel || {};
      const opts = [`<option value="">遮罩: 跟随规则</option>`]
        .concat((mixStudio.bezels || []).map((b) => `<option value="${escHtml(b.id)}">遮罩: ${escHtml(b.label)}</option>`));
      platBezelSel.innerHTML = opts.join("");
      platBezelSel.disabled = !pid;
      platBezelSel.value = (pid && bezelMap[pid]) || "";
    }

    renderMixSamplePlatforms();
    updateMixMatchedBadge();
    populateMixRebuildPlatforms();
    populateMixLoadOptions();
  }

  async function loadMixSampleFromServer(pid, gid, reg, layerRegions) {
    if (!pid || !gid) return;
    setMixStatus(`正在加载素材 ${pid}/${gid} (${reg})...`);
    resetMixServerPreview();
    try {
      let url = `/api/v2/miximages/sample-assets?platform_id=${encodeURIComponent(pid)}&ss_game_id=${encodeURIComponent(gid)}&region=${encodeURIComponent(reg || "wor")}`;
      if (layerRegions !== undefined && layerRegions !== null) {
        url += `&layer_regions=${encodeURIComponent(JSON.stringify(layerRegions))}`;
      }
      const data = await api(url);
      mixStudio.customImagesB64 = {};
      mixStudio.cropCache = { key: "", canvas: null, info: null };
      mixStudio.loadedGameKey = `${pid}::${gid}`;
      mixStudio.currentSample = {
        platform_id: pid,
        ss_game_id: gid,
        region: data.region || reg,
        title: data.title || gid,
        platform_short: data.platform_short || pid.toUpperCase(),
        sub: [data.platform_short, data.developer || data.publisher, `区域: ${data.region}`].filter(Boolean).join(" · "),
        fanart_url: data.fanart_url || "",
        support_list: data.support_list || [],
        matched_profile: data.matched_profile || null,
        regions: data.regions || [data.region || reg],
        has_game_layout: Boolean(data.has_game_layout),
      };
      // 直接以当前选中游戏生效中的最终布局作为画布初始状态
      const resolvedLay = data.recipe?.layout || mixStudio.layout || mixStudio.defaultLayout;
      setActiveMixLayout(resolvedLay);
      mixStudio.loadedBaselineLayout = cloneJson(mixStudio.workingLayout);
      mixStudio.history = [];
      mixStudio.future = [];
      mixStudio.layerRegions = cloneJson(data.layer_regions || {});
      const srcs = data.sources || {};
      mixStudio.sourceAvailability = {
        screenshot: Boolean(srcs.screenshot),
        box: Boolean(srcs.box),
        support: Boolean(srcs.support),
        wheel: Boolean(srcs.wheel),
      };
      mixStudio.images = { screenshot: null, box: null, support: null, wheel: null };
      const regSel = $("mix-sample-region");
      if (regSel) {
        const regs = data.regions || [data.region || reg];
        regSel.innerHTML = regs.map((r) => `<option value="${escHtml(r)}">${escHtml(r)}</option>`).join("");
        regSel.value = data.region || reg;
      }
      populateMixLayerRegionControls(data.regions || [data.region || reg], data.layer_regions || {});
      renderMixSampleOptions();
      renderMixProfileControls();
      renderMixInspector();
      updateMixSampleTextAndFanart();
      await requestMixServerPreview();
      markMixSaved();
      const loadedCnt = Object.values(mixStudio.sourceAvailability).filter(Boolean).length;
      const tierTxt = formatMixTierLabel(data.matched_profile, pid);
      setMixStatus(`已加载「${mixStudio.currentSample.title}」(${data.region}) · 生效来源：${tierTxt} · 图层 ${loadedCnt}/4`);
    } catch (err) {
      setMixStatus(`加载样本失败: ${err.message}`);
    }
  }

  function renderMixLayerCards() {
    const box = $("mix-layer-cards");
    const activeLayout = getActiveMixLayout();
    if (!box || !activeLayout) return;
    const layers = activeLayout.layers;
    box.innerHTML = Object.keys(MIX_LAYER_META).map((key) => {
      const meta = MIX_LAYER_META[key];
      const cfg = layers[key];
      const active = key === mixStudio.activeLayer ? "active" : "";
      const srcInfo = mixStudio.serverPreview?.recipe?.sources?.[key];
      const supCnt = key === "support"
        ? (Array.isArray(mixStudio.customImagesB64?.support) ? mixStudio.customImagesB64.support.length : Number(srcInfo?.disc_count || 0))
        : 0;
      const badgeTxt = supCnt > 1 ? `(${supCnt})` : (srcInfo?.fallback || srcInfo?.type_fallback ? "•" : "");
      return `
        <div class="mix-layer-tab ${active} ${cfg.visible ? "" : "is-muted"}" data-layer="${key}" title="${escHtml(formatMixLayerDiag(key))}">
          <span style="color:${meta.color};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">● ${meta.label}${badgeTxt}</span>
          <input type="checkbox" class="mix-vis-chk" data-layer="${key}" ${cfg.visible ? "checked" : ""} title="显示/隐藏" onclick="event.stopPropagation()" />
        </div>
      `;
    }).join("");

    box.querySelectorAll(".mix-layer-tab").forEach((el) => {
      el.onclick = () => {
        mixStudio.activeLayer = el.dataset.layer;
        renderMixInspector();
        refreshMixStudioViews();
      };
    });
    box.querySelectorAll(".mix-vis-chk").forEach((chk) => {
      chk.onchange = () => {
        const k = chk.dataset.layer;
        pushMixHistory();
        const writable = getActiveMixLayout({ forWrite: true });
        if (!writable) return;
        writable.layers[k].visible = chk.checked;
        refreshMixStudioViews();
      };
    });
  }

  function switchMixLayerAnchor(newAnchor) {
    const readLayout = getActiveMixLayout();
    const key = mixStudio.activeLayer;
    const cfg = readLayout?.layers?.[key];
    if (!cfg || cfg.anchor === newAnchor) return;
    pushMixHistory();
    const cw = readLayout.canvas_width || 960;
    const ch = readLayout.canvas_height || 720;
    const [rw, rh] = getLayerBoxSize(key);
    const [rx, ry] = computeMixAnchoredPos(cw, ch, rw, rh, cfg.anchor, cfg.x, cfg.y);

    const [vp, hp] = newAnchor === "center" ? ["middle", "center"] : newAnchor.split("-");
    let nx = rx;
    if (hp === "center") nx = rx - Math.round((cw - rw) / 2);
    else if (hp === "right") nx = cw - rw - rx;

    let ny = ry;
    if (vp === "middle") ny = ry - Math.round((ch - rh) / 2);
    else if (vp === "bottom") ny = ch - rh - ry;

    cfg.anchor = newAnchor;
    cfg.x = Math.round(nx);
    cfg.y = Math.round(ny);
    syncRectFromWorkingLayer(key);
    renderMixInspector();
    refreshMixStudioViews();
  }

  function getInheritedMixFieldValue(layerKey, fieldKey) {
    return mixStudio.loadedBaselineLayout?.layers?.[layerKey]?.[fieldKey]
      ?? mixStudio.defaultLayout?.layers?.[layerKey]?.[fieldKey];
  }

  function resetMixField(field) {
    const activeLayout = getActiveMixLayout();
    const key = mixStudio.activeLayer;
    const cfg = activeLayout?.layers?.[key];
    if (!cfg) return;
    const inherited = getInheritedMixFieldValue(key, field);
    if (inherited === undefined) {
      setMixStatus("当前字段没有可还原的值");
      return;
    }
    pushMixHistory();
    cfg[field] = inherited;
    syncRectFromWorkingLayer(key);
    renderMixInspector();
    refreshMixStudioViews();
    setMixStatus(`已将 ${field} 还原为当前样本初始值（未保存）`);
  }

  function renderMixControlsInto(container, fields, cfg) {
    if (!container) return;
    container.innerHTML = fields.map((f) => `
      <div class="mix-ctrl-item">
        <div class="mix-ctrl-head">
          <span>${f.label}</span>
          <span class="inline-row" style="gap:3px;">
            <input type="number" class="mix-ctrl-num" data-field="${f.k}" min="${f.min}" max="${f.max}" step="${f.step}" value="${cfg[f.k] ?? 0}" />
            <button type="button" class="btn btn-ghost btn-sm mix-field-reset" data-reset-field="${f.k}" title="还原为初始值">↺</button>
          </span>
        </div>
        <input type="range" class="mix-ctrl-range" data-field="${f.k}" min="${f.min}" max="${f.max}" step="${f.step}" value="${cfg[f.k] ?? 0}" />
      </div>
    `).join("");

    container.querySelectorAll(".mix-field-reset").forEach((btn) => {
      btn.onclick = () => resetMixField(btn.dataset.resetField);
    });
    container.querySelectorAll(".mix-ctrl-range, .mix-ctrl-num").forEach((inp) => {
      inp.oninput = () => {
        const f = inp.dataset.field;
        const val = Number(inp.value);
        if (Number.isNaN(val)) return;
        pushMixHistory(700);
        const wCfg = getActiveMixLayout()?.layers?.[mixStudio.activeLayer];
        if (!wCfg) return;
        wCfg[f] = Math.round(val);
        document.querySelectorAll(`.mix-inspector-scroll [data-field="${f}"]`).forEach((s) => {
          if (s !== inp) s.value = wCfg[f];
        });
        if (f === "border_width" && wCfg.border_width > 0 && Number(wCfg.border_alpha || 0) === 0) {
          wCfg.border_alpha = 180;
          document.querySelectorAll('.mix-inspector-scroll [data-field="border_alpha"]').forEach((s) => { s.value = 180; });
        } else if (f === "border_alpha" && wCfg.border_alpha > 0 && Number(wCfg.border_width || 0) === 0) {
          wCfg.border_width = 4;
          document.querySelectorAll('.mix-inspector-scroll [data-field="border_width"]').forEach((s) => { s.value = 4; });
        }
        syncRectFromWorkingLayer(mixStudio.activeLayer);
        refreshMixStudioViews();
      };
    });
  }

  function renderMixInspector() {
    const activeLayout = getActiveMixLayout();
    const key = mixStudio.activeLayer;
    const cfg = activeLayout?.layers?.[key];
    const meta = MIX_LAYER_META[key];
    if (!cfg || !meta) return;

    const actRect = mixStudio.rects?.[key];
    const sz = actRect ? ` · 实图 ${actRect.w}×${actRect.h}px` : "";
    if ($("mix-active-layer-title")) $("mix-active-layer-title").textContent = `${meta.label} (${meta.badge})${sz}`;
    if ($("mix-active-source-diag")) $("mix-active-source-diag").textContent = formatMixLayerDiag(key);
    if ($("mix-active-z-val")) $("mix-active-z-val").textContent = `Z:${cfg.z ?? 1}`;

    const aGrid = $("mix-anchor-grid");
    aGrid.innerHTML = MIX_ANCHORS.map(([anc, icon]) => `
      <button type="button" class="mix-anchor-btn ${cfg.anchor === anc ? "active" : ""}" data-anchor="${anc}" title="${anc}">${icon}</button>
    `).join("");
    aGrid.querySelectorAll(".mix-anchor-btn").forEach((btn) => {
      btn.onclick = () => switchMixLayerAnchor(btn.dataset.anchor);
    });

    const curAx = cfg.align_x || (key === "box" || key === "wheel" ? "left" : key === "support" ? "right" : "center");
    const curAy = cfg.align_y || (key === "box" || key === "support" ? "bottom" : key === "wheel" ? "top" : "middle");
    document.querySelectorAll("#mix-align-x-group [data-align-x]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.alignX === curAx);
    });
    document.querySelectorAll("#mix-align-y-group [data-align-y]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.alignY === curAy);
    });

    const cw = Number(activeLayout?.canvas_width || 960);
    const ch = Number(activeLayout?.canvas_height || 720);
    const isShot = key === "screenshot";
    const isSupport = key === "support";

    const accExtras = $("mix-acc-extras");
    if (accExtras) {
      accExtras.classList.toggle("hidden", !isShot && !isSupport);
      if ($("mix-acc-extras-title")) {
        $("mix-acc-extras-title").textContent = isShot ? "✨ 截图裁剪、比例与遮罩" : "💿 多碟光盘横向叠放";
      }
    }

    const extrasBox = $("mix-screenshot-extras");
    if (extrasBox) {
      extrasBox.classList.toggle("hidden", !isShot);
      if (isShot) {
        $("mix-crop-mode").value = cfg.crop_mode || "smart";
        $("mix-aspect-mode").value = cfg.aspect_mode || "auto";
        if ($("mix-aspect-fit")) $("mix-aspect-fit").value = cfg.aspect_fit || "stretch";
        $("mix-border-color").value = cfg.border_color || "#ffffff";
        const pid = getActiveMixPlatformId();
        const showTraits = $("chk-mix-apply-traits") ? $("chk-mix-apply-traits").checked : true;
        const bezelTrait = showTraits ? (mixStudio.configV2?.traits?.bezel?.[pid] || "") : "";
        const aspectTrait = showTraits ? (mixStudio.configV2?.traits?.aspect?.[pid] || "") : "";
        const aspSel = $("mix-aspect-mode");
        if (aspSel?.options?.[0]) {
          aspSel.options[0].textContent = aspectTrait ? `跟随平台特性 (${aspectTrait})` : "原图比例 (auto)";
        }
        const maskSel = $("mix-mask-preset");
        const noneLabel = bezelTrait ? `跟随平台特性 (${bezelTrait})` : "默认边框（调粗细/弧度）";
        const opts = [
          `<option value="none">${escHtml(noneLabel)}</option>`,
          `<option value="auto">按掌机自动适配 (GB/GBC/GBA)</option>`,
          ...mixStudio.bezels.map((b) => `<option value="${escHtml(b.id)}">${escHtml(b.label)}</option>`),
        ];
        maskSel.innerHTML = opts.join("");
        maskSel.value = cfg.mask_preset || "none";
      }
    }

    const supBox = $("mix-support-extras");
    if (supBox) {
      supBox.classList.toggle("hidden", !isSupport);
      if (isSupport) {
        if ($("mix-support-stack-mode")) $("mix-support-stack-mode").value = cfg.stack_mode || "horizontal";
        if ($("mix-support-stack-dir")) $("mix-support-stack-dir").value = cfg.stack_direction || "rtl";
        if ($("mix-support-stack-z")) $("mix-support-stack-z").value = cfg.stack_z_order || "disc1_top";
        const thumbs = $("mix-support-thumbs");
        if (thumbs) {
          const urls = Array.isArray(mixStudio.customImagesB64?.support)
            ? mixStudio.customImagesB64.support
            : (mixStudio.currentSample?.support_list || []);
          if (urls.length > 1) {
            thumbs.classList.remove("hidden");
            thumbs.innerHTML = urls.slice(0, 8).map((u, idx) => `
              <div class="mix-support-thumb-item">
                <img src="${escHtml(u.startsWith("data:") ? u : withTokenParam(u))}" alt="Disc ${idx + 1}" />
                <span>D${idx + 1}</span>
              </div>
            `).join("");
          } else {
            thumbs.classList.add("hidden");
            thumbs.innerHTML = "";
          }
        }
      }
    }

    const geomFields = [
      { k: "x", label: "区域 X", min: -cw, max: cw, step: 1 },
      { k: "y", label: "区域 Y", min: -ch, max: ch, step: 1 },
      { k: "max_w", label: isSupport ? "单碟宽" : "区域最大宽", min: 24, max: cw, step: 2 },
      { k: "max_h", label: "区域最大高", min: 24, max: ch, step: 2 },
      { k: "mask_scale", label: isShot ? "遮罩缩放%" : "整体缩放%", min: 60, max: 160, step: 2 },
    ];
    const extraFields = isShot
      ? [{ k: "crop_threshold", label: "去黑边阈值", min: 0, max: 64, step: 2 }]
      : (isSupport ? [
        { k: "stack_step_ratio", label: "错位步进%", min: 15, max: 85, step: 1 },
        { k: "stack_max_items", label: "最多碟数", min: 1, max: 8, step: 1 },
        { k: "stack_max_group_w", label: "总最大宽", min: 80, max: cw, step: 4 },
        { k: "stack_depth_dim", label: "后盘压暗%", min: 0, max: 40, step: 2 },
      ] : []);
    const styleFields = [
      { k: "radius", label: "圆角 radius", min: 0, max: 120, step: 1 },
      { k: "border_width", label: "边框粗细", min: 0, max: 32, step: 1 },
      { k: "border_alpha", label: "边框透明度", min: 0, max: 255, step: 5 },
      { k: "shadow_alpha", label: "阴影深浅", min: 0, max: 255, step: 5 },
      { k: "shadow_blur", label: "阴影模糊", min: 0, max: 48, step: 1 },
      { k: "shadow_x", label: "阴影 X", min: -64, max: 64, step: 1 },
      { k: "shadow_y", label: "阴影 Y", min: -64, max: 64, step: 1 },
      { k: "z", label: "层级 Z", min: 1, max: 20, step: 1 },
    ];

    renderMixControlsInto($("mix-controls-geom"), geomFields, cfg);
    renderMixControlsInto($("mix-controls-extra"), extraFields, cfg);
    renderMixControlsInto($("mix-controls-style"), styleFields, cfg);
  }

  function syncInspectorInputValues() {
    const key = mixStudio.activeLayer;
    const cfg = getActiveMixLayout()?.layers?.[key];
    if (!cfg) return;
    if ($("mix-active-z-val")) $("mix-active-z-val").textContent = `Z:${cfg.z ?? 1}`;
    document.querySelectorAll(".mix-inspector-scroll [data-field]").forEach((inp) => {
      const f = inp.dataset.field;
      if (f in cfg) inp.value = cfg[f];
    });
  }

  function switchMixTab(tab) {
    mixStudio.activeTab = tab === "real" ? "real" : "editor";
    $("tab-mix-editor")?.classList.toggle("active", mixStudio.activeTab === "editor");
    $("tab-mix-real")?.classList.toggle("active", mixStudio.activeTab === "real");
    $("mix-panel-editor")?.classList.toggle("hidden", mixStudio.activeTab !== "editor");
    $("mix-panel-real")?.classList.toggle("hidden", mixStudio.activeTab !== "real");
    if (mixStudio.activeTab === "real") refreshMixStudioViews();
  }

  function applyMixServerConfigFields(res) {
    if (!res || typeof res !== "object") return;
    if (res.layout) {
      mixStudio.layout = cloneJson(res.layout);
      mixStudio.savedGlobalLayout = cloneJson(res.layout);
    }
    if (res.default_layout) mixStudio.defaultLayout = cloneJson(res.default_layout);
    if (res.profiles_cfg) mixStudio.profilesCfg = cloneJson(res.profiles_cfg);
    if (res.default_profiles) mixStudio.defaultProfiles = cloneJson(res.default_profiles);
    if (res.profiles_meta) mixStudio.profilesMeta = res.profiles_meta;
    if (res.profile_order) mixStudio.profileOrder = res.profile_order;
    if (res.config_v2) mixStudio.configV2 = cloneJson(res.config_v2);
  }

  function buildPlatformTraitsPatch() {
    return {
      enabled: Boolean(mixStudio.profilesCfg?.enabled),
      platform_aspects: cloneJson(mixStudio.profilesCfg?.platform_aspects || {}),
      traits: cloneJson(mixStudio.configV2?.traits || {}),
      rules: cloneJson(mixStudio.configV2?.rules || []),
    };
  }

  async function postMixConfigPatch(patch, statusOk) {
    setMixStatus("正在保存 Miximage 配置到 server_config.json...");
    const res = await api("/api/v2/miximages/layout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config_patch: patch }),
    });
    applyMixServerConfigFields(res);
    renderMixProfileControls();
    renderMixInspector();
    refreshMixStudioViews();
    bumpCacheBust();
    if (statusOk) setMixStatus(statusOk);
    return res;
  }

  async function saveMixPlatformTraitsOnly() {
    try {
      await postMixConfigPatch(buildPlatformTraitsPatch(), "✅ 已应用并保存规则开关与平台比例/遮罩特性");
      const s = mixStudio.currentSample;
      if (s?.platform_id && s?.ss_game_id) {
        await loadMixSampleFromServer(s.platform_id, s.ss_game_id, s.region, mixStudio.layerRegions);
      }
      markMixSaved();
    } catch (err) {
      setMixStatus(`保存平台特性失败: ${err.message}`);
    }
  }

  async function confirmSaveMixTarget() {
    const selected = document.querySelector('input[name="mix-save-target"]:checked')?.value || "platform_region";
    const rebuild = Boolean($("chk-mix-save-rebuild")?.checked);
    const working = ensureLayerAlignFields(cloneJson(getActiveMixLayout() || {}));
    const s = mixStudio.currentSample || {};
    const pid = getActiveMixPlatformId();
    const boxReg = getCurrentBoxRegion() || "wor";
    const btn = $("btn-mix-confirm-save");
    if (btn) btn.disabled = true;
    try {
      let rebuildPid = "";
      if (selected === "game") {
        if (!s.platform_id || !s.ss_game_id) throw new Error("请先选择库内真实游戏");
        syncMixLayerRegionsFromInputs();
        const defReg = $("mix-sample-region")?.value || s.region || "wor";
        const res = await api("/api/v2/miximages/preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            platform_id: s.platform_id,
            ss_game_id: s.ss_game_id,
            default_region: defReg,
            layer_regions: mixStudio.layerRegions || {},
            game_layout: working,
            build: rebuild,
            force: rebuild,
          }),
        });
        bumpCacheBust();
        $("mix-save-popover")?.classList.add("hidden");
        await loadMixSampleFromServer(s.platform_id, s.ss_game_id, res.default_region || defReg, res.layer_regions);
        markMixSaved();
        if (state.detailWork) openDetail(state.detailWork.work_key);
        else if (state.selectedWork) showStaticMiximageOrFallback();
        setMixStatus(rebuild ? `✅ 已保存「${s.title}」本作布局并重制 Miximage` : `✅ 已保存「${s.title}」本作布局`);
        return;
      }

      const patch = buildPlatformTraitsPatch();
      let msg = "";
      if (selected === "platform_region") {
        if (!pid) throw new Error("请先选择平台");
        const prKey = `${pid}:${boxReg}`;
        patch.platform_layout_diffs = { [prKey]: working };
        rebuildPid = pid;
        msg = `✅ 已保存「${prKey.toUpperCase()}」平台+盒子地区布局`;
      } else if (selected === "platform") {
        if (!pid) throw new Error("请先选择平台");
        patch.platform_layout_diffs = { [pid]: working };
        rebuildPid = pid;
        msg = `✅ 已保存「${pid.toUpperCase()}」平台默认布局`;
      } else if (selected === "profile") {
        const mpId = s.matched_profile?.profile_id || "console_4_3";
        patch.enabled = true;
        patch.profile_diffs = { [mpId]: working };
        rebuildPid = "";
        msg = `✅ 已更新 6 类规则模板「${s.matched_profile?.profile_name || mpId}」`;
      } else if (selected === "global") {
        patch.layout = working;
        rebuildPid = "";
        msg = "✅ 已保存全局基础默认布局 (default)";
      } else if (selected === "custom_target") {
        const cPid = ($("mix-save-custom-plat")?.value || "").trim().toLowerCase();
        const cReg = ($("mix-save-custom-reg")?.value || "").trim().toLowerCase();
        if (!cPid) throw new Error("请选择跨平台保存的目标平台");
        const cKey = cReg ? `${cPid}:${cReg}` : cPid;
        patch.platform_layout_diffs = { [cKey]: working };
        rebuildPid = cPid;
        msg = `✅ 已跨平台保存到「${cKey.toUpperCase()}」`;
      } else if (selected === "preset") {
        const pName = ($("mix-save-preset-name")?.value || "").trim();
        if (!pName) throw new Error("请输入命名方案名称");
        patch.saved_presets = { [pName]: working };
        msg = `✅ 已另存为命名方案「${pName}」`;
      }

      await postMixConfigPatch(patch, msg);
      markMixSaved();
      $("mix-save-popover")?.classList.add("hidden");
      if (s.platform_id && s.ss_game_id) {
        await loadMixSampleFromServer(s.platform_id, s.ss_game_id, s.region, mixStudio.layerRegions);
      }
      markMixSaved();
      if (rebuild && selected !== "preset") {
        rebuildMiximagesForSelectedPlatform({ skipConfirm: true, platform: rebuildPid, force: true, background: true });
      }
      if (state.detailWork) openDetail(state.detailWork.work_key);
      else if (state.selectedWork) showStaticMiximageOrFallback();
    } catch (err) {
      setMixStatus(`保存失败: ${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function loadLayoutIntoWorkingCanvas(lay, label) {
    if (!lay) return;
    pushMixHistory();
    setActiveMixLayout(lay);
    Object.keys(MIX_LAYER_META).forEach((k) => syncRectFromWorkingLayer(k));
    renderMixInspector();
    refreshMixStudioViews();
    closeAllMixPopovers();
    setMixStatus(`已加载「${label}」到当前画布预览（未保存，调试满意后点「保存」落盘）`);
  }

  async function clearSpecificMixOverride(kind) {
    const s = mixStudio.currentSample || {};
    const pid = getActiveMixPlatformId();
    const boxReg = getCurrentBoxRegion() || "wor";
    try {
      if (kind === "game") {
        if (!s.platform_id || !s.ss_game_id) throw new Error("请先加载真实游戏样本");
        syncMixLayerRegionsFromInputs();
        const defReg = $("mix-sample-region")?.value || s.region || "wor";
        await api("/api/v2/miximages/preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            platform_id: s.platform_id,
            ss_game_id: s.ss_game_id,
            default_region: defReg,
            layer_regions: mixStudio.layerRegions || {},
            game_layout: null,
            build: false,
          }),
        });
        await loadMixSampleFromServer(s.platform_id, s.ss_game_id, defReg, mixStudio.layerRegions);
        closeAllMixPopovers();
        setMixStatus(`🧹 已清除「${s.title}」本作专属覆盖并还原继承布局`);
        return;
      }
      if (kind === "platform_region" || kind === "platform") {
        if (!pid) throw new Error("请先选择平台");
        const key = kind === "platform_region" ? `${pid}:${boxReg}` : pid;
        await postMixConfigPatch({ platform_layout_diffs: { [key]: null } }, `🧹 已清除「${key.toUpperCase()}」覆盖`);
        if (s.platform_id && s.ss_game_id) {
          await loadMixSampleFromServer(s.platform_id, s.ss_game_id, s.region, mixStudio.layerRegions);
        }
        closeAllMixPopovers();
        markMixSaved();
      }
    } catch (err) {
      setMixStatus(`清除覆盖失败: ${err.message}`);
    }
  }

  async function rebuildMiximagesForSelectedPlatform(options = {}) {
    const targetPid = options.platform !== undefined
      ? String(options.platform || "").trim().toLowerCase()
      : ($("mix-rebuild-platform")?.value || "").trim().toLowerCase();
    const label = targetPid ? `平台「${targetPid.toUpperCase()}」` : "全部平台";
    if (!options.skipConfirm) {
      const ok = confirm(`确认按当前服务端已保存规则与平台布局重制${label}的 Miximage 吗？`);
      if (!ok) return;
    }
    const btn = $("btn-mix-rebuild-only");
    if (btn) btn.disabled = true;
    setMixStatus(`正在启动${label}的 Miximage 重制任务（后台执行，可随时关闭工作室）...`);
    let jobRes;
    try {
      jobRes = await api("/api/v2/miximages/rebuild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: targetPid || null,
          include_missing: true,
          async: true,
          force: Boolean(options.force),
        }),
      });
      if (!jobRes.job) {
        throw new Error("服务端未返回重建任务");
      }
    } catch (err) {
      if (btn) btn.disabled = false;
      setMixStatus(`重制启动失败: ${err.message}`);
      return;
    } finally {
      if (btn) btn.disabled = false;
    }

    const trackPromise = runTrackedJob(jobRes.job.job_id, (st) => {
      updateMixInlineJobProgress(st);
    }, {
      kind: "rebuild_miximages",
      platformId: targetPid || "",
      title: `Miximage 重建：${targetPid ? targetPid.toUpperCase() : "全部平台"}`,
    }).then((st) => {
      updateMixInlineJobProgress(st);
      if (st?.state === "cancelled") {
        setMixStatus(`${label} Miximage 重制已停止。`);
        setTimeout(() => { if (state.activeJob?.jobId === jobRes.job.job_id) $("mix-job-inline")?.classList.add("hidden"); }, 2500);
        return st;
      }
      bumpCacheBust();
      if (state.detailWork) openDetail(state.detailWork.work_key);
      else if (state.selectedWork) showStaticMiximageOrFallback();
      const stats = st?.result || {};
      setMixStatus(`✅ ${label} Miximage 重制完成：成功 ${stats.rebuilt ?? "?"} 张，失败 ${stats.failed ?? 0} 张。`);
      setTimeout(() => { if (state.activeJob?.jobId === jobRes.job.job_id) $("mix-job-inline")?.classList.add("hidden"); }, 3500);
      return st;
    }).catch((err) => {
      setMixStatus(`重制失败: ${err.message}`);
    });

    if (!options.background) {
      await trackPromise;
    }
  }

  async function clearAndRebuildMiximages(options = {}) {
    const targetPid = options.platform !== undefined
      ? String(options.platform || "").trim().toLowerCase()
      : ($("mix-rebuild-platform")?.value || "").trim().toLowerCase();
    const label = targetPid ? `平台「${targetPid.toUpperCase()}」` : "全部平台";
    if (!confirm(`确定先清理全库 Miximage 磁盘缓存，再强制重制${label}吗？`)) return;
    setMixStatus("正在清理磁盘缓存...");
    try {
      await api("/api/v2/cache/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear_miximages: true, rebuild_miximages: false }),
      });
      await rebuildMiximagesForSelectedPlatform({ skipConfirm: true, platform: targetPid, force: true, background: true });
    } catch (err) {
      setMixStatus(`清理缓存重制失败: ${err.message}`);
    }
  }

  function renderMixSampleOptions() {
    const sel = $("mix-sample-game");
    if (!sel) return;
    const items = mixStudio.samples || [];
    const cur = mixStudio.currentSample;
    const curVal = cur && cur.platform_id && cur.ss_game_id ? `${cur.platform_id}::${cur.ss_game_id}` : "";
    const opts = items.map((it) => `
      <option value="${escHtml(it.platform_id)}::${escHtml(it.ss_game_id)}">
        [${escHtml(it.platform_short)}] ${escHtml(it.title)} (${escHtml(it.ss_game_id)})${it.has_game_layout ? " ★" : ""}
      </option>
    `);
    if (curVal && !items.some((it) => `${it.platform_id}::${it.ss_game_id}` === curVal)) {
      if (!mixStudio.samplePlatform || cur.platform_id === mixStudio.samplePlatform) {
        opts.unshift(`<option value="${escHtml(curVal)}">[${escHtml(cur.platform_short || "")}] ${escHtml(cur.title || curVal)} (${escHtml(cur.region || "")})</option>`);
      }
    }
    sel.innerHTML = opts.length ? opts.join("") : `<option value="">（没有匹配样本）</option>`;
    if (curVal) sel.value = curVal;
  }

  function populateMixLayerRegionControls(regions, savedRegions) {
    const regionList = Array.from(new Set((regions || []).filter(Boolean)));
    if (!regionList.length) regionList.push("wor");
    ["screenshot", "box", "support", "wheel"].forEach((layer) => {
      const sel = $(`mix-layer-region-${layer}`);
      if (!sel) return;
      sel.innerHTML = `<option value="">跟随默认</option>` +
        regionList.map((r) => `<option value="${escHtml(r)}">${escHtml(String(r).toUpperCase())}</option>`).join("");
      const value = String((savedRegions || {})[layer] || "").toLowerCase();
      sel.value = regionList.includes(value) ? value : "";
    });
  }

  function syncMixLayerRegionsFromInputs() {
    const out = {};
    ["screenshot", "box", "support", "wheel"].forEach((layer) => {
      const sel = $(`mix-layer-region-${layer}`);
      const val = String(sel?.value || "").trim();
      if (val) out[layer] = val;
    });
    mixStudio.layerRegions = out;
  }

  async function loadMixSampleOptions(query, { autoSelectFirst = false, platformOverride } = {}) {
    try {
      const pid = platformOverride !== undefined ? platformOverride : (mixStudio.samplePlatform || "");
      const res = await api(
        `/api/v2/miximages/samples?platform=${encodeURIComponent(pid)}&limit=500&q=${encodeURIComponent(query || "")}`
      );
      if (Array.isArray(res.platforms)) {
        mixStudio.samplePlatforms = res.platforms;
        renderMixSamplePlatforms();
      }
      mixStudio.samples = res.items || [];
      if (!query && !pid) mixStudio.allSamples = mixStudio.samples.slice();
      renderMixSampleOptions();
      const cur = mixStudio.currentSample;
      if (autoSelectFirst && mixStudio.samples.length) {
        const first = mixStudio.samples[0];
        await loadMixSampleFromServer(first.platform_id, first.ss_game_id, first.default_region || "wor", first.layer_regions);
      } else if (cur?.platform_id && cur?.ss_game_id) {
        const sel = $("mix-sample-game");
        if (sel) sel.value = `${cur.platform_id}::${cur.ss_game_id}`;
      }
    } catch (err) {
      setMixStatus(`搜索样本失败: ${err.message}`);
    }
  }

  async function saveMixRegionPreferences() {
    const s = mixStudio.currentSample;
    if (!s?.platform_id || !s?.ss_game_id) {
      setMixStatus("请先选择库内真实游戏样本，再保存每游戏区域设置。");
      return;
    }
    syncMixLayerRegionsFromInputs();
    const defaultRegion = $("mix-sample-region")?.value || s.region || "wor";
    const statusEl = $("mix-region-status");
    if (statusEl) statusEl.textContent = "正在保存并合成...";
    try {
      const res = await api("/api/v2/miximages/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform_id: s.platform_id,
          ss_game_id: s.ss_game_id,
          default_region: defaultRegion,
          layer_regions: mixStudio.layerRegions,
          build: true,
          force: true,
        }),
      });
      mixStudio.currentSample.region = res.default_region || defaultRegion;
      mixStudio.layerRegions = cloneJson(res.layer_regions || {});
      bumpCacheBust();
      if (statusEl) {
        statusEl.textContent = res.built ? `已保存并合成` : "已保存区域";
      }
      $("mix-regions-popover")?.classList.add("hidden");
      await loadMixSampleFromServer(s.platform_id, s.ss_game_id, mixStudio.currentSample.region, mixStudio.layerRegions);
    } catch (err) {
      if (statusEl) statusEl.textContent = `保存失败: ${err.message}`;
      setMixStatus(`保存区域失败: ${err.message}`);
    }
  }

  async function openMixStudioModal() {
    $("mix-studio-modal").classList.remove("hidden");
    $("mix-exit-overlay")?.classList.add("hidden");
    closeAllMixPopovers();
    mixStudio.rebuildPlatformPinned = false;
    mixStudio.savedSnapshot = "";
    mixStudio.history = [];
    mixStudio.future = [];
    mixStudio.lastHistoryAt = 0;
    mixStudio.currentSample = null;
    mixStudio.workingLayout = null;
    mixStudio.loadedBaselineLayout = null;
    mixStudio.loadedGameKey = "";
    mixStudio.customImagesB64 = {};
    mixStudio.layerRegions = {};
    mixStudio.rects = {};
    mixStudio.sourceAvailability = {};
    mixStudio.images = { screenshot: null, box: null, support: null, wheel: null };
    if ($("mix-guide-mode")) $("mix-guide-mode").value = mixStudio.guideMode || "active";
    resetMixServerPreview();
    $("mix-canvas")?.getContext("2d")?.clearRect(0, 0, 960, 720);
    setMixStatus("正在读取当前服务端 Miximage 配置与全平台样本索引...");
    try {
      const [cfgRes, platRes] = await Promise.all([
        api("/api/v2/miximages/layout"),
        api("/api/v2/miximages/samples?platforms_only=1"),
      ]);
      applyMixServerConfigFields(cfgRes);
      if (cfgRes.layout) setActiveMixLayout(cfgRes.layout);
      mixStudio.samplePlatforms = platRes.platforms || [];
      await loadBezelImages(cfgRes.bezels || []);

      const preferred = state.detailWork || state.selectedWork;
      const prefPid = String(preferred?.platform_id || state.currentPlatform?.id || "").trim().toLowerCase();
      if (prefPid && mixStudio.samplePlatforms.some((p) => p.id === prefPid)) {
        mixStudio.samplePlatform = prefPid;
      } else {
        mixStudio.samplePlatform = mixStudio.samplePlatforms[0]?.id || "";
      }
      renderMixSamplePlatforms();
      const samRes = await api(
        `/api/v2/miximages/samples?platform=${encodeURIComponent(mixStudio.samplePlatform || "")}&limit=500`
      );
      mixStudio.samples = samRes.items || [];
      mixStudio.allSamples = mixStudio.samples.slice();
      renderMixSampleOptions();
      renderMixProfileControls();

      if (mixStudio.samples.length) {
        let initSample = mixStudio.samples[0];
        if (preferred?.ss_game_id) {
          const hit = mixStudio.samples.find((it) => it.platform_id === preferred.platform_id && it.ss_game_id === String(preferred.ss_game_id));
          if (hit) initSample = hit;
        }
        const regSel = $("mix-sample-region");
        const regs = initSample.regions || ["wor", "jp", "us"];
        regSel.innerHTML = regs.map((r) => `<option value="${escHtml(r)}">${escHtml(r)}</option>`).join("");
        regSel.value = initSample.default_region || regs[0];
        populateMixLayerRegionControls(regs, initSample.layer_regions || {});
        await loadMixSampleFromServer(initSample.platform_id, initSample.ss_game_id, regSel.value);
      } else {
        await loadMixMockPreset("fc");
      }
      renderMixInspector();
      refreshMixStudioViews();
      markMixSaved();
      if (state.activeJob?.kind === "rebuild_miximages" && state.activeJob?.status) {
        updateMixInlineJobProgress(state.activeJob.status);
      } else {
        $("mix-job-inline")?.classList.add("hidden");
      }
    } catch (err) {
      setMixStatus(`初始化失败: ${err.message}`);
    }
  }

  function parseMixJsonField(id, label) {
    const raw = String($(id)?.value || "").trim();
    if (!raw) throw new Error(`${label}不能为空`);
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new Error(`${label} JSON 解析失败：${err.message}`);
    }
  }

  function openMixRulesModal() {
    const cfg = mixStudio.configV2 || {};
    $("mix-rules-json").value = JSON.stringify(cfg.rules || [], null, 2);
    $("mix-traits-json").value = JSON.stringify(cfg.traits || {}, null, 2);
    const platSel = $("mix-rules-platform");
    if (platSel) {
      const pid = getActiveMixPlatformId();
      const opts = [`<option value="">预演范围：全部平台</option>`];
      (mixStudio.samplePlatforms || []).forEach((p) => {
        opts.push(`<option value="${escHtml(p.id)}">仅预演 [${escHtml(p.short)}] (${p.count})</option>`);
      });
      platSel.innerHTML = opts.join("");
      platSel.value = pid && (mixStudio.samplePlatforms || []).some((p) => p.id === pid) ? pid : "";
    }
    $("mix-rules-result").textContent = "";
    $("mix-rules-status").textContent = "修改只影响工作室草稿，点击「应用到工作室」后再用工作室的保存按钮落盘。";
    $("mix-rules-modal").classList.remove("hidden");
  }

  function closeMixRulesModal() {
    $("mix-rules-modal").classList.add("hidden");
  }

  function applyMixRulesModal() {
    try {
      const rules = parseMixJsonField("mix-rules-json", "布局规则");
      const traits = parseMixJsonField("mix-traits-json", "平台特性");
      if (!Array.isArray(rules) || !rules.length) throw new Error("布局规则必须是非空数组");
      if (!traits || Array.isArray(traits) || typeof traits !== "object") throw new Error("平台特性必须是 JSON 对象");
      pushMixHistory();
      if (!mixStudio.configV2) mixStudio.configV2 = {};
      mixStudio.configV2.rules = rules;
      mixStudio.configV2.traits = traits;
      closeMixRulesModal();
      renderMixProfileControls();
      renderMixInspector();
      refreshMixStudioViews();
      setMixStatus("规则/特性已应用到工作室草稿（未保存，点击保存按钮落盘）");
    } catch (err) {
      $("mix-rules-status").textContent = `应用失败：${err.message}`;
    }
  }

  function resetMixRulesModal() {
    const cfg = mixStudio.configV2 || {};
    $("mix-rules-json").value = JSON.stringify(cfg.default_rules || [], null, 2);
    $("mix-traits-json").value = JSON.stringify(cfg.default_traits || {}, null, 2);
    $("mix-rules-status").textContent = "已填入系统默认规则与平台特性（尚未应用）。";
    $("mix-rules-result").textContent = "";
  }

  async function previewMixRulesModal() {
    const btn = $("btn-mix-rules-preview");
    const statusEl = $("mix-rules-status");
    const resultEl = $("mix-rules-result");
    let rules;
    let traits;
    try {
      rules = parseMixJsonField("mix-rules-json", "布局规则");
      traits = parseMixJsonField("mix-traits-json", "平台特性");
      if (!Array.isArray(rules) || !rules.length) throw new Error("布局规则必须是非空数组");
      if (!traits || Array.isArray(traits) || typeof traits !== "object") throw new Error("平台特性必须是 JSON 对象");
    } catch (err) {
      statusEl.textContent = `预演失败：${err.message}`;
      return;
    }
    if (btn) btn.disabled = true;
    statusEl.textContent = "正在扫描全库并模拟规则影响...";
    resultEl.textContent = "";
    try {
      const targetPlat = ($("mix-rules-platform")?.value || "").trim().toLowerCase();
      const res = await api("/api/v2/miximages/rules/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: targetPlat,
          config_draft: buildMixConfigDraft({ rules, traits }),
        }),
      });
      const lines = [
        `样本总数：${res.total ?? 0}`,
        `生效布局会变化：${res.changed_count ?? 0}`,
        "",
        "布局命中分布：",
      ];
      (res.distribution || []).forEach((d) => {
        lines.push(`  ${d.profile_name || d.profile_id}: ${d.count}`);
      });
      if (res.rule_counts?.length) {
        lines.push("", "规则命中次数（含被更高优先级覆盖）：");
        res.rule_counts.forEach((r) => lines.push(`  ${r.rule_id}: ${r.count}`));
      }
      if (res.changed_samples?.length) {
        lines.push("", "变化样例：");
        res.changed_samples.forEach((it) => {
          lines.push(`  [${it.platform_id}] ${it.title} (${it.ss_game_id}) ${it.profile_before || "-"} -> ${it.profile_after || "-"}`);
        });
      }
      resultEl.textContent = lines.join("\n");
      statusEl.textContent = "预演完成（未保存任何改动）。";
    } catch (err) {
      statusEl.textContent = `预演失败：${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function initMixCanvasEvents() {
    const canvas = $("mix-canvas");
    if (!canvas) return;

    const toCanvasCoords = (ev) => {
      const activeLayout = getPreviewLayout() || getActiveMixLayout();
      const rect = canvas.getBoundingClientRect();
      const cw = activeLayout?.canvas_width || 960;
      const ch = activeLayout?.canvas_height || 720;
      return [
        ((ev.clientX - rect.left) / rect.width) * cw,
        ((ev.clientY - rect.top) / rect.height) * ch,
      ];
    };

    canvas.addEventListener("pointerdown", (ev) => {
      const activeLayout = getActiveMixLayout();
      if (!activeLayout) return;
      const [cx, cy] = toCanvasCoords(ev);
      const actRect = mixStudio.rects[mixStudio.activeLayer];
      if (actRect && Math.hypot(cx - actRect.handleX, cy - actRect.handleY) <= 15) {
        pushMixHistory();
        const cfg = activeLayout?.layers?.[mixStudio.activeLayer];
        if (!cfg) return;
        mixStudio.drag = {
          mode: "resize",
          layer: mixStudio.activeLayer,
          startCx: cx,
          startCy: cy,
          origW: cfg.max_w,
          origH: cfg.max_h,
        };
        canvas.setPointerCapture(ev.pointerId);
        canvas.classList.add("dragging");
        return;
      }

      const layersCfg = activeLayout.layers;
      const order = Object.keys(MIX_LAYER_META);
      const topFirst = [...order].sort((a, b) => (layersCfg[b].z - layersCfg[a].z) || (order.indexOf(b) - order.indexOf(a)));
      const hit = topFirst.find((k) => {
        const r = mixStudio.rects[k];
        if (!r) return false;
        const inImg = cx >= r.px && cx <= r.px + r.w && cy >= r.py && cy <= r.py + r.h;
        const inReg = cx >= r.rx && cx <= r.rx + r.rw && cy >= r.ry && cy <= r.ry + r.rh;
        return inImg || inReg;
      });
      if (!hit) return;

      if (hit !== mixStudio.activeLayer) {
        mixStudio.activeLayer = hit;
        renderMixInspector();
      }
      pushMixHistory();
      const cfg = activeLayout?.layers?.[hit];
      if (!cfg) return;
      mixStudio.drag = {
        mode: "move",
        layer: hit,
        startCx: cx,
        startCy: cy,
        origX: cfg.x,
        origY: cfg.y,
        anchor: cfg.anchor,
      };
      canvas.setPointerCapture(ev.pointerId);
      canvas.classList.add("dragging");
      refreshMixStudioViews();
    });

    canvas.addEventListener("pointermove", (ev) => {
      const activeLayout = getActiveMixLayout();
      if (!mixStudio.drag || !activeLayout) return;
      const [cx, cy] = toCanvasCoords(ev);
      const dx = Math.round(cx - mixStudio.drag.startCx);
      const dy = Math.round(cy - mixStudio.drag.startCy);
      const cfg = activeLayout.layers[mixStudio.drag.layer];
      if (!cfg) return;

      if (mixStudio.drag.mode === "move") {
        const anc = mixStudio.drag.anchor;
        const [vp, hp] = anc === "center" ? ["middle", "center"] : anc.split("-");
        cfg.x = mixStudio.drag.origX + (hp === "right" ? -dx : dx);
        cfg.y = mixStudio.drag.origY + (vp === "bottom" ? -dy : dy);
      } else if (mixStudio.drag.mode === "resize") {
        cfg.max_w = Math.max(24, Math.min(activeLayout.canvas_width || 960, mixStudio.drag.origW + dx));
        cfg.max_h = Math.max(24, Math.min(activeLayout.canvas_height || 720, mixStudio.drag.origH + dy));
      }
      syncRectFromWorkingLayer(mixStudio.drag.layer);
      syncInspectorInputValues();
      refreshMixStudioViews();
    });

    const endDrag = () => {
      if (!mixStudio.drag) return;
      mixStudio.drag = null;
      canvas.classList.remove("dragging");
      scheduleMixPreview(true);
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  }

  // 事件绑定
  async function refreshAppCache(rebuildMix = false) {
    const msgEl = $("settings-cache-msg");
    if (msgEl) msgEl.textContent = rebuildMix ? "正在启动全库 Miximage 后台重建..." : "正在刷新前后端缓存与列表索引...";
    try {
      let rebuilt = 0;
      let failed = 0;
      if (rebuildMix) {
        const jobRes = await api("/api/v2/miximages/rebuild", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ async: true, include_missing: false, force: true }),
        });
        if (!jobRes.job) throw new Error("服务端未返回重建任务");
        const st = await runTrackedJob(jobRes.job.job_id, null, {
          kind: "rebuild_miximages",
          title: "全部平台",
        });
        const stats = st?.result || {};
        rebuilt = stats.rebuilt ?? 0;
        failed = stats.failed ?? 0;
        if (st?.state === "cancelled") {
          if (msgEl) msgEl.textContent = "Miximage 重建已停止";
          return;
        }
      }
      const res = await api("/api/v2/cache/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear_miximages: false, rebuild_miximages: false }),
      });
      bumpCacheBust();
      await loadHealth();
      await loadPlatforms();
      if (state.page === "gamelist" && state.currentPlatform) {
        await fetchPlatformWorks();
      } else if (state.page === "detail" && state.detailWork) {
        await openDetail(state.detailWork.work_key);
      }
      if (msgEl) {
        msgEl.textContent = rebuildMix
          ? `✅ 已重建 ${rebuilt} 张 Miximage（失败 ${failed}）并刷新页面图片缓存`
          : "✅ 页面图片与数据索引缓存已刷新（所有预览图已强制更新版本号）";
      }
    } catch (err) {
      if (msgEl) msgEl.textContent = `刷新缓存失败: ${err.message}`;
    }
  }

  // ---- 批量刮削：多选平台 ----
  function scrapeMultiPlatforms() {
    return (state.allPlatforms || state.platforms || [])
      .filter((p) => Number(p.work_count || 0) > 0)
      .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), "zh-CN"));
  }

  function renderScrapeMultiList() {
    const box = $("scrape-multi-list");
    if (!box) return;
    const list = scrapeMultiPlatforms();
    if (!list.length) {
      box.innerHTML = '<span class="muted" style="font-size:12px;">暂无已扫描的平台</span>';
      return;
    }
    box.innerHTML = list.map((p) => `
      <label class="scrape-chip" title="${escHtml(p.name || p.id)}">
        <input type="checkbox" value="${escHtml(p.id)}" />
        <span>${escHtml(p.short || p.id)}</span>
        <span class="cnt">${Number(p.work_count || 0)}</span>
      </label>`).join("");
  }

  function setScrapeMultiChecked(on) {
    document.querySelectorAll("#scrape-multi-list input[type=checkbox]").forEach((el) => { el.checked = on; });
  }

  async function startMultiPlatformScrape() {
    const ids = [...document.querySelectorAll("#scrape-multi-list input[type=checkbox]:checked")].map((el) => el.value);
    if (!ids.length) {
      alert("请先勾选至少一个平台");
      return;
    }
    const mode = $("scrape-multi-mode")?.value || "full";
    const btn = $("btn-scrape-multi-start");
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "启动中…";
    try {
      const start = await api("/api/v2/scrape/platforms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platforms: ids, mode }),
      });
      $("ss-config-modal")?.classList.add("hidden");
      await runTrackedJob(start.job.job_id, null, {
        kind: "scrape_platforms",
        platformIds: ids,
        title: ids.map((i) => i.toUpperCase()).join(", "),
        mode,
      });
      await loadPlatforms();
      if (state.page === "gamelist" && state.currentPlatform) await fetchPlatformWorks();
    } catch (err) {
      alert(`刮削失败: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }

  const openSettings = () => {
    $("settings-modal")?.classList.remove("hidden");
  };
  const closeSettings = () => $("settings-modal")?.classList.add("hidden");
  const returnToSettingsFrom = (modalId) => {
    $(modalId)?.classList.add("hidden");
    openSettings();
  };
  $("btn-open-settings").onclick = openSettings;
  $("btn-close-settings").onclick = closeSettings;
  $("settings-modal-backdrop").onclick = closeSettings;
  applyServerTheme(getInitialTheme(), false);
  $("btn-toggle-theme")?.addEventListener("click", () => {
    const next = document.body.classList.contains("theme-obsidian") ? "artbook" : "obsidian";
    applyServerTheme(next, true);
  });
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyServerTheme(btn.dataset.themeChoice || "artbook", true);
    });
  });
  $("btn-refresh-cache").onclick = () => refreshAppCache(false);
  $("btn-rebuild-mix-cache").onclick = () => {
    if (!confirm("确认强制重建硬盘上全部已存在的 Miximage 缓存吗？")) return;
    refreshAppCache(true);
  };

  $("btn-scan").onclick = triggerScan;
  $("btn-scrape-multi-all").onclick = () => setScrapeMultiChecked(true);
  $("btn-scrape-multi-none").onclick = () => setScrapeMultiChecked(false);
  $("btn-scrape-multi-start").onclick = startMultiPlatformScrape;
  $("btn-lan").onclick = () => { closeSettings(); openLanModal(false); };
  $("btn-back-lan").onclick = () => returnToSettingsFrom("lan-modal");
  $("btn-close-lan").onclick = () => $("lan-modal").classList.add("hidden");
  $("lan-modal-backdrop").onclick = () => $("lan-modal").classList.add("hidden");

  $("btn-start-upload").onclick = startRomUpload;

  $("btn-open-fs").onclick = openFsModal;
  $("btn-close-fs").onclick = () => $("fs-modal").classList.add("hidden");
  $("fs-modal-backdrop").onclick = () => $("fs-modal").classList.add("hidden");
  $("tab-fs-roms").onclick = () => switchFsTab("roms");
  $("tab-fs-data").onclick = () => switchFsTab("data");
  $("tab-fs-upload").onclick = () => switchFsTab("upload");
  $("btn-fs-mkdir").onclick = fsMkdir;
  $("btn-fs-refresh").onclick = loadFsDir;
  $("fs-search").oninput = loadFsDir;
  $("fs-upload-input").onchange = (ev) => fsUploadFiles(ev.target.files);

  if ($("sort-platforms")) {
    $("sort-platforms").value = uiPrefs.platSort || "default";
  }
  if ($("chk-show-empty")) {
    $("chk-show-empty").checked = Boolean(uiPrefs.platShowEmpty);
  }
  $("sort-platforms").onchange = () => {
    saveUiPrefs({ platSort: $("sort-platforms").value || "default" });
    renderPlatforms();
  };
  $("chk-show-empty").onchange = () => {
    saveUiPrefs({ platShowEmpty: Boolean($("chk-show-empty").checked) });
    loadPlatforms();
  };
  $("brand-home").onclick = () => showPage("systems");
  $("btn-global-search").onclick = openGlobalSearch;
  $("btn-close-global-search").onclick = closeGlobalSearch;
  $("global-search-backdrop").onclick = closeGlobalSearch;
  $("btn-close-release-docs").onclick = closeReleaseDocs;
  $("release-docs-backdrop").onclick = closeReleaseDocs;
  $("btn-close-doc-upload").onclick = closeDocUploadModal;
  $("doc-upload-backdrop").onclick = closeDocUploadModal;
  $("doc-upload-release").onchange = syncDocUploadReleaseInfo;
  document.querySelectorAll("[data-doc-mode]").forEach((btn) => {
    btn.onclick = () => {
      docUploadMode = btn.dataset.docMode === "text" ? "text" : "file";
      syncDocUploadModeUI();
    };
  });
  $("btn-doc-save").onclick = saveDocUpload;
  $("btn-doc-view-existing").onclick = () => {
    const rel = selectedDocRelease();
    const docs = (rel?.documents || []).filter((doc) => String(doc.text || "").trim());
    if (!docs.length) return;
    closeDocUploadModal();
    openReleaseDocs(rel, "docs");
  };
  $("global-search-input").addEventListener("input", (e) => {
    const q = e.target.value;
    if (globalSearchTimer) clearTimeout(globalSearchTimer);
    globalSearchTimer = setTimeout(() => runGlobalSearch(q), 170);
  });
  $("global-search-input").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!globalSearchItems.length) return;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      globalSearchActive = Math.max(0, Math.min(globalSearchItems.length - 1, globalSearchActive + delta));
      updateGlobalSearchActive();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      chooseGlobalSearchResult();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeGlobalSearch();
    }
  });
  $("global-search-results").addEventListener("click", (e) => {
    const row = e.target.closest(".gs-result");
    if (!row) return;
    const idx = Number(row.dataset.index);
    if (Number.isFinite(idx)) chooseGlobalSearchResult(idx);
  });
  $("global-search-results").addEventListener("mouseover", (e) => {
    const row = e.target.closest(".gs-result");
    if (!row) return;
    const idx = Number(row.dataset.index);
    if (Number.isFinite(idx) && idx !== globalSearchActive) {
      globalSearchActive = idx;
      updateGlobalSearchActive();
    }
  });
  document.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName;
    const editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable;
    if (e.key === "/" && !editable && !e.ctrlKey && !e.metaKey && !e.altKey && $("global-search-modal").classList.contains("hidden")) {
      e.preventDefault();
      openGlobalSearch();
    } else if (e.key === "Escape" && !$("global-search-modal").classList.contains("hidden")) {
      closeGlobalSearch();
    } else if (e.key === "Escape" && !$("doc-upload-modal").classList.contains("hidden")) {
      closeDocUploadModal();
    } else if (e.key === "Escape" && !$("release-docs-modal").classList.contains("hidden")) {
      closeReleaseDocs();
    }
  });
  $("btn-back").onclick = async () => {
    if (state.page === "detail") {
      const btn = $("btn-back");
      if (btn) btn.disabled = true;
      try {
        await showGamelistFromDetail();
      } finally {
        if (btn) btn.disabled = false;
      }
    } else {
      showPage("systems");
    }
  };
  $("btn-stage-mix").onclick = () => {
    stopPreviewVideo();
  };
  $("btn-stage-video").onclick = togglePreviewVideo;
  $("btn-scrape-platform").onclick = openPlatformScrapeModal;
  $("btn-close-ps").onclick = () => $("platform-scrape-modal").classList.add("hidden");
  $("platform-scrape-modal-backdrop").onclick = () => $("platform-scrape-modal").classList.add("hidden");
  $("btn-ps-quick").onclick = () => startPlatformScrape("quick");
  $("btn-ps-full").onclick = () => startPlatformScrape("full");
  $("btn-ps-fill-quick").onclick = () => startPlatformScrape("fill_quick");
  $("btn-ps-fill-full").onclick = () => startPlatformScrape("fill_full");
  $("btn-job-close").onclick = () => $("job-status-modal").classList.add("hidden");
  $("job-status-modal-backdrop").onclick = () => $("job-status-modal").classList.add("hidden");
  $("btn-job-go-page").onclick = goToJobPage;
  $("job-banner").onclick = openJobStatusModal;
  $("job-banner").onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openJobStatusModal();
    }
  };
  $("btn-scrape-work").onclick = () => openSingleWorkScrapeModal("");
  $("btn-open-game-settings").onclick = openGameSettingsModal;
  $("btn-close-game-settings").onclick = () => $("game-settings-modal").classList.add("hidden");
  $("game-settings-modal-backdrop").onclick = () => $("game-settings-modal").classList.add("hidden");
  $("btn-gs-scrape").onclick = () => {
    $("game-settings-modal").classList.add("hidden");
    openSingleWorkScrapeModal("");
  };
  $("btn-gs-build-mix").onclick = buildDetailMiximage;
  $("btn-close-sw").onclick = () => $("scrape-work-modal").classList.add("hidden");
  $("scrape-work-modal-backdrop").onclick = () => $("scrape-work-modal").classList.add("hidden");
  $("btn-sw-search").onclick = () => searchScrapeModalCandidates(false);
  $("btn-sw-probe").onclick = () => searchScrapeModalCandidates(true);
  $("sw-query-input").onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      searchScrapeModalCandidates(false);
    }
  };
  $("btn-sw-reg-all").onclick = () => {
    const boxes = Array.from(document.querySelectorAll(".sw-region-chk"));
    const allChecked = boxes.every((b) => b.checked);
    boxes.forEach((b) => { b.checked = !allChecked; });
  };
  $("btn-sw-media-all").onclick = () => {
    document.querySelectorAll(".sw-media-chk").forEach((b) => { b.checked = true; });
  };
  $("btn-sw-media-core").onclick = () => {
    const core = new Set(["box2dfront", "box3d", "wheel", "support", "screenshot", "fanart", "video"]);
    document.querySelectorAll(".sw-media-chk").forEach((b) => { b.checked = core.has(b.value); });
  };
  $("btn-sw-start").onclick = runSingleWorkScrapeFromModal;
  $("btn-ss-search").onclick = searchSsCandidates;
  $("btn-open-detail").onclick = () => state.selectedWork && openDetail(state.selectedWork.work_key);
  initSortState();
  $("search-input").addEventListener("input", () => {
    refreshWorksView(true);
    if (!$("search-filter-menu").classList.contains("hidden")) renderSearchFilterMenu();
  });
  $("search-input").addEventListener("click", (e) => {
    e.stopPropagation();
    showSearchFilterMenu();
  });
  $("search-input").addEventListener("focus", () => showSearchFilterMenu());
  $("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideSearchFilterMenu();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search-filter-wrap")) hideSearchFilterMenu();
    if (!e.target.closest(".sort-inline")) $("sort-inline")?.classList.remove("open");
  });
  $("btn-bind-ssid").onclick = bindSsid;
  $("btn-save-overrides").onclick = saveOverrides;
  $("btn-gal-by-region").onclick = () => setGalleryGroupBy("region");
  $("btn-gal-by-type").onclick = () => setGalleryGroupBy("type");
  $("btn-gal-flat").onclick = () => setGalleryGroupBy("flat");
  $("gallery-filter-type").onchange = renderMediaGallery;
  $("gallery-filter-region").onchange = renderMediaGallery;
  $("btn-open-asset-upload").onclick = openAssetUploadModal;
  $("btn-close-asset-upload").onclick = () => $("asset-upload-modal").classList.add("hidden");
  $("asset-upload-modal-backdrop").onclick = () => $("asset-upload-modal").classList.add("hidden");
  $("btn-upload-asset").onclick = uploadCustomAssetForDetail;
  $("asset-only-missing").onchange = () => {
    assetModalState.onlyMissing = $("asset-only-missing").checked;
    renderAssetModalGrid();
  };
  document.querySelectorAll(".asset-mode-btn").forEach((btn) => {
    btn.onclick = () => {
      assetModalState.actionMode = btn.dataset.mode || "borrow";
      syncAssetActionModeUI();
    };
  });
  document.querySelectorAll(".borrow-src-btn").forEach((btn) => {
    btn.onclick = () => {
      const nextSrc = btn.dataset.src || "ss";
      assetModalState.borrowSrc = nextSrc;
      if (nextSrc === "self") {
        // 切换至“本作品其他区域”时默认展示全部其他区，避免被目标区过滤成空
        $("borrow-filter-region").value = "";
      }
      syncBorrowSourceUI();
    };
  });
  $("borrow-filter-type").onchange = () => {
    assetModalState.selectedType = $("borrow-filter-type").value || assetModalState.selectedType;
    syncBorrowSourceUI();
    renderAssetModalGrid();
  };
  $("borrow-filter-region").onchange = () => {
    if (assetModalState.borrowSrc === "self") runBorrowSearch();
  };
  $("borrow-include-variants").onchange = () => {
    if (assetModalState.borrowSrc === "self") runBorrowSearch();
  };
  $("btn-borrow-search").onclick = runBorrowSearch;
  $("borrow-query-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runBorrowSearch();
    }
  });

  $("btn-open-ss-config").onclick = () => { closeSettings(); openSsConfigModal(); };
  $("btn-back-ss-config").onclick = () => returnToSettingsFrom("ss-config-modal");
  $("btn-close-ss-config").onclick = () => $("ss-config-modal").classList.add("hidden");
  $("ss-config-modal-backdrop").onclick = () => $("ss-config-modal").classList.add("hidden");
  $("btn-check-ss-quota").onclick = checkSsQuota;
  $("btn-save-ss-creds").onclick = saveSsCredentialsForm;
  $("btn-save-ss-regions").onclick = saveSsRegionsForm;
  $("btn-global-configured").onclick = () => startGlobalScrape("configured");
  $("btn-global-quick").onclick = () => startGlobalScrape("quick");
  $("btn-global-fill-quick").onclick = () => startGlobalScrape("fill_quick");
  $("btn-global-fill-full").onclick = () => startGlobalScrape("fill_full");

  $("btn-view-raw").onclick = () => {
    $("game-settings-modal")?.classList.add("hidden");
    openRawAndAuditModal("");
  };
  $("btn-audit-backfill").onclick = () => {
    $("game-settings-modal")?.classList.add("hidden");
    openRawAndAuditModal("ss");
  };
  $("src-raw-ss").onclick = () => switchRawSource("ss");
  $("src-raw-gf").onclick = () => switchRawSource("gf");
  $("tab-raw-visual").onclick = () => switchRawTab("visual");
  $("tab-raw-code").onclick = () => switchRawTab("code");
  $("btn-copy-raw-json").onclick = () => copyText($("raw-json-pre").textContent || "", $("btn-copy-raw-json"));
  $("btn-close-raw").onclick = () => $("raw-modal").classList.add("hidden");
  $("raw-modal-backdrop").onclick = () => $("raw-modal").classList.add("hidden");
  $("btn-do-backfill-offline").onclick = () => runWorkBackfill(false);
  $("btn-do-backfill-download").onclick = () => runWorkBackfill(true);

  // ---- 运行日志 ----
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  let logsTimer = null;
  function renderLogs(items) {
    const box = $("logs-list");
    if (!box) return;
    if (!items || !items.length) {
      box.innerHTML = '<div class="logs-empty">暂无日志</div>';
      return;
    }
    box.innerHTML = items.map((e) => {
      const lv = String(e.level || "info").toLowerCase();
      const src = String(e.source || "");
      const msg = String(e.message || "");
      const fields = e.fields ? " " + JSON.stringify(e.fields) : "";
      return `<div class="logs-row"><span class="t">${e.ts || ""}</span><span class="lv ${lv}">${lv}</span><span class="src">${src}</span><span class="msg">${escapeHtml(msg + fields)}</span></div>`;
    }).join("");
    box.scrollTop = box.scrollHeight;
  }
  async function loadLogs() {
    const lv = $("logs-level")?.value || "";
    const box = $("logs-list");
    if (box && !box.innerHTML.trim()) box.textContent = "加载中…";
    try {
      const res = await api(`/api/v2/logs?limit=500${lv ? `&level=${encodeURIComponent(lv)}` : ""}`);
      renderLogs(res.logs || []);
    } catch (err) {
      if (box) box.innerHTML = `<div class="logs-empty">读取失败：${escapeHtml(err.message)}</div>`;
    }
  }
  function openLogsModal() {
    $("logs-modal").classList.remove("hidden");
    loadLogs();
  }
  function closeLogsModal() {
    $("logs-modal").classList.add("hidden");
    if (logsTimer) { clearInterval(logsTimer); logsTimer = null; }
    const auto = $("logs-auto"); if (auto) auto.checked = false;
  }
  $("btn-open-logs").onclick = () => { closeSettings(); openLogsModal(); };
  $("btn-open-prefs-systems").onclick = () => { closeSettings(); openPrefsModal("systems"); };
  $("btn-open-prefs-gamelist").onclick = () => { closeSettings(); openPrefsModal("gamelist"); };
  $("btn-open-prefs-detail").onclick = () => { closeSettings(); openPrefsModal("detail"); };
  $("btn-back-prefs").onclick = () => returnToSettingsFrom("prefs-modal");
  $("btn-close-prefs").onclick = () => $("prefs-modal")?.classList.add("hidden");
  $("prefs-modal-backdrop").onclick = () => $("prefs-modal")?.classList.add("hidden");
  document.querySelectorAll("[data-prefs-tab]").forEach((btn) => {
    btn.onclick = () => switchPrefsTab(btn.dataset.prefsTab);
  });
  const bindPrefsLiveSave = () => {
    const platSort = $("pref-plat-sort")?.value || "default";
    const platShowEmpty = Boolean($("pref-plat-show-empty")?.checked);
    const listSort = $("pref-list-sort")?.value || "date_alpha";
    const delayVal = Math.max(1, Math.min(30, Number($("pref-list-autoplay-delay")?.value || 3)));
    const detailMode = $("pref-detail-gallery-mode")?.value || "region";
    const needReloadPlat = platShowEmpty !== Boolean(uiPrefs.platShowEmpty);
    const needResortList = listSort !== uiPrefs.listSortPreset;
    saveUiPrefs({
      platSort,
      platShowEmpty,
      platShowYear: Boolean($("pref-plat-show-year")?.checked),
      platShowMfg: Boolean($("pref-plat-show-mfg")?.checked),
      platShowSize: Boolean($("pref-plat-show-size")?.checked),
      listAutoplay: Boolean($("pref-list-autoplay")?.checked),
      listAutoplayDelay: delayVal,
      listAutoplayMuted: Boolean($("pref-list-autoplay-muted")?.checked),
      listSortPreset: listSort,
      listShowRegionSwitch: Boolean($("pref-list-show-region-switch")?.checked),
      listShowVerTag: Boolean($("pref-list-show-ver-tag")?.checked),
      listShowDiscTag: Boolean($("pref-list-show-disc-tag")?.checked),
      detailGalleryMode: detailMode,
      detailShowGf: Boolean($("pref-detail-show-gf")?.checked),
    });
    if ($("sort-platforms")) $("sort-platforms").value = platSort;
    if ($("chk-show-empty")) $("chk-show-empty").checked = platShowEmpty;
    if (needReloadPlat) loadPlatforms();
    else renderPlatforms();
    if (needResortList && SORT_PRESETS[listSort]) {
      applySortPreset(listSort);
    } else if (state.page === "gamelist") {
      renderWorksList();
      if (state.selectedWork) renderStageRegionSwitcher(state.selectedWork);
    }
    state.galleryGroupBy = ["region", "type", "flat"].includes(detailMode) ? detailMode : "region";
    if (state.page === "detail" && state.detailWork) {
      renderDetailGfShowcase();
      renderMediaGallery();
    }
    if ($("prefs-save-msg")) $("prefs-save-msg").textContent = "已实时应用并保存到本地配置。";
  };
  [
    "pref-plat-sort", "pref-plat-show-empty", "pref-plat-show-year", "pref-plat-show-mfg", "pref-plat-show-size",
    "pref-list-autoplay", "pref-list-autoplay-delay", "pref-list-autoplay-muted", "pref-list-sort",
    "pref-list-show-region-switch", "pref-list-show-ver-tag", "pref-list-show-disc-tag",
    "pref-detail-gallery-mode", "pref-detail-show-gf",
  ].forEach((id) => {
    const el = $(id);
    if (el) el.onchange = bindPrefsLiveSave;
  });
  $("btn-prefs-reset-defaults").onclick = () => {
    saveUiPrefs({ ...DEFAULT_UI_PREFS });
    applyServerTheme(DEFAULT_UI_PREFS.theme, true);
    syncPrefsModalInputs();
    bindPrefsLiveSave();
    if ($("prefs-save-msg")) $("prefs-save-msg").textContent = "已恢复默认页面与播放设置。";
  };
  $("btn-close-logs").onclick = closeLogsModal;
  $("logs-modal-backdrop").onclick = closeLogsModal;
  $("btn-logs-refresh").onclick = loadLogs;
  $("logs-level").onchange = loadLogs;
  $("logs-auto").onchange = (e) => {
    if (logsTimer) { clearInterval(logsTimer); logsTimer = null; }
    if (e.target.checked) logsTimer = setInterval(loadLogs, 5000);
  };
  $("btn-logs-clear").onclick = async () => {
    if (!confirm("清空服务端运行日志？此操作不可撤销。")) return;
    try {
      await api("/api/v2/logs/clear", { method: "POST" });
      await loadLogs();
    } catch (err) {
      alert(`清空失败：${err.message}`);
    }
  };

  $("btn-open-gf").onclick = () => { closeSettings(); openGfModal(); };  $("btn-back-gf").onclick = () => returnToSettingsFrom("gf-modal");
  $("btn-close-gf").onclick = () => $("gf-modal").classList.add("hidden");
  $("gf-modal-backdrop").onclick = () => $("gf-modal").classList.add("hidden");
  $("btn-gf-refresh").onclick = loadGfList;
  $("gf-filter-status").onchange = loadGfList;
  $("gf-search").oninput = loadGfList;
  $("gf-import-file").onchange = (ev) => importGfFiles(ev.target.files);
  $("btn-gf-resolve-ap").onclick = resolveAllAlsoPlayingCovers;

  $("btn-open-ss-mgr").onclick = () => { closeSettings(); openSsMgrModal(); };
  $("btn-back-ss-mgr").onclick = () => returnToSettingsFrom("ss-mgr-modal");
  $("btn-close-ss-mgr").onclick = () => $("ss-mgr-modal").classList.add("hidden");
  $("ss-mgr-modal-backdrop").onclick = () => $("ss-mgr-modal").classList.add("hidden");
  $("btn-ss-mgr-refresh").onclick = loadSsArchivesList;
  $("ss-mgr-filter-status").onchange = loadSsArchivesList;
  $("ss-mgr-search").oninput = loadSsArchivesList;
  $("ss-mgr-import-file").onchange = (ev) => importSsArchiveFiles(ev.target.files);
  $("btn-ss-mgr-backfill").onclick = backfillAllSsArchives;

  // Miximage 调校工作室事件
  let mixPendingExitAction = "close";
  const performMixStudioExit = (action = "close") => {
    $("mix-exit-overlay")?.classList.add("hidden");
    closeAllMixPopovers();
    if (action === "back") {
      returnToSettingsFrom("mix-studio-modal");
    } else {
      $("mix-studio-modal").classList.add("hidden");
    }
  };
  const attemptCloseMixStudio = (action = "close") => {
    if (!hasMixChanges()) {
      performMixStudioExit(action);
      return;
    }
    mixPendingExitAction = action;
    closeAllMixPopovers();
    $("mix-exit-overlay")?.classList.remove("hidden");
  };
  $("btn-open-mix-studio").onclick = () => { closeSettings(); openMixStudioModal(); };
  $("btn-back-mix-studio").onclick = () => attemptCloseMixStudio("back");
  $("btn-close-mix-studio").onclick = () => attemptCloseMixStudio("close");
  $("mix-studio-modal-backdrop").onclick = () => attemptCloseMixStudio("close");
  $("btn-mix-exit-stay").onclick = () => $("mix-exit-overlay")?.classList.add("hidden");
  $("btn-mix-exit-discard").onclick = () => performMixStudioExit(mixPendingExitAction);
  $("btn-mix-exit-save").onclick = () => {
    $("mix-exit-overlay")?.classList.add("hidden");
    toggleMixPopover("mix-save-popover");
  };
  $("mix-exit-overlay").onclick = (ev) => {
    if (ev.target === $("mix-exit-overlay")) $("mix-exit-overlay").classList.add("hidden");
  };
  $("tab-mix-editor").onclick = () => switchMixTab("editor");
  $("tab-mix-real").onclick = () => switchMixTab("real");
  $("btn-mix-load-toggle").onclick = () => toggleMixPopover("mix-load-popover");
  $("btn-mix-tools-toggle").onclick = () => toggleMixPopover("mix-tools-popover");
  $("btn-mix-reset-toggle").onclick = () => toggleMixPopover("mix-reset-popover");
  $("btn-mix-save-toggle").onclick = () => toggleMixPopover("mix-save-popover");
  $("btn-mix-regions-toggle").onclick = () => toggleMixPopover("mix-regions-popover");
  $("mix-canvas-bg").onchange = () => {
    const wrap = $("mix-canvas-wrap");
    const v = $("mix-canvas-bg").value;
    wrap.className = `mix-canvas-wrap bg-${v}`;
    updateMixSampleTextAndFanart();
  };
  $("mix-guide-mode").onchange = () => {
    mixStudio.guideMode = $("mix-guide-mode").value || "active";
    refreshMixStudioViews();
  };
  $("chk-mix-boxes").onchange = refreshMixStudioViews;
  $("btn-mix-render-pil").onclick = () => requestMixServerPreview();
  $("mix-sample-platform").onchange = () => {
    mixStudio.samplePlatform = ($("mix-sample-platform").value || "").trim().toLowerCase();
    if ($("mix-sample-search")) $("mix-sample-search").value = "";
    loadMixSampleOptions("", { autoSelectFirst: true, platformOverride: mixStudio.samplePlatform });
  };
  $("mix-sample-game").onchange = () => {
    const val = $("mix-sample-game").value;
    if (!val || !val.includes("::")) return;
    const [pid, gid] = val.split("::");
    const item = (mixStudio.samples || []).find((it) => it.platform_id === pid && it.ss_game_id === gid)
      || (mixStudio.allSamples || []).find((it) => it.platform_id === pid && it.ss_game_id === gid);
    const same = mixStudio.currentSample && mixStudio.currentSample.platform_id === pid && mixStudio.currentSample.ss_game_id === gid;
    const regSel = $("mix-sample-region");
    const regs = item?.regions || ["wor"];
    regSel.innerHTML = regs.map((r) => `<option value="${escHtml(r)}">${escHtml(r)}</option>`).join("");
    regSel.value = item?.default_region || regs[0];
    if (same) syncMixLayerRegionsFromInputs();
    const lr = same ? mixStudio.layerRegions : (item?.layer_regions || undefined);
    loadMixSampleFromServer(pid, gid, regSel.value, lr);
  };
  $("mix-sample-region").onchange = () => {
    const s = mixStudio.currentSample;
    if (!s?.platform_id || !s?.ss_game_id) return;
    loadMixSampleFromServer(s.platform_id, s.ss_game_id, $("mix-sample-region").value);
  };
  $("mix-sample-search").oninput = () => {
    clearTimeout(mixStudio.searchTimer);
    const q = $("mix-sample-search").value.trim();
    mixStudio.searchTimer = setTimeout(() => loadMixSampleOptions(q), 250);
  };
  ["screenshot", "box", "support", "wheel"].forEach((layer) => {
    const sel = $(`mix-layer-region-${layer}`);
    if (sel) {
      sel.onchange = () => {
        syncMixLayerRegionsFromInputs();
        const statusEl = $("mix-region-status");
        if (statusEl) statusEl.textContent = "已改，点击保存生效";
        refreshMixStudioViews();
      };
    }
  });
  $("btn-mix-save-regions").onclick = saveMixRegionPreferences;
  document.querySelectorAll(".mix-mock-btn").forEach((btn) => {
    btn.onclick = () => {
      $("mix-tools-popover")?.classList.add("hidden");
      loadMixMockPreset(btn.dataset.mock);
    };
  });
  $("chk-mix-profiles-enabled").onchange = () => {
    if (!mixStudio.profilesCfg) return;
    pushMixHistory();
    mixStudio.profilesCfg.enabled = $("chk-mix-profiles-enabled").checked;
    renderMixProfileControls();
    requestMixServerPreview({ resolveFromRules: true });
  };
  $("chk-mix-apply-traits").onchange = () => {
    renderMixInspector();
    refreshMixStudioViews();
  };
  $("mix-rebuild-platform").onchange = () => {
    mixStudio.rebuildPlatformPinned = true;
    const chosenPid = ($("mix-rebuild-platform").value || "").trim().toLowerCase();
    updateMixActionButtonsText();
    setMixStatus(chosenPid
      ? `已切换重制范围为平台「${chosenPid.toUpperCase()}」`
      : "已切换重制范围为全部平台");
  };
  $("btn-mix-rebuild-only").onclick = () => rebuildMiximagesForSelectedPlatform({ force: false, background: true });
  $("btn-mix-rebuild-force").onclick = () => rebuildMiximagesForSelectedPlatform({ force: true, background: true });
  $("btn-mix-clear-rebuild").onclick = () => clearAndRebuildMiximages();
  $("btn-mix-job-detail")?.addEventListener("click", openJobStatusModal);
  $("btn-mix-job-stop")?.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelActiveJob();
  });
  $("mix-platform-aspect-select").onchange = () => {
    const pid = getActiveMixPlatformId();
    if (!pid || !mixStudio.profilesCfg) return;
    pushMixHistory();
    if (!mixStudio.profilesCfg.platform_aspects) mixStudio.profilesCfg.platform_aspects = {};
    const val = $("mix-platform-aspect-select").value;
    if (val) mixStudio.profilesCfg.platform_aspects[pid] = val;
    else delete mixStudio.profilesCfg.platform_aspects[pid];
    const shot = getActiveMixLayout()?.layers?.screenshot;
    if (shot) shot.aspect_mode = val || "auto";
    renderMixInspector();
    refreshMixStudioViews();
  };
  $("mix-platform-bezel-select").onchange = () => {
    const pid = getActiveMixPlatformId();
    if (!pid || !mixStudio.configV2) return;
    pushMixHistory();
    if (!mixStudio.configV2.traits) mixStudio.configV2.traits = { bezel: {}, aspect: {} };
    if (!mixStudio.configV2.traits.bezel) mixStudio.configV2.traits.bezel = {};
    const val = $("mix-platform-bezel-select").value;
    if (val) mixStudio.configV2.traits.bezel[pid] = val;
    else delete mixStudio.configV2.traits.bezel[pid];
    const shot = getActiveMixLayout()?.layers?.screenshot;
    if (shot) shot.mask_preset = val || "none";
    renderMixInspector();
    refreshMixStudioViews();
  };
  $("btn-mix-save-plat-traits").onclick = saveMixPlatformTraitsOnly;
  document.querySelectorAll("#mix-align-x-group [data-align-x]").forEach((btn) => {
    btn.onclick = () => {
      const key = mixStudio.activeLayer;
      const cfg = getActiveMixLayout()?.layers?.[key];
      if (!cfg) return;
      pushMixHistory();
      cfg.align_x = btn.dataset.alignX || "center";
      syncRectFromWorkingLayer(key);
      renderMixInspector();
      refreshMixStudioViews();
    };
  });
  document.querySelectorAll("#mix-align-y-group [data-align-y]").forEach((btn) => {
    btn.onclick = () => {
      const key = mixStudio.activeLayer;
      const cfg = getActiveMixLayout()?.layers?.[key];
      if (!cfg) return;
      pushMixHistory();
      cfg.align_y = btn.dataset.alignY || "middle";
      syncRectFromWorkingLayer(key);
      renderMixInspector();
      refreshMixStudioViews();
    };
  });
  $("btn-mix-load-target").onclick = () => {
    const key = $("mix-load-target-select")?.value;
    const diffs = mixStudio.configV2?.platform_layout_diffs || {};
    if (!key || !diffs[key]) {
      setMixStatus("未找到可加载的平台/地区配置。");
      return;
    }
    const base = mixStudio.configV2?.base_layout || mixStudio.defaultLayout;
    const merged = mergeMixLayoutClient(base, diffs[key]);
    loadLayoutIntoWorkingCanvas(merged, key.toUpperCase());
  };
  $("btn-mix-load-profile").onclick = () => {
    const pk = $("mix-load-profile-select")?.value || "default";
    if (pk === "default") {
      loadLayoutIntoWorkingCanvas(mixStudio.configV2?.base_layout || mixStudio.defaultLayout, "全局基础默认");
      return;
    }
    const base = mixStudio.defaultProfiles?.[pk] || mixStudio.configV2?.base_layout || mixStudio.defaultLayout;
    const diff = mixStudio.configV2?.custom_profile_diffs?.[pk];
    const merged = diff ? mergeMixLayoutClient(base, diff) : cloneJson(base);
    loadLayoutIntoWorkingCanvas(merged, mixStudio.profilesMeta?.[pk]?.name || pk);
  };
  $("btn-mix-load-preset").onclick = () => {
    const name = $("mix-load-preset-select")?.value;
    const preset = name ? mixStudio.configV2?.saved_presets?.[name] : null;
    if (!preset) {
      setMixStatus("请选择一个已保存的命名方案。");
      return;
    }
    loadLayoutIntoWorkingCanvas(preset, `方案:${name}`);
  };
  $("btn-mix-del-preset").onclick = async () => {
    const name = $("mix-load-preset-select")?.value;
    if (!name) return;
    if (!confirm(`确定删除命名方案「${name}」吗？`)) return;
    try {
      await postMixConfigPatch({ saved_presets: { [name]: null } }, `🗑 已删除命名方案「${name}」`);
    } catch (err) {
      setMixStatus(`删除失败: ${err.message}`);
    }
  };
  $("mix-save-custom-reg").onchange = () => {
    $("mix-save-custom-reg").dataset.touched = "1";
  };
  $("btn-mix-confirm-save").onclick = confirmSaveMixTarget;
  $("btn-mix-reset-active").onclick = () => {
    const base = mixStudio.loadedBaselineLayout;
    if (base) loadLayoutIntoWorkingCanvas(base, "当前样本生效布局");
    else requestMixServerPreview({ resolveFromRules: true });
  };
  $("btn-mix-reset-layer-all").onclick = () => {
    $("btn-mix-reset-layer")?.click();
    closeAllMixPopovers();
  };
  $("btn-mix-clear-game-ov").onclick = () => clearSpecificMixOverride("game");
  $("btn-mix-clear-platreg-ov").onclick = () => clearSpecificMixOverride("platform_region");
  $("btn-mix-clear-plat-ov").onclick = () => clearSpecificMixOverride("platform");
  $("btn-mix-reset-factory").onclick = () => {
    if (mixStudio.defaultLayout) loadLayoutIntoWorkingCanvas(mixStudio.defaultLayout, "出厂 4:3 默认");
  };
  $("mix-crop-mode").onchange = () => {
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
    if (!cfg) return;
    cfg.crop_mode = $("mix-crop-mode").value;
    refreshMixStudioViews();
  };
  $("mix-aspect-mode").onchange = () => {
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
    if (!cfg) return;
    cfg.aspect_mode = $("mix-aspect-mode").value;
    refreshMixStudioViews();
  };
  $("mix-aspect-fit").onchange = () => {
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
    if (!cfg) return;
    cfg.aspect_fit = $("mix-aspect-fit").value || "stretch";
    refreshMixStudioViews();
  };
  $("mix-mask-preset").onchange = async () => {
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
    if (!cfg) return;
    cfg.mask_preset = $("mix-mask-preset").value;
    refreshMixStudioViews();
  };
  $("mix-border-color").oninput = () => {
    pushMixHistory(700);
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
    if (!cfg) return;
    cfg.border_color = $("mix-border-color").value || "#ffffff";
    refreshMixStudioViews();
  };
  const syncSupportExtra = (elId, field, fallback) => {
    const el = $(elId);
    if (!el) return;
    el.onchange = () => {
      pushMixHistory();
      const cfg = getActiveMixLayout({ forWrite: true })?.layers?.support;
      if (!cfg) return;
      cfg[field] = el.value || fallback;
      refreshMixStudioViews();
    };
  };
  syncSupportExtra("mix-support-stack-mode", "stack_mode", "horizontal");
  syncSupportExtra("mix-support-stack-dir", "stack_direction", "rtl");
  syncSupportExtra("mix-support-stack-z", "stack_z_order", "disc1_top");
  $("btn-mix-bezel-ss").onclick = async () => {
    const pid = getActiveMixPlatformId();
    if (!pid) {
      setMixStatus("请先选择一个库内真实游戏样本，再从 ScreenScraper 拉取该平台系统遮罩。");
      return;
    }
    const bezelType = $("mix-bezel-type")?.value || "bezel-4-3";
    const btn = $("btn-mix-bezel-ss");
    btn.disabled = true;
    setMixStatus(`正在从 ScreenScraper 拉取 ${pid} 的 ${bezelType} 遮罩...`);
    try {
      const res = await api("/api/v2/miximages/bezel-from-ss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform_id: pid, bezel_type: bezelType }),
      });
      await loadBezelImages(res.bezels || []);
      pushMixHistory();
      const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
      if (cfg) cfg.mask_preset = res.bezel_id;
      renderMixProfileControls();
      renderMixInspector();
      refreshMixStudioViews();
      setMixStatus(`✅ 已拉取并应用 ${pid} 遮罩 (${res.bezel_id})`);
    } catch (err) {
      setMixStatus(`拉取失败: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  };
  $("mix-bezel-upload").onchange = (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await api("/api/v2/miximages/bezel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: f.name, data_b64: String(reader.result || "") }),
        });
        await loadBezelImages(res.bezels || []);
        pushMixHistory();
        const cfg = getActiveMixLayout({ forWrite: true })?.layers?.screenshot;
        if (cfg) cfg.mask_preset = res.bezel_id;
        renderMixProfileControls();
        renderMixInspector();
        refreshMixStudioViews();
        setMixStatus(`已上传并应用自定义遮罩：${res.bezel_id}`);
      } catch (err) {
        setMixStatus(`上传遮罩失败: ${err.message}`);
      }
    };
    reader.readAsDataURL(f);
    ev.target.value = "";
  };
  $("mix-preset-select").onchange = () => {
    const key = $("mix-preset-select").value;
    if (!key) return;
    const src = key === "default" ? mixStudio.defaultLayout : MIX_PRESETS[key];
    if (src) {
      pushMixHistory();
      setActiveMixLayout(cloneJson(src));
      renderMixInspector();
      refreshMixStudioViews();
      $("mix-tools-popover")?.classList.add("hidden");
      setMixStatus(`已套用预设：${$("mix-preset-select").selectedOptions[0].textContent}`);
    }
  };
  $("btn-mix-center-x").onclick = () => {
    const readLayout = getActiveMixLayout();
    const key = mixStudio.activeLayer;
    const readCfg = readLayout?.layers?.[key];
    if (!readCfg) return;
    const cw = readLayout.canvas_width || 960;
    const [w] = getLayerBoxSize(key);
    const [, hp] = readCfg.anchor === "center" ? ["middle", "center"] : readCfg.anchor.split("-");
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.[key];
    if (!cfg) return;
    cfg.x = hp === "center" ? 0 : Math.round((cw - w) / 2);
    renderMixInspector();
    refreshMixStudioViews();
  };
  $("btn-mix-center-y").onclick = () => {
    const readLayout = getActiveMixLayout();
    const key = mixStudio.activeLayer;
    const readCfg = readLayout?.layers?.[key];
    if (!readCfg) return;
    const ch = readLayout.canvas_height || 720;
    const [, h] = getLayerBoxSize(key);
    const [vp] = readCfg.anchor === "center" ? ["middle", "center"] : readCfg.anchor.split("-");
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.[key];
    if (!cfg) return;
    cfg.y = vp === "middle" ? 0 : Math.round((ch - h) / 2);
    renderMixInspector();
    refreshMixStudioViews();
  };
  const stepActiveMixZ = (dz) => {
    pushMixHistory();
    const cfg = getActiveMixLayout({ forWrite: true })?.layers?.[mixStudio.activeLayer];
    if (!cfg) return;
    cfg.z = Math.max(1, Math.min(20, Number(cfg.z || 1) + dz));
    renderMixInspector();
    refreshMixStudioViews();
  };
  $("btn-mix-z-down").onclick = () => stepActiveMixZ(-1);
  $("btn-mix-z-up").onclick = () => stepActiveMixZ(1);
  $("btn-mix-sync-shadow").onclick = () => {
    const readLayout = getActiveMixLayout();
    const readSrc = readLayout?.layers?.[mixStudio.activeLayer];
    if (!readSrc) return;
    pushMixHistory();
    const activeLayout = getActiveMixLayout({ forWrite: true });
    const src = activeLayout?.layers?.[mixStudio.activeLayer];
    if (!src) return;
    Object.values(activeLayout.layers).forEach((l) => {
      l.shadow_alpha = src.shadow_alpha;
      l.shadow_blur = src.shadow_blur;
      l.shadow_x = src.shadow_x;
      l.shadow_y = src.shadow_y;
    });
    refreshMixStudioViews();
    setMixStatus(`已将「${MIX_LAYER_META[mixStudio.activeLayer].label}」阴影同步至全 4 层`);
  };
  $("btn-mix-reset-layer").onclick = () => {
    const key = mixStudio.activeLayer;
    const fallback = getInheritedMixFieldValue(key, "visible") !== undefined
      ? Object.keys(mixStudio.defaultLayout?.layers?.[key] || {}).reduce((acc, k) => {
        acc[k] = getInheritedMixFieldValue(key, k);
        return acc;
      }, {})
      : mixStudio.defaultLayout?.layers?.[key];
    if (!fallback) return;
    pushMixHistory();
    const activeLayout = getActiveMixLayout({ forWrite: true });
    if (!activeLayout?.layers?.[key]) return;
    activeLayout.layers[key] = cloneJson(fallback);
    syncRectFromWorkingLayer(key);
    renderMixInspector();
    refreshMixStudioViews();
    setMixStatus(`已还原「${MIX_LAYER_META[key].label}」图层参数`);
  };
  $("mix-layer-upload").onchange = async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (!files.length) return;
    const key = mixStudio.activeLayer;
    const readAsDataUrl = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
    if (key === "support" && files.length > 1) {
      const urls = await Promise.all(files.slice(0, 8).map(readAsDataUrl));
      mixStudio.customImagesB64[key] = urls;
      mixStudio.images[key] = await Promise.all(urls.map((u) => loadImageFromUrl(u)));
      renderMixInspector();
      refreshMixStudioViews();
      setMixStatus(`已为载体/光盘图层加载 ${urls.length} 张多碟测试图`);
    } else {
      const f = files[0];
      const dataUrl = await readAsDataUrl(f);
      mixStudio.customImagesB64[key] = dataUrl;
      if (key === "screenshot") mixStudio.cropCache = { key: "", canvas: null, info: null };
      mixStudio.images[key] = await loadImageFromUrl(dataUrl);
      renderMixInspector();
      refreshMixStudioViews();
      setMixStatus(`已为图层 ${MIX_LAYER_META[key].label} 替换测试图：${f.name}`);
    }
    ev.target.value = "";
  };
  $("btn-mix-copy-json").onclick = () => {
    const activeLayout = getActiveMixLayout();
    if (!activeLayout) return;
    copyText(JSON.stringify(activeLayout, null, 2), $("btn-mix-copy-json"));
  };
  $("btn-mix-undo").onclick = undoMixEdit;
  $("btn-mix-redo").onclick = redoMixEdit;
  $("btn-mix-open-rules").onclick = openMixRulesModal;
  $("btn-close-mix-rules").onclick = closeMixRulesModal;
  $("mix-rules-modal-backdrop").onclick = closeMixRulesModal;
  $("btn-mix-rules-apply").onclick = applyMixRulesModal;
  $("btn-mix-rules-preview").onclick = previewMixRulesModal;
  $("btn-mix-rules-reset").onclick = resetMixRulesModal;
  window.addEventListener("keydown", (e) => {
    if ($("mix-studio-modal")?.classList.contains("hidden")) return;
    if ($("mix-rules-modal") && !$("mix-rules-modal").classList.contains("hidden")) return;
    const editable = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "");
    if (editable) return;
    if (e.key === "Escape") {
      const exitOv = $("mix-exit-overlay");
      if (exitOv && !exitOv.classList.contains("hidden")) {
        exitOv.classList.add("hidden");
        return;
      }
      const openPop = ["mix-load-popover", "mix-tools-popover", "mix-reset-popover", "mix-save-popover", "mix-regions-popover"]
        .find((id) => $(id) && !$(id).classList.contains("hidden"));
      if (openPop) {
        $(openPop).classList.add("hidden");
        return;
      }
      attemptCloseMixStudio("close");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redoMixEdit();
      else undoMixEdit();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redoMixEdit();
      return;
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const key = mixStudio.activeLayer;
      const cfg = getActiveMixLayout()?.layers?.[key];
      if (!cfg) return;
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -step : (e.key === "ArrowRight" ? step : 0);
      const dy = e.key === "ArrowUp" ? -step : (e.key === "ArrowDown" ? step : 0);
      pushMixHistory(450);
      const [vp, hp] = cfg.anchor === "center" ? ["middle", "center"] : cfg.anchor.split("-");
      cfg.x = Number(cfg.x || 0) + (hp === "right" ? -dx : dx);
      cfg.y = Number(cfg.y || 0) + (vp === "bottom" ? -dy : dy);
      syncRectFromWorkingLayer(key);
      syncInspectorInputValues();
      refreshMixStudioViews();
      setMixStatus(`微调「${MIX_LAYER_META[key]?.label || key}」位置 → X:${cfg.x}, Y:${cfg.y}`);
    }
  });
  initMixCanvasEvents();

  // 键盘浏览列表：上下逐项、左右跳分组，并自动滚动到可见区域
  window.addEventListener("keydown", (e) => {
    if (state.page !== "gamelist" || !state.works.length) return;
    if (document.activeElement && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    if (["fs-modal", "settings-modal", "prefs-modal", "lan-modal", "ss-config-modal", "raw-modal", "gf-modal", "scrape-work-modal", "platform-scrape-modal", "job-status-modal", "asset-upload-modal", "doc-upload-modal", "mix-studio-modal"].some((id) => !$(id)?.classList.contains("hidden"))) return;
    const idx = state.works.findIndex((w) => w.work_key === state.selectedWork?.work_key);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = state.works[Math.min(state.works.length - 1, idx + 1)];
      if (next) selectWork(next, true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = state.works[Math.max(0, idx - 1)];
      if (prev) selectWork(prev, true);
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const groups = collectWorkGroups();
      if (!groups.length) return;
      const currentKey = state.selectedWork ? workGroupInfo(state.selectedWork).key : groups[0].key;
      let gi = groups.findIndex((g) => g.key === currentKey);
      if (gi < 0) gi = 0;
      const target = groups[Math.max(0, Math.min(groups.length - 1, gi + (e.key === "ArrowRight" ? 1 : -1)))];
      if (target) jumpToGroup(target.key);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const target = e.key === "Home" ? state.works[0] : state.works[state.works.length - 1];
      if (target) selectWork(target, true);
    } else if (e.key === "Enter" && state.selectedWork) {
      openDetail(state.selectedWork.work_key);
    }
  });

  $("btn-job-stop")?.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    cancelActiveJob();
  });
  $("btn-job-stop-modal")?.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelActiveJob();
  });

  async function ensureAuthOrRedirect() {
    try {
      const res = await fetch("/api/v2/auth/status", { credentials: "same-origin" });
      if (!res.ok) return true;
      const st = await res.json();
      const next = encodeURIComponent(`${location.pathname || "/"}${location.search || ""}${location.hash || ""}`);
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
      await restoreFromHash();
    } catch (e) {
      showPage("systems");
    }
    resumeActiveJob();
  })();
})();
