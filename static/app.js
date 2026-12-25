/* ==========================================================================
   TubeSave — iOS Progressive Web App Client Logic
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    theme: "tubesave_theme",
    history: "tubesave_history",
    apiBase: "tubesave_api_base",
  };

  const state = {
    activeTab: "save",
    currentVideo: null,
    selectedFormat: "mp4",
    selectedQuality: "720",
    activeJobId: null,
    pollTimer: null,
    isFetchingInfo: false,
    isDownloading: false,
    history: [],
    serverInfo: null,
    toastTimer: null,
  };

  // DOM References
  const el = {
    statusChip: document.getElementById("statusChip"),
    statusText: document.getElementById("statusText"),
    themeToggle: document.getElementById("themeToggle"),
    themeIconSun: document.getElementById("themeIconSun"),
    themeIconMoon: document.getElementById("themeIconMoon"),

    urlInput: document.getElementById("urlInput"),
    clearUrlBtn: document.getElementById("clearUrlBtn"),
    pasteBtn: document.getElementById("pasteBtn"),
    fetchInfoBtn: document.getElementById("fetchInfoBtn"),

    alertBanner: document.getElementById("alertBanner"),
    alertTitle: document.getElementById("alertTitle"),
    alertMessage: document.getElementById("alertMessage"),

    loadingSkeleton: document.getElementById("loadingSkeleton"),
    previewCard: document.getElementById("previewCard"),
    previewThumb: document.getElementById("previewThumb"),
    previewDuration: document.getElementById("previewDuration"),
    previewTitle: document.getElementById("previewTitle"),
    previewChannel: document.getElementById("previewChannel"),
    previewViewsSep: document.getElementById("previewViewsSep"),
    previewViews: document.getElementById("previewViews"),
    previewDateSep: document.getElementById("previewDateSep"),
    previewDate: document.getElementById("previewDate"),

    formatSegment: document.getElementById("formatSegment"),
    segMp4: document.getElementById("segMp4"),
    segMp3: document.getElementById("segMp3"),
    qualityList: document.getElementById("qualityList"),

    downloadBtn: document.getElementById("downloadBtn"),
    downloadBtnLabel: document.getElementById("downloadBtnLabel"),

    progressPanel: document.getElementById("progressPanel"),
    progressStatus: document.getElementById("progressStatus"),
    progressPercent: document.getElementById("progressPercent"),
    progressFill: document.getElementById("progressFill"),
    progressSpeed: document.getElementById("progressSpeed"),
    progressEta: document.getElementById("progressEta"),

    saveFileLink: document.getElementById("saveFileLink"),
    saveFileLabel: document.getElementById("saveFileLabel"),

    historyList: document.getElementById("historyList"),
    historyEmpty: document.getElementById("historyEmpty"),
    historyBadge: document.getElementById("historyBadge"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn"),

    apiBaseInput: document.getElementById("apiBaseInput"),
    saveApiBtn: document.getElementById("saveApiBtn"),
    testApiBtn: document.getElementById("testApiBtn"),
    serverDetails: document.getElementById("serverDetails"),

    toast: document.getElementById("toast"),

    views: {
      save: document.getElementById("viewSave"),
      downloads: document.getElementById("viewDownloads"),
      install: document.getElementById("viewInstall"),
    },
    tabs: {
      save: document.getElementById("tabSave"),
      downloads: document.getElementById("tabDownloads"),
      install: document.getElementById("tabInstall"),
    },
  };

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  function getApiBase() {
    const saved = (localStorage.getItem(STORAGE_KEYS.apiBase) || "").trim().replace(/\/+$/, "");
    return saved || "";
  }

  function apiUrl(path) {
    return `${getApiBase()}${path}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatViews(count) {
    if (count === null || count === undefined || Number.isNaN(Number(count))) return "";
    const n = Number(count);
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B views`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M views`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K views`;
    return `${n.toLocaleString()} views`;
  }

  function formatEta(seconds) {
    if (seconds === null || seconds === undefined || seconds < 0) return "";
    const s = Math.round(seconds);
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `ETA ${m}:${String(rem).padStart(2, "0")}`;
  }

  function formatRelativeDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.classList.remove("show");
    }, 2400);
  }

  function showAlert(title, message, kind = "error") {
    el.alertBanner.className = `alert-banner ${kind}`;
    el.alertTitle.textContent = title;
    el.alertMessage.textContent = message;
    el.alertBanner.classList.remove("hidden");
  }

  function hideAlert() {
    el.alertBanner.classList.add("hidden");
  }

  function isLikelyYouTubeUrl(val) {
    const trimmed = (val || "").trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      const host = u.hostname.toLowerCase();
      return (
        host === "youtube.com" ||
        host === "www.youtube.com" ||
        host === "m.youtube.com" ||
        host === "music.youtube.com" ||
        host === "youtu.be" ||
        host === "www.youtu.be" ||
        host === "youtube-nocookie.com" ||
        host === "www.youtube-nocookie.com"
      );
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Theme Handling
  // -------------------------------------------------------------------------

  function applyTheme(theme) {
    if (theme === "dark" || theme === "light") {
      document.documentElement.setAttribute("data-theme", theme);
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const isDark =
      theme === "dark" ||
      (!theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
    el.themeIconSun.classList.toggle("hidden", isDark);
    el.themeIconMoon.classList.toggle("hidden", !isDark);
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    applyTheme(saved);
    el.themeToggle.addEventListener("click", () => {
      const currentlyDark =
        document.documentElement.getAttribute("data-theme") === "dark" ||
        (!document.documentElement.getAttribute("data-theme") &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      const next = currentlyDark ? "light" : "dark";
      localStorage.setItem(STORAGE_KEYS.theme, next);
      applyTheme(next);
    });
  }

  // -------------------------------------------------------------------------
  // Navigation Tabs
  // -------------------------------------------------------------------------

  function switchTab(tab) {
    if (!el.views[tab]) return;
    state.activeTab = tab;
    Object.keys(el.views).forEach((key) => {
      const active = key === tab;
      el.views[key].classList.toggle("active", active);
      el.tabs[key].classList.toggle("active", active);
      if (active) {
        el.tabs[key].setAttribute("aria-current", "page");
      } else {
        el.tabs[key].removeAttribute("aria-current");
      }
    });
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // -------------------------------------------------------------------------
  // Server Health Check
  // -------------------------------------------------------------------------

  async function checkServerHealth(verbose = false) {
    el.statusChip.className = "status-chip";
    el.statusText.textContent = "Checking...";
    try {
      const res = await fetch(apiUrl("/api/health"), { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.serverInfo = data;
      el.statusChip.className = "status-chip online";
      el.statusText.textContent = "Ready";
      renderServerDetails(data, null);
      if (verbose) showToast("Server connected");
    } catch (err) {
      state.serverInfo = null;
      el.statusChip.className = "status-chip offline";
      el.statusText.textContent = "Offline";
      renderServerDetails(null, err.message || "Could not reach backend server.");
      if (verbose) showToast("Server offline");
    }
  }

  function renderServerDetails(data, errorMsg) {
    el.serverDetails.replaceChildren();
    if (!data) {
      const line = document.createElement("span");
      line.textContent = `Status: Offline (${errorMsg || "Unreachable"})`;
      el.serverDetails.appendChild(line);
      return;
    }
    const runtimes = Array.isArray(data.js_runtimes) && data.js_runtimes.length
      ? data.js_runtimes.join(", ")
      : "None detected (install Node.js or Deno)";
    const lines = [
      `Status: Connected (${getApiBase() || window.location.origin})`,
      `yt-dlp: v${data.ytdlp_version || "unknown"}`,
      `ffmpeg: ${data.ffmpeg_available ? "Available (MP3 & HD MP4 ready)" : "Missing (MP3 & HD merge disabled)"}`,
      `JS runtime: ${runtimes}`,
    ];
    for (const text of lines) {
      const span = document.createElement("span");
      span.textContent = text;
      el.serverDetails.appendChild(span);
    }
  }

  // -------------------------------------------------------------------------
  // Fetch Video Info & Preview
  // -------------------------------------------------------------------------

  function updateClearBtn() {
    el.clearUrlBtn.classList.toggle("hidden", !el.urlInput.value.trim());
  }

  function resetDownloadUI() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    state.isDownloading = false;
    state.activeJobId = null;
    el.progressPanel.classList.add("hidden");
    el.progressPanel.classList.remove("done");
    el.progressFill.style.width = "0%";
    el.progressPercent.textContent = "0%";
    el.progressSpeed.textContent = "";
    el.progressEta.textContent = "";
    el.saveFileLink.classList.add("hidden");
    el.downloadBtn.classList.remove("hidden");
    el.downloadBtn.disabled = false;
    updateDownloadButtonLabel();
  }

  function setFetchingState(busy) {
    state.isFetchingInfo = busy;
    el.fetchInfoBtn.disabled = busy;
    el.loadingSkeleton.classList.toggle("hidden", !busy);
    if (busy) {
      el.previewCard.classList.add("hidden");
      hideAlert();
      el.fetchInfoBtn.replaceChildren();
      const spinner = document.createElement("span");
      spinner.className = "btn-spinner";
      const label = document.createElement("span");
      label.textContent = "Fetching Info...";
      el.fetchInfoBtn.append(spinner, label);
    } else {
      el.fetchInfoBtn.replaceChildren();
      el.fetchInfoBtn.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.3-4.3"></path></svg><span>Fetch Video Info</span>';
    }
  }

  async function fetchVideoInfo() {
    if (state.isFetchingInfo) return;
    const rawUrl = el.urlInput.value.trim();

    if (!rawUrl) {
      showAlert("Missing link", "Please paste a YouTube video link first.");
      el.urlInput.focus();
      return;
    }
    if (!isLikelyYouTubeUrl(rawUrl)) {
      showAlert(
        "Unsupported link",
        "Please enter a valid YouTube link (youtube.com, youtu.be, or music.youtube.com)."
      );
      return;
    }

    resetDownloadUI();
    setFetchingState(true);

    try {
      const res = await fetch(apiUrl("/api/info"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: rawUrl }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Server returned HTTP ${res.status}`);
      }

      state.currentVideo = data;
      // Pick sensible default quality for active format
      ensureValidSelectedQuality();
      renderPreviewCard(data);
      el.previewCard.classList.remove("hidden");
      el.previewCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showAlert(
        "Could not fetch video",
        err.message || "Check that the backend server is running and try again."
      );
    } finally {
      setFetchingState(false);
    }
  }

  function ensureValidSelectedQuality() {
    if (!state.currentVideo) return;
    const options = state.currentVideo.formats?.[state.selectedFormat] || [];
    const currentValid = options.some(
      (o) => o.quality === state.selectedQuality && o.available !== false
    );
    if (!currentValid) {
      if (state.selectedFormat === "mp4") {
        const preferred =
          options.find((o) => o.quality === "720" && o.available !== false) ||
          options.find((o) => o.available !== false) ||
          options[0];
        state.selectedQuality = preferred ? preferred.quality : "720";
      } else {
        const preferred =
          options.find((o) => o.quality === "192" && o.available !== false) ||
          options.find((o) => o.available !== false) ||
          options[0];
        state.selectedQuality = preferred ? preferred.quality : "192";
      }
    }
  }

  function resolveThumbUrl(thumbUrl) {
    if (!thumbUrl) return "";
    return thumbUrl.startsWith("/api/") ? apiUrl(thumbUrl) : thumbUrl;
  }

  function renderPreviewCard(video) {
    const primaryThumb = resolveThumbUrl(video.thumbnail);
    const fallbackThumb = resolveThumbUrl(video.thumbnail_fallback);
    el.previewThumb.onerror = null;
    if (fallbackThumb && fallbackThumb !== primaryThumb) {
      el.previewThumb.onerror = () => {
        el.previewThumb.onerror = null;
        el.previewThumb.src = fallbackThumb;
      };
    }
    el.previewThumb.src = primaryThumb || fallbackThumb || "/icons/icon-192.png";
    el.previewThumb.alt = video.title || "Video thumbnail";
    el.previewDuration.textContent = video.duration_string || "";
    el.previewDuration.classList.toggle("hidden", !video.duration_string);

    el.previewTitle.textContent = video.title || "Untitled Video";
    el.previewChannel.textContent = video.channel || "Unknown Channel";

    const viewsText = formatViews(video.view_count);
    el.previewViews.textContent = viewsText;
    el.previewViews.classList.toggle("hidden", !viewsText);
    el.previewViewsSep.classList.toggle("hidden", !viewsText);

    const dateText = video.upload_date || "";
    el.previewDate.textContent = dateText;
    el.previewDate.classList.toggle("hidden", !dateText);
    el.previewDateSep.classList.toggle("hidden", !dateText);

    renderFormatSegment();
    renderQualityList();
    updateDownloadButtonLabel();
  }

  function renderFormatSegment() {
    const isMp3 = state.selectedFormat === "mp3";
    el.formatSegment.setAttribute("data-active", state.selectedFormat);
    el.segMp4.classList.toggle("active", !isMp3);
    el.segMp3.classList.toggle("active", isMp3);
    el.segMp4.setAttribute("aria-selected", String(!isMp3));
    el.segMp3.setAttribute("aria-selected", String(isMp3));
  }

  function renderQualityList() {
    el.qualityList.replaceChildren();
    if (!state.currentVideo) return;
    const options = state.currentVideo.formats?.[state.selectedFormat] || [];

    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quality-row";
      btn.setAttribute("role", "radio");

      const isSelected = state.selectedQuality === opt.quality;
      btn.classList.toggle("selected", isSelected);
      btn.setAttribute("aria-checked", String(isSelected));
      if (opt.available === false) {
        btn.disabled = true;
      }

      const left = document.createElement("div");
      left.className = "quality-left";

      const title = document.createElement("span");
      title.className = "quality-title";
      title.textContent = opt.label;

      const detail = document.createElement("span");
      detail.className = "quality-detail";
      detail.textContent = opt.available === false ? "Unavailable" : opt.detail;

      left.append(title, detail);

      const right = document.createElement("div");
      right.className = "quality-right";

      const size = document.createElement("span");
      size.className = "quality-size";
      const sizeStr = formatBytes(opt.estimated_bytes);
      size.textContent = sizeStr ? `~${sizeStr}` : "";

      const check = document.createElement("span");
      check.className = "quality-check";
      if (isSelected) {
        check.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg>';
      }

      right.append(size, check);
      btn.append(left, right);

      btn.addEventListener("click", () => {
        if (state.isDownloading) return;
        state.selectedQuality = opt.quality;
        renderQualityList();
        updateDownloadButtonLabel();
      });

      el.qualityList.appendChild(btn);
    });
  }

  function updateDownloadButtonLabel() {
    if (state.selectedFormat === "mp3") {
      el.downloadBtnLabel.textContent = `Download MP3 (${state.selectedQuality} kbps)`;
    } else {
      el.downloadBtnLabel.textContent = `Download MP4 (${state.selectedQuality}p)`;
    }
  }

  // -------------------------------------------------------------------------
  // Download Flow & Progress Polling
  // -------------------------------------------------------------------------

  async function startDownload() {
    if (!state.currentVideo || state.isDownloading) return;
    hideAlert();
    resetDownloadUI();

    state.isDownloading = true;
    el.downloadBtn.disabled = true;
    el.progressPanel.classList.remove("hidden");
    el.progressStatus.textContent = "Starting download...";
    el.progressPercent.textContent = "0%";
    el.progressFill.style.width = "3%";

    try {
      const res = await fetch(apiUrl("/api/download"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: state.currentVideo.url,
          format: state.selectedFormat,
          quality: state.selectedQuality,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `HTTP ${res.status}`);
      }

      state.activeJobId = data.job_id;
      pollJobStatus(data.job_id);
    } catch (err) {
      resetDownloadUI();
      showAlert("Download failed", err.message || "Could not start download job.");
    }
  }

  function pollJobStatus(jobId) {
    const check = async () => {
      try {
        const res = await fetch(apiUrl(`/api/status/${jobId}`), { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.detail || "Lost track of download job.");
        }

        const pct = Math.max(0, Math.min(100, Number(data.percent || 0)));
        el.progressStatus.textContent = data.message || "Processing...";
        el.progressPercent.textContent = `${Math.round(pct)}%`;
        el.progressFill.style.width = `${Math.max(pct, 3)}%`;

        el.progressSpeed.textContent = data.speed ? `${formatBytes(data.speed)}/s` : "";
        el.progressEta.textContent = data.eta !== null && data.eta !== undefined ? formatEta(data.eta) : "";

        if (data.status === "ready") {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          state.isDownloading = false;

          el.progressPanel.classList.add("done");
          el.progressStatus.textContent = `Ready · ${formatBytes(data.filesize)}`;
          el.progressPercent.textContent = "100%";
          el.progressFill.style.width = "100%";
          el.progressSpeed.textContent = data.filename || "";
          el.progressEta.textContent = "";

          const fileUrl = apiUrl(data.download_url);
          el.saveFileLink.href = fileUrl;
          el.saveFileLink.setAttribute("download", data.filename || "download");
          el.saveFileLabel.textContent =
            data.format === "mp3" ? "Save MP3 to Files" : "Save MP4 to Files";
          el.downloadBtn.classList.add("hidden");
          el.saveFileLink.classList.remove("hidden");

          addHistoryItem({
            id: jobId,
            url: state.currentVideo.url,
            title: state.currentVideo.title,
            channel: state.currentVideo.channel,
            thumbnail: state.currentVideo.thumbnail,
            format: data.format,
            quality: data.quality,
            filesize: data.filesize,
            createdAt: new Date().toISOString(),
          });

          showToast("Ready! Tap Save to keep file");
          // Automatically trigger browser download
          const autoLink = document.createElement("a");
          autoLink.href = fileUrl;
          autoLink.download = data.filename || "download";
          document.body.appendChild(autoLink);
          autoLink.click();
          autoLink.remove();
        } else if (data.status === "error") {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          resetDownloadUI();
          showAlert("Download failed", data.error || "Something went wrong while processing.");
        }
      } catch (err) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        resetDownloadUI();
        showAlert("Connection lost", err.message || "Could not check download progress.");
      }
    };

    check();
    state.pollTimer = setInterval(check, 900);
  }

  // -------------------------------------------------------------------------
  // History Management (localStorage)
  // -------------------------------------------------------------------------

  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.history);
      const parsed = raw ? JSON.parse(raw) : [];
      state.history = Array.isArray(parsed) ? parsed : [];
    } catch {
      state.history = [];
    }
    renderHistory();
  }

  function persistHistory() {
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(state.history.slice(0, 50)));
  }

  function addHistoryItem(item) {
    state.history.unshift(item);
    persistHistory();
    renderHistory();
  }

  function renderHistory() {
    el.historyList.replaceChildren();
    const count = state.history.length;

    el.historyEmpty.classList.toggle("hidden", count > 0);
    el.clearHistoryBtn.classList.toggle("hidden", count === 0);
    el.historyBadge.classList.toggle("hidden", count === 0);
    el.historyBadge.textContent = count > 99 ? "99+" : String(count);

    state.history.forEach((item, index) => {
      const row = document.createElement("article");
      row.className = "history-item";

      const img = document.createElement("img");
      img.className = "history-thumb";
      img.src = resolveThumbUrl(item.thumbnail) || "/icons/icon-192.png";
      img.onerror = () => {
        img.onerror = null;
        img.src = "/icons/icon-192.png";
      };
      img.alt = item.title || "Saved video thumbnail";
      img.loading = "lazy";

      const info = document.createElement("div");
      info.className = "history-info";

      const title = document.createElement("h3");
      title.className = "history-title";
      title.textContent = item.title || "Untitled";

      const meta = document.createElement("div");
      meta.className = "history-meta";

      const badge = document.createElement("span");
      badge.className = `format-tag ${item.format === "mp3" ? "mp3" : ""}`;
      badge.textContent =
        item.format === "mp3" ? `MP3 ${item.quality}k` : `MP4 ${item.quality}p`;

      const size = document.createElement("span");
      size.textContent = formatBytes(item.filesize);

      const date = document.createElement("span");
      date.textContent = formatRelativeDate(item.createdAt);

      meta.append(badge);
      if (size.textContent) meta.append(size);
      if (date.textContent) meta.append(date);
      info.append(title, meta);

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const refetchBtn = document.createElement("button");
      refetchBtn.type = "button";
      refetchBtn.className = "mini-icon-btn";
      refetchBtn.title = "Load again";
      refetchBtn.setAttribute("aria-label", "Load link again");
      refetchBtn.innerHTML =
        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"></path><path d="M21 3v5h-5"></path></svg>';
      refetchBtn.addEventListener("click", () => {
        el.urlInput.value = item.url || "";
        updateClearBtn();
        state.selectedFormat = item.format || "mp4";
        state.selectedQuality = item.quality || "720";
        switchTab("save");
        fetchVideoInfo();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-icon-btn danger";
      delBtn.title = "Remove";
      delBtn.setAttribute("aria-label", "Remove item");
      delBtn.innerHTML =
        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"></path></svg>';
      delBtn.addEventListener("click", () => {
        state.history.splice(index, 1);
        persistHistory();
        renderHistory();
      });

      actions.append(refetchBtn, delBtn);
      row.append(img, info, actions);
      el.historyList.appendChild(row);
    });
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------

  function initEvents() {
    // Tabs
    Object.entries(el.tabs).forEach(([tab, btn]) => {
      btn.addEventListener("click", () => switchTab(tab));
    });

    // Status chip refreshes server health
    el.statusChip.addEventListener("click", () => checkServerHealth(true));

    // URL Input
    el.urlInput.addEventListener("input", () => {
      updateClearBtn();
      hideAlert();
    });
    el.urlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        fetchVideoInfo();
      }
    });

    el.clearUrlBtn.addEventListener("click", () => {
      el.urlInput.value = "";
      updateClearBtn();
      hideAlert();
      el.urlInput.focus();
    });

    el.pasteBtn.addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          el.urlInput.value = text.trim();
          updateClearBtn();
          hideAlert();
          showToast("Link pasted");
          if (isLikelyYouTubeUrl(text.trim())) {
            fetchVideoInfo();
          }
        } else {
          showToast("Clipboard is empty");
        }
      } catch {
        el.urlInput.focus();
        showToast("Tap input and paste");
      }
    });

    el.fetchInfoBtn.addEventListener("click", fetchVideoInfo);

    // Segmented control
    [el.segMp4, el.segMp3].forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.isDownloading) return;
        const fmt = btn.dataset.format;
        if (fmt === state.selectedFormat) return;
        state.selectedFormat = fmt;
        resetDownloadUI();
        ensureValidSelectedQuality();
        renderFormatSegment();
        renderQualityList();
        updateDownloadButtonLabel();
      });
    });

    el.downloadBtn.addEventListener("click", startDownload);

    // History clear
    el.clearHistoryBtn.addEventListener("click", () => {
      state.history = [];
      persistHistory();
      renderHistory();
      showToast("History cleared");
    });

    // Server settings
    el.apiBaseInput.value = getApiBase();
    el.saveApiBtn.addEventListener("click", () => {
      const val = el.apiBaseInput.value.trim().replace(/\/+$/, "");
      if (val && !/^https?:\/\//i.test(val)) {
        showToast("URL must start with http:// or https://");
        return;
      }
      if (val) {
        localStorage.setItem(STORAGE_KEYS.apiBase, val);
      } else {
        localStorage.removeItem(STORAGE_KEYS.apiBase);
      }
      showToast(val ? "Server URL saved" : "Reset to default server");
      checkServerHealth(true);
    });
    el.testApiBtn.addEventListener("click", () => checkServerHealth(true));
  }

  // Register Service Worker
  function registerSW() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Ignore SW errors in restricted preview frames
      });
    }
  }

  // Boot
  initTheme();
  initEvents();
  loadHistory();
  checkServerHealth(false);
  registerSW();
})();
