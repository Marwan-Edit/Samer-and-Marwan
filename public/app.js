/* سامر ومروان (Samer and Marwan) — S 1.5.0 Frontend App */
(() => {
  'use strict';

  const CLIENT_VERSION = 'S 1.5.0';
  const HISTORY_STORAGE_KEY = 'samer_marwan_history_v1';
  const ACTIVE_VERSION_KEY = 'samer_marwan_active_version';
  const ALLOWED_EXTENSIONS = new Set([
    '.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.flv', '.wmv', '.ts', '.mts', '.3gp',
  ]);

  const MODE_DEFAULTS = {
    mode60: { tmix: '0', unsharp: 0.4, bitrate: 10, crf: 22, label: '60 FPS • H.265' },
    mode120: { tmix: '0', unsharp: 0.3, bitrate: 10, crf: 22, label: '120 FPS • H.264' },
    mode120_blend: { tmix: '3', unsharp: 0.35, bitrate: 10, crf: 22, label: '120 FPS • tmix' },
  };

  const state = {
    selectedFile: null,
    localObjectUrl: null,
    localMetadata: { duration: 0, width: 0, height: 0, sizeBytes: 0, fps: 30, hasAudio: true },
    maxFileSizeMb: 500,
    mode: 'mode60',
    audioMode: 'keep',
    audioOffset: 0,
    trimStart: 0,
    trimDuration: 0,
    crf: 22,
    videoBitrateMbps: 10,
    tmixLevel: '0',
    unsharpAmount: 0.4,
    faststart: true,
    itsscale: true,
    hwAccel: true,
    pendingAutoStartAfterPick: false,
    activeXhr: null,
    activeEventSource: null,
    activeJobId: null,
    currentResultJob: null,
    updateAutoTimer: null,
    latestServerManifest: null,
  };

  const $ = (id) => document.getElementById(id);

  // ---------------- Utilities ----------------
  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(num) / Math.log(1024)));
    return `${(num / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = Math.floor(s % 60);
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function formatEta(sec) {
    if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
    if (sec <= 1) return 'ثوانٍ معدودة';
    if (sec < 60) return `${Math.round(sec)} ثانية`;
    const m = Math.floor(sec / 60);
    const r = Math.round(sec % 60);
    return `${m} د ${r} ث`;
  }

  function parseVersionParts(ver) {
    const cleaned = String(ver || '').replace(/[^0-9.]/g, '');
    if (!cleaned) return [0, 0, 0];
    return cleaned.split('.').map((n) => parseInt(n, 10) || 0);
  }

  function compareVersions(a, b) {
    const pa = parseVersionParts(a);
    const pb = parseVersionParts(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  let toastTimer = null;
  function showToast(msg, duration = 3000) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), duration);
  }

  function showClientError(msg) {
    const box = $('clientErrorAlert');
    const txt = $('clientErrorText');
    if (!msg) {
      box.classList.remove('is-visible');
      txt.textContent = '';
      return;
    }
    txt.textContent = msg;
    box.classList.add('is-visible');
  }

  function copyText(text, successMsg = 'تم النسخ بنجاح') {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(successMsg))
        .catch(() => fallbackCopy(text, successMsg));
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch {
      showToast('تعذر النسخ التلقائي');
    }
    document.body.removeChild(ta);
  }

  // ---------------- Modals & Dropdowns ----------------
  function openModal(id) {
    const el = $(id);
    if (el) el.classList.add('is-open');
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.remove('is-open');
    if (id === 'updateModal' && state.updateAutoTimer) {
      clearInterval(state.updateAutoTimer);
      state.updateAutoTimer = null;
    }
  }

  // ---------------- Service Worker Registration ----------------
  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(CLIENT_VERSION)}`, {
        updateViaCache: 'none',
      });
      reg.update().catch(() => undefined);
    } catch {
      // SW optional on non-HTTPS origins
    }
  }

  async function purgeCachesAndReload(manifest) {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          regs.map(async (reg) => {
            if (reg.active) {
              reg.active.postMessage({ type: 'PURGE_ALL_CACHES' });
            }
            await reg.update().catch(() => undefined);
            await reg.unregister().catch(() => undefined);
          })
        );
      }
    } catch {
      // proceed with reload anyway
    }
    if (manifest?.latestVersion) {
      localStorage.setItem(ACTIVE_VERSION_KEY, manifest.latestVersion);
    }
    const url = new URL(window.location.href);
    url.searchParams.set('v', (manifest?.latestVersion || CLIENT_VERSION).replace(/\s+/g, ''));
    url.searchParams.set('h', manifest?.buildHash || String(Date.now()));
    window.location.replace(url.toString());
  }

  // ---------------- Live Version Checking ----------------
  function getEffectiveClientVersion() {
    return CLIENT_VERSION;
  }

  async function fetchServerVersion() {
    const res = await fetch(`/api/version?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) throw new Error('تعذر الاتصال بنقطة التحقق من التحديثات');
    return res.json();
  }

  async function checkForUpdates({ silent = false } = {}) {
    const btn = $('checkUpdateBtn');
    const lbl = $('checkUpdateLabel');
    const statusBox = $('updateStatusBox');
    const availActions = $('updateAvailableActions');
    const noUpdateBox = $('noUpdateContactBox');
    const releaseBtn = $('releaseUrlBtn');

    if (state.updateAutoTimer) {
      clearInterval(state.updateAutoTimer);
      state.updateAutoTimer = null;
    }

    if (!silent) {
      $('updateCheckView').style.display = 'block';
      $('adminReleasePanel').style.display = 'none';
      availActions.style.display = 'none';
      noUpdateBox.style.display = 'none';
      statusBox.innerHTML = 'جاري فحص أحدث إصدار من السيرفر... (<span class="ltr-mono">Checking...</span>)';
      openModal('updateModal');
    }

    btn.classList.add('is-checking');
    lbl.textContent = 'جاري الفحص...';

    try {
      const manifest = await fetchServerVersion();
      state.latestServerManifest = manifest;

      const effectiveCurrent = getEffectiveClientVersion();
      const cmp = compareVersions(manifest.latestVersion, effectiveCurrent);
      const hasNewVersion = cmp > 0;

      if (hasNewVersion) {
        btn.classList.add('has-update');
        if (silent) {
          showToast(`يتوفر تحديث جديد: ${manifest.latestVersion}`, 5000);
          return;
        }

        const listHtml = (manifest.changelog || [])
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join('');

        let countdown = manifest.forceReload ? 4 : 6;
        statusBox.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <strong style="color:var(--emerald);font-size:1rem;">يتوفر تحديث جديد جاهز للتطبيق!</strong>
            <span class="version-chip ltr-mono">${escapeHtml(manifest.latestVersion)}</span>
          </div>
          <div class="control-hint ltr-mono" style="margin-bottom:6px;">
            ${escapeHtml(effectiveCurrent)} → ${escapeHtml(manifest.latestVersion)} • #${escapeHtml(manifest.buildHash)}
          </div>
          ${listHtml ? `<ul class="update-changelog">${listHtml}</ul>` : ''}
          <p id="autoReloadCountdown" style="margin:12px 0 0;font-size:0.84rem;color:var(--cyan);">
            سيتم مسح الكاش القديم وتطبيق التحديث تلقائياً خلال ${countdown} ثوانٍ...
          </p>
        `;
        availActions.style.display = 'block';
        if (manifest.releaseUrl) {
          releaseBtn.href = manifest.releaseUrl;
          releaseBtn.style.display = 'inline-flex';
        } else {
          releaseBtn.style.display = 'none';
        }

        state.updateAutoTimer = setInterval(() => {
          countdown -= 1;
          const cdEl = $('autoReloadCountdown');
          if (countdown <= 0) {
            clearInterval(state.updateAutoTimer);
            state.updateAutoTimer = null;
            purgeCachesAndReload(manifest);
          } else if (cdEl) {
            cdEl.textContent = `سيتم مسح الكاش القديم وتطبيق التحديث تلقائياً خلال ${countdown} ثوانٍ...`;
          }
        }, 1000);
      } else {
        btn.classList.remove('has-update');
        if (silent) return;
        statusBox.innerHTML = `
          <div style="text-align:center;">
            <div style="font-size:1.08rem;font-weight:800;margin-bottom:6px;color:var(--text-primary);">
              لا يوجد تحديث حالياً، تواصل معنا
            </div>
            <div class="control-hint">
              أنت تستخدم أحدث إصدار متاح (<span class="ltr-mono" style="color:var(--cyan);">${escapeHtml(effectiveCurrent)}</span>)
            </div>
          </div>
        `;
        noUpdateBox.style.display = 'block';
      }
    } catch (err) {
      if (!silent) {
        statusBox.innerHTML = `
          <div style="color:#ff9eb0;text-align:center;">
            تعذر فحص التحديثات حالياً: ${escapeHtml(err.message)}
          </div>
        `;
        noUpdateBox.style.display = 'block';
      }
    } finally {
      btn.classList.remove('is-checking');
      lbl.textContent = 'تحديث';
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // ---------------- Health & Capabilities ----------------
  async function loadServerHealth() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const caps = data.capabilities || {};
      const limits = data.limits || {};
      if (limits.maxFileSizeMb) state.maxFileSizeMb = limits.maxFileSizeMb;

      $('serverStatusText').textContent = caps.ffmpegAvailable
        ? `السيرفر متصل • ${caps.cpuCount} أنوية`
        : 'FFmpeg غير متوفر';

      const hwLabel = caps.hwAccel?.h264 || caps.hwAccel?.hevc ? 'HW+CPU' : 'CPU Safe';
      $('engineInfoText').textContent = `FFmpeg ${caps.ffmpegVersion || ''} • ${hwLabel}`.trim();
      $('limitInfoText').textContent = `الحد الأقصى: ${state.maxFileSizeMb} MB`;
    } catch {
      $('serverStatusText').textContent = 'تعذر الاتصال بالسيرفر';
    }
  }

  // ---------------- Command Preview ----------------
  let cmdDebounce = null;
  function updateCommandPreview() {
    clearTimeout(cmdDebounce);
    cmdDebounce = setTimeout(async () => {
      try {
        const res = await fetch('/api/preview-command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: state.mode,
            audioMode: state.audioMode,
            audioOffset: state.audioOffset,
            trimStart: state.trimStart,
            trimDuration: state.trimDuration,
            crf: state.crf,
            videoBitrateMbps: state.videoBitrateMbps,
            tmixLevel: state.tmixLevel,
            unsharpAmount: state.unsharpAmount,
            faststart: state.faststart,
            itsscale: state.itsscale,
            hwAccel: state.hwAccel ? 'auto' : 'cpu',
            hasAudio: state.localMetadata.hasAudio !== false,
            duration: state.localMetadata.duration || 0,
          }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.command) {
          $('commandPreviewText').textContent = data.command;
        }
      } catch {
        // silent preview failure
      }
    }, 120);
  }

  // ---------------- File Selection & Metadata ----------------
  function getFileExtension(name) {
    const idx = String(name || '').lastIndexOf('.');
    return idx >= 0 ? name.slice(idx).toLowerCase() : '';
  }

  function handleSelectedFile(file) {
    showClientError('');
    if (!file) return;

    const ext = getFileExtension(file.name);
    const isVideoMime = (file.type || '').startsWith('video/');
    if (!ALLOWED_EXTENSIONS.has(ext) && !isVideoMime) {
      showClientError('صيغة الملف غير مدعومة. يرجى اختيار فيديو بصيغة MP4 أو MOV أو MKV أو WEBM.');
      return;
    }

    const maxBytes = state.maxFileSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      showClientError(`حجم الفيديو (${formatBytes(file.size)}) يتجاوز الحد المسموح (${state.maxFileSizeMb} MB).`);
      return;
    }

    if (file.size === 0) {
      showClientError('الملف المختار فارغ.');
      return;
    }

    if (state.localObjectUrl) {
      URL.revokeObjectURL(state.localObjectUrl);
    }

    state.selectedFile = file;
    state.localObjectUrl = URL.createObjectURL(file);
    state.localMetadata = {
      duration: 0,
      width: 0,
      height: 0,
      sizeBytes: file.size,
      fps: 0,
      hasAudio: true,
    };

    const videoEl = $('localVideoPlayer');
    videoEl.src = state.localObjectUrl;

    $('dropzone').style.display = 'none';
    $('filePreviewBox').classList.add('is-visible');
    $('changeFileBtn').style.display = 'inline-flex';
    $('metaFilename').textContent = file.name;
    $('metaSize').textContent = formatBytes(file.size);
    $('metaResolution').textContent = 'جاري الفحص...';
    $('metaDuration').textContent = '—';
    $('metaFps').textContent = 'سيُقرأ عبر FFprobe';
    $('startBtnLabel').textContent = 'ابدأ المعالجة الآن';

    videoEl.onloadedmetadata = () => {
      state.localMetadata.width = videoEl.videoWidth || 0;
      state.localMetadata.height = videoEl.videoHeight || 0;
      state.localMetadata.duration = videoEl.duration || 0;
      $('metaResolution').textContent =
        videoEl.videoWidth && videoEl.videoHeight
          ? `${videoEl.videoWidth}×${videoEl.videoHeight}`
          : '—';
      $('metaDuration').textContent = formatDuration(videoEl.duration || 0);
      updateCommandPreview();
    };

    videoEl.onerror = () => {
      $('metaResolution').textContent = 'جاهز للرفع';
      $('metaDuration').textContent = 'سيُفحص بالسيرفر';
    };

    updateCommandPreview();

    if (state.pendingAutoStartAfterPick) {
      state.pendingAutoStartAfterPick = false;
      setTimeout(() => startProcessingJob(), 250);
    }
  }

  function clearSelectedFile() {
    if (state.localObjectUrl) {
      URL.revokeObjectURL(state.localObjectUrl);
      state.localObjectUrl = null;
    }
    state.selectedFile = null;
    $('videoFileInput').value = '';
    $('localVideoPlayer').removeAttribute('src');
    $('localVideoPlayer').load();
    $('filePreviewBox').classList.remove('is-visible');
    $('dropzone').style.display = 'flex';
    $('changeFileBtn').style.display = 'none';
    $('startBtnLabel').textContent = 'اختر فيديو وابدأ المعالجة الآن';
    showClientError('');
  }

  // ---------------- Mode & Control Binding ----------------
  function applyModeDefaults(modeId) {
    state.mode = modeId;
    const def = MODE_DEFAULTS[modeId] || MODE_DEFAULTS.mode60;

    document.querySelectorAll('.mode-card').forEach((card) => {
      const selected = card.dataset.mode === modeId;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-checked', String(selected));
    });

    state.tmixLevel = def.tmix;
    state.unsharpAmount = def.unsharp;
    state.videoBitrateMbps = def.bitrate;
    state.crf = def.crf;

    $('tmixSelect').value = def.tmix;
    $('unsharpRange').value = String(def.unsharp);
    $('unsharpValue').textContent = def.unsharp.toFixed(2);
    $('crfRange').value = String(def.crf);
    $('crfValue').textContent = String(def.crf);
    $('bitrateRange').value = String(def.bitrate);
    $('bitrateValue').textContent = `${def.bitrate}M`;

    $('bitrateControlGroup').style.display = modeId === 'mode60' ? 'flex' : 'none';
    $('crfControlGroup').style.display = modeId === 'mode60' ? 'none' : 'flex';

    updateCommandPreview();
  }

  // ---------------- Processing & Live SSE Progress ----------------
  function setStageState(activeIndex) {
    const stages = ['stageUpload', 'stageProbe', 'stageProcess', 'stageReady'];
    stages.forEach((id, i) => {
      const el = $(id);
      el.classList.remove('is-active', 'is-done');
      if (i < activeIndex) el.classList.add('is-done');
      else if (i === activeIndex) el.classList.add('is-active');
    });
  }

  function resetProgressUI() {
    $('progressCard').classList.add('is-visible');
    $('resultCard').classList.remove('is-visible');
    $('progressBarFill').style.width = '0%';
    $('progressPercent').textContent = '0%';
    $('progressEta').textContent = '—';
    $('progressSpeed').textContent = '—';
    $('progressEncoder').textContent = 'Auto';
    $('progressStageText').textContent = 'جاري رفع الفيديو إلى السيرفر...';
    setStageState(0);
    $('progressCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function updateJobUI(job) {
    if (!job) return;

    if (job.metadata) {
      $('metaResolution').textContent = job.metadata.resolution || $('metaResolution').textContent;
      $('metaDuration').textContent = formatDuration(job.metadata.duration || 0);
      $('metaSize').textContent = formatBytes(job.metadata.sizeBytes || state.selectedFile?.size || 0);
      $('metaFps').textContent = job.metadata.fps ? `${job.metadata.fps} fps` : '—';
    }

    if (job.status === 'queued') {
      setStageState(1);
      $('progressStageText').textContent = `في طابور المعالجة (الترتيب #${job.queuePosition || 1})...`;
      $('progressBarFill').style.width = '4%';
      $('progressPercent').textContent = '4%';
    } else if (job.status === 'processing') {
      setStageState(2);
      const pct = Math.max(5, Math.min(99, job.progress || 5));
      $('progressStageText').textContent = job.stage || 'جاري المعالجة عبر FFmpeg...';
      $('progressBarFill').style.width = `${pct}%`;
      $('progressPercent').textContent = `${pct}%`;
      $('progressEta').textContent = formatEta(job.etaSeconds);
      $('progressSpeed').textContent = job.speed ? `${job.speed}${job.currentFps ? ` • ${job.currentFps}fps` : ''}` : '—';
      $('progressEncoder').textContent = job.encoderUsed
        ? `${job.encoderUsed}${job.usedFallback ? ' (Fallback)' : ''}`
        : 'Auto';
    } else if (job.status === 'completed') {
      setStageState(4);
      $('progressStageText').textContent = 'اكتملت المعالجة بنجاح!';
      $('progressBarFill').style.width = '100%';
      $('progressPercent').textContent = '100%';
      $('progressEta').textContent = 'جاهز';
      finishJobSuccess(job);
    } else if (job.status === 'canceled') {
      $('progressCard').classList.remove('is-visible');
      setBusy(false);
      showToast('تم إلغاء المهمة وتنظيف الملفات المؤقتة');
    } else if (job.status === 'failed') {
      $('progressCard').classList.remove('is-visible');
      setBusy(false);
      showClientError(job.error || 'فشلت عملية المعالجة.');
      showToast('فشلت المعالجة — راجع الرسالة الموضحة', 4500);
    }
  }

  function setBusy(busy) {
    $('startProcessBtn').disabled = busy;
    $('cancelJobBtn').disabled = !busy;
    if (!busy) {
      $('startBtnLabel').textContent = state.selectedFile
        ? 'ابدأ المعالجة الآن'
        : 'اختر فيديو وابدأ المعالجة الآن';
    } else {
      $('startBtnLabel').textContent = 'جاري المعالجة...';
    }
  }

  function startProcessingJob() {
    showClientError('');
    if (!state.selectedFile) {
      state.pendingAutoStartAfterPick = true;
      $('videoFileInput').click();
      return;
    }

    if (state.activeXhr || state.activeEventSource) {
      return;
    }

    setBusy(true);
    resetProgressUI();

    const fd = new FormData();
    fd.append('video', state.selectedFile);
    fd.append('mode', state.mode);
    fd.append('audioMode', state.audioMode);
    fd.append('audioOffset', String(state.audioOffset));
    fd.append('trimStart', String(state.trimStart || 0));
    if (state.trimDuration > 0) fd.append('trimDuration', String(state.trimDuration));
    fd.append('crf', String(state.crf));
    fd.append('videoBitrateMbps', String(state.videoBitrateMbps));
    fd.append('tmixLevel', String(state.tmixLevel));
    fd.append('unsharpAmount', String(state.unsharpAmount));
    fd.append('faststart', String(state.faststart));
    fd.append('itsscale', String(state.itsscale));
    fd.append('hwAccel', state.hwAccel ? 'auto' : 'cpu');

    const xhr = new XMLHttpRequest();
    state.activeXhr = xhr;
    xhr.open('POST', '/api/jobs', true);

    const uploadStart = Date.now();
    xhr.upload.onprogress = (evt) => {
      if (!evt.lengthComputable) return;
      const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
      $('progressBarFill').style.width = `${Math.round(pct * 0.95)}%`;
      $('progressPercent').textContent = `${pct}%`;
      $('progressStageText').textContent =
        pct < 100
          ? `جاري رفع الفيديو إلى السيرفر (${pct}%)...`
          : 'جاري فحص الفيديو عبر FFprobe...';
      if (pct >= 100) setStageState(1);

      const elapsed = (Date.now() - uploadStart) / 1000;
      if (elapsed > 0.5 && evt.loaded > 0 && pct < 100) {
        const bps = evt.loaded / elapsed;
        const remain = (evt.total - evt.loaded) / bps;
        $('progressEta').textContent = formatEta(remain);
        $('progressSpeed').textContent = `${formatBytes(bps)}/s`;
      }
    };

    xhr.onload = () => {
      state.activeXhr = null;
      let resp;
      try {
        resp = JSON.parse(xhr.responseText);
      } catch {
        setBusy(false);
        $('progressCard').classList.remove('is-visible');
        showClientError('استجابة غير متوقعة من السيرفر.');
        return;
      }

      if (xhr.status >= 400 || !resp.ok || !resp.job) {
        setBusy(false);
        $('progressCard').classList.remove('is-visible');
        showClientError(resp.error || 'تعذر بدء مهمة المعالجة.');
        return;
      }

      state.activeJobId = resp.job.id;
      updateJobUI(resp.job);
      subscribeJobEvents(resp.job.id);
    };

    xhr.onerror = () => {
      state.activeXhr = null;
      setBusy(false);
      $('progressCard').classList.remove('is-visible');
      showClientError('انقطع الاتصال بالسيرفر أثناء رفع الفيديو.');
    };

    xhr.onabort = () => {
      state.activeXhr = null;
      setBusy(false);
      $('progressCard').classList.remove('is-visible');
      showToast('تم إلغاء رفع الفيديو');
    };

    xhr.send(fd);
  }

  function subscribeJobEvents(jobId) {
    if (state.activeEventSource) {
      state.activeEventSource.close();
      state.activeEventSource = null;
    }

    const es = new EventSource(`/api/jobs/${jobId}/events`);
    state.activeEventSource = es;

    es.onmessage = (event) => {
      try {
        const job = JSON.parse(event.data);
        updateJobUI(job);
        if (['completed', 'failed', 'canceled'].includes(job.status)) {
          es.close();
          state.activeEventSource = null;
          state.activeJobId = null;
        }
      } catch {
        // ignore parse errors
      }
    };

    es.onerror = () => {
      // fallback single poll if SSE drops temporarily
      if (state.activeJobId) {
        fetch(`/api/jobs/${state.activeJobId}`)
          .then((r) => r.json())
          .then((d) => {
            if (d?.job) {
              updateJobUI(d.job);
              if (['completed', 'failed', 'canceled'].includes(d.job.status)) {
                es.close();
                state.activeEventSource = null;
                state.activeJobId = null;
              }
            }
          })
          .catch(() => undefined);
      }
    };
  }

  async function cancelActiveTask() {
    if (state.activeXhr) {
      state.activeXhr.abort();
      state.activeXhr = null;
      return;
    }
    const id = state.activeJobId;
    if (state.activeEventSource) {
      state.activeEventSource.close();
      state.activeEventSource = null;
    }
    if (id) {
      try {
        await fetch(`/api/jobs/${id}/cancel`, { method: 'POST' });
      } catch {
        // ignore
      }
      state.activeJobId = null;
    }
    setBusy(false);
    $('progressCard').classList.remove('is-visible');
    showToast('تم إلغاء المهمة');
  }

  // ---------------- Result & Before/After Preview ----------------
  function finishJobSuccess(job) {
    setBusy(false);
    state.currentResultJob = job;

    $('resultCard').classList.add('is-visible');
    $('resultModeBadge').textContent = (MODE_DEFAULTS[job.mode] || MODE_DEFAULTS.mode60).label;

    const beforeBytes = job.metadata?.sizeBytes || state.selectedFile?.size || 0;
    const afterBytes = job.outputSizeBytes || 0;
    $('resBeforeSize').textContent = formatBytes(beforeBytes);
    $('resAfterSize').textContent = formatBytes(afterBytes);
    $('resElapsed').textContent = `${job.elapsedSec || 0}s`;
    $('resEncoder').textContent = job.encoderUsed || 'libx264';

    if (beforeBytes > 0 && afterBytes > 0) {
      const diffPct = Math.round(((afterBytes - beforeBytes) / beforeBytes) * 100);
      $('resSizeDelta').textContent =
        diffPct <= 0
          ? `انخفض الحجم بنسبة ${Math.abs(diffPct)}% مقارنة بالأصلي`
          : `ارتفع الحجم بنسبة ${diffPct}% لرفع الجودة وعدد الفريمات`;
    } else {
      $('resSizeDelta').textContent = '';
    }

    const downloadHref = job.downloadUrl;
    const previewHref = job.previewUrl;
    const dlBtn = $('downloadOutputBtn');
    dlBtn.href = downloadHref;
    dlBtn.setAttribute('download', job.outputFileName || 'samer_marwan.mp4');

    // Configure Before / After videos
    const beforeSrc = state.localObjectUrl || job.inputPreviewUrl || '';
    const hevcNotice = $('hevcNotice');
    hevcNotice.classList.remove('is-visible');

    const bSplit = $('beforeVideoSplit');
    const aSplit = $('afterVideoSplit');
    const bSide = $('beforeVideoSide');
    const aSide = $('afterVideoSide');

    [bSplit, bSide].forEach((v) => {
      if (beforeSrc) v.src = beforeSrc;
    });
    [aSplit, aSide].forEach((v) => {
      v.src = previewHref;
      v.onerror = () => {
        if (job.mode === 'mode60') {
          hevcNotice.classList.add('is-visible');
        }
      };
    });

    // Save to session history
    saveHistoryItem({
      id: job.id,
      name: job.originalName,
      outputFileName: job.outputFileName,
      mode: job.mode,
      modeLabel: (MODE_DEFAULTS[job.mode] || MODE_DEFAULTS.mode60).label,
      sizeBytes: afterBytes,
      downloadUrl: downloadHref,
      createdAt: job.completedAt || new Date().toISOString(),
    });

    setTimeout(() => {
      $('progressCard').classList.remove('is-visible');
      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 550);
  }

  function updateSplitPosition(pct) {
    const val = Math.max(0, Math.min(100, Number(pct)));
    $('afterClipWrap').style.clipPath = `inset(0 0 0 ${val}%)`;
    $('compareDivider').style.left = `${val}%`;
    $('compareHandle').style.left = `${val}%`;
  }

  // ---------------- Session History ----------------
  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveHistoryItem(item) {
    const list = loadHistory().filter((x) => x.id !== item.id);
    list.unshift(item);
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, 12)));
    } catch {
      // ignore quota issues
    }
    renderHistory();
  }

  function renderHistory() {
    const container = $('historyList');
    const items = loadHistory();
    if (!items.length) {
      container.innerHTML = '<div class="history-empty">لا توجد تحويلات في هذه الجلسة بعد.</div>';
      return;
    }

    container.innerHTML = items
      .map((item) => {
        const fullUrl = new URL(item.downloadUrl, window.location.origin).toString();
        const dt = new Date(item.createdAt);
        const timeStr = Number.isNaN(dt.getTime())
          ? ''
          : dt.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
        return `
          <div class="history-item">
            <div class="history-item__info">
              <div class="history-item__name">${escapeHtml(item.name)}</div>
              <div class="history-item__meta">
                <span class="ltr-mono" style="color:var(--cyan);">${escapeHtml(item.modeLabel)}</span>
                <span class="ltr-mono">${formatBytes(item.sizeBytes)}</span>
                <span>${escapeHtml(timeStr)}</span>
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <a class="btn btn--secondary btn--sm" href="${escapeHtml(item.downloadUrl)}" download="${escapeHtml(item.outputFileName || 'video.mp4')}">تحميل</a>
              <button class="btn btn--secondary btn--sm" type="button" data-copy-url="${escapeHtml(fullUrl)}">نسخ الرابط</button>
            </div>
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copyUrl, 'تم نسخ رابط التحميل المباشر'));
    });
  }

  // ---------------- Admin Release Form ----------------
  async function handleAdminReleaseSubmit(event) {
    event.preventDefault();
    const token = $('adminTokenInput').value.trim();
    const latestVersion = $('newVersionInput').value.trim();
    const releaseUrl = $('newReleaseUrlInput').value.trim();
    const changelog = $('newChangelogInput').value.trim();
    const forceReload = $('forceReloadInput').checked;
    const feedback = $('adminFeedback');

    feedback.style.color = 'var(--text-secondary)';
    feedback.textContent = 'جاري إرسال التحديث إلى السيرفر...';

    try {
      const res = await fetch('/api/admin/release', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-token': token,
        },
        body: JSON.stringify({
          latestVersion,
          releaseUrl,
          changelog,
          forceReload,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        feedback.style.color = 'var(--danger)';
        feedback.textContent = data.error || 'فشل نشر التحديث.';
        return;
      }
      feedback.style.color = 'var(--emerald)';
      feedback.textContent = `${data.message} — يمكنك الآن تجربة زر "تحديث" في الأعلى.`;
      showToast(`تم نشر ${data.version.latestVersion} على السيرفر!`);
    } catch (err) {
      feedback.style.color = 'var(--danger)';
      feedback.textContent = err.message || 'تعذر الاتصال بالسيرفر.';
    }
  }

  // ---------------- Event Wiring ----------------
  function initEvents() {
    // Dropzone & File picker
    const dropzone = $('dropzone');
    const fileInput = $('videoFileInput');

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleSelectedFile(file);
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) handleSelectedFile(file);
    });
    $('changeFileBtn').addEventListener('click', () => fileInput.click());
    $('removeFileBtn').addEventListener('click', clearSelectedFile);

    // Modes
    document.querySelectorAll('.mode-card').forEach((card) => {
      card.addEventListener('click', () => applyModeDefaults(card.dataset.mode));
    });

    // Audio Controls
    document.querySelectorAll('[data-audio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.audioMode = btn.dataset.audio;
        document.querySelectorAll('[data-audio]').forEach((b) =>
          b.classList.toggle('is-active', b === btn)
        );
        $('audioOffsetPanel').classList.toggle('is-visible', state.audioMode === 'offset');
        updateCommandPreview();
      });
    });

    const syncOffsetVal = (val) => {
      const num = Math.max(-10, Math.min(10, parseFloat(val) || 0));
      state.audioOffset = Math.round(num * 100) / 100;
      $('audioOffsetRange').value = String(Math.max(-5, Math.min(5, state.audioOffset)));
      $('audioOffsetInput').value = String(state.audioOffset);
      $('audioOffsetDisplay').textContent = `${state.audioOffset > 0 ? '+' : ''}${state.audioOffset.toFixed(1)}s`;
      updateCommandPreview();
    };
    $('audioOffsetRange').addEventListener('input', (e) => syncOffsetVal(e.target.value));
    $('audioOffsetInput').addEventListener('input', (e) => syncOffsetVal(e.target.value));
    document.querySelectorAll('[data-offset]').forEach((chip) => {
      chip.addEventListener('click', () => syncOffsetVal(chip.dataset.offset));
    });

    // Trim Controls
    const syncTrim = () => {
      state.trimStart = Math.max(0, parseFloat($('trimStartInput').value) || 0);
      state.trimDuration = Math.max(0, parseFloat($('trimDurationInput').value) || 0);
      updateCommandPreview();
    };
    $('trimStartInput').addEventListener('input', syncTrim);
    $('trimDurationInput').addEventListener('input', syncTrim);
    document.querySelectorAll('[data-trim]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const dur = parseFloat(chip.dataset.trim) || 0;
        $('trimStartInput').value = dur > 0 ? '0' : '';
        $('trimDurationInput').value = dur > 0 ? String(dur) : '';
        syncTrim();
      });
    });

    // Advanced Accordion
    $('advancedToggle').addEventListener('click', () => {
      const btn = $('advancedToggle');
      const body = $('advancedBody');
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      body.classList.toggle('is-open', !open);
      if (!open) updateCommandPreview();
    });

    $('crfRange').addEventListener('input', (e) => {
      state.crf = parseInt(e.target.value, 10) || 22;
      $('crfValue').textContent = String(state.crf);
      updateCommandPreview();
    });
    $('bitrateRange').addEventListener('input', (e) => {
      state.videoBitrateMbps = parseInt(e.target.value, 10) || 10;
      $('bitrateValue').textContent = `${state.videoBitrateMbps}M`;
      updateCommandPreview();
    });
    $('tmixSelect').addEventListener('change', (e) => {
      state.tmixLevel = e.target.value;
      updateCommandPreview();
    });
    $('unsharpRange').addEventListener('input', (e) => {
      state.unsharpAmount = parseFloat(e.target.value) || 0;
      $('unsharpValue').textContent = state.unsharpAmount.toFixed(2);
      updateCommandPreview();
    });
    $('faststartToggle').addEventListener('change', (e) => {
      state.faststart = e.target.checked;
      updateCommandPreview();
    });
    $('itsscaleToggle').addEventListener('change', (e) => {
      state.itsscale = e.target.checked;
      updateCommandPreview();
    });
    $('hwAccelToggle').addEventListener('change', (e) => {
      state.hwAccel = e.target.checked;
      updateCommandPreview();
    });
    $('copyCmdBtn').addEventListener('click', () =>
      copyText($('commandPreviewText').textContent, 'تم نسخ أمر FFmpeg')
    );

    // Start & Cancel
    $('startProcessBtn').addEventListener('click', startProcessingJob);
    $('cancelJobBtn').addEventListener('click', cancelActiveTask);

    // Before / After Comparison Controls
    $('compareSliderInput').addEventListener('input', (e) => updateSplitPosition(e.target.value));
    $('compareModeSliderBtn').addEventListener('click', () => {
      $('compareModeSliderBtn').classList.add('is-active');
      $('compareModeSideBtn').classList.remove('is-active');
      $('compareSplitView').style.display = 'block';
      $('compareSideView').classList.remove('is-active');
    });
    $('compareModeSideBtn').addEventListener('click', () => {
      $('compareModeSideBtn').classList.add('is-active');
      $('compareModeSliderBtn').classList.remove('is-active');
      $('compareSplitView').style.display = 'none';
      $('compareSideView').classList.add('is-active');
    });

    $('syncPlayBtn').addEventListener('click', () => {
      const vids = [
        $('beforeVideoSplit'),
        $('afterVideoSplit'),
        $('beforeVideoSide'),
        $('afterVideoSide'),
      ];
      const activePair =
        $('compareSideView').classList.contains('is-active')
          ? [vids[2], vids[3]]
          : [vids[0], vids[1]];
      if (activePair[1].paused) {
        activePair.forEach((v) => v.play().catch(() => undefined));
      } else {
        activePair.forEach((v) => v.pause());
      }
    });
    $('syncRestartBtn').addEventListener('click', () => {
      ['beforeVideoSplit', 'afterVideoSplit', 'beforeVideoSide', 'afterVideoSide'].forEach((id) => {
        const v = $(id);
        v.currentTime = 0;
        v.play().catch(() => undefined);
      });
    });
    $('syncMuteBtn').addEventListener('click', () => {
      const aSplit = $('afterVideoSplit');
      const aSide = $('afterVideoSide');
      const nextMuted = !aSplit.muted;
      aSplit.muted = nextMuted;
      aSide.muted = nextMuted;
      $('syncMuteBtn').textContent = nextMuted ? 'تشغيل الصوت' : 'كتم الصوت';
    });

    $('copyDirectLinkBtn').addEventListener('click', () => {
      if (!state.currentResultJob?.downloadUrl) return;
      const fullUrl = new URL(state.currentResultJob.downloadUrl, window.location.origin).toString();
      copyText(fullUrl, 'تم نسخ الرابط المباشر للتحميل!');
    });

    $('processAnotherBtn').addEventListener('click', () => {
      $('resultCard').classList.remove('is-visible');
      clearSelectedFile();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // History
    $('clearHistoryBtn').addEventListener('click', () => {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
      renderHistory();
      showToast('تم مسح سجل الجلسة');
    });

    // Header Actions: Update, Help, TikTok Dropdown
    $('checkUpdateBtn').addEventListener('click', () => checkForUpdates({ silent: false }));
    $('applyUpdateNowBtn').addEventListener('click', () =>
      purgeCachesAndReload(state.latestServerManifest)
    );
    $('helpBtn').addEventListener('click', () => openModal('helpModal'));

    const ttBtn = $('tiktokMenuBtn');
    const ttMenu = $('tiktokDropdown');
    ttBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = ttMenu.classList.toggle('is-open');
      ttBtn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => {
      if (!ttMenu.contains(e.target) && e.target !== ttBtn) {
        ttMenu.classList.remove('is-open');
        ttBtn.setAttribute('aria-expanded', 'false');
      }
    });

    // Help Modal Tabs
    document.querySelectorAll('[data-help-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.helpTab;
        document.querySelectorAll('[data-help-tab]').forEach((t) =>
          t.classList.toggle('is-active', t === tab)
        );
        document.querySelectorAll('.tab-pane').forEach((pane) =>
          pane.classList.toggle('is-active', pane.id === target)
        );
      });
    });

    // Admin Release Drawer
    $('toggleAdminReleaseBtn').addEventListener('click', () => {
      $('updateCheckView').style.display = 'none';
      $('adminReleasePanel').style.display = 'block';
    });
    $('backToUpdateViewBtn').addEventListener('click', () => {
      $('adminReleasePanel').style.display = 'none';
      $('updateCheckView').style.display = 'block';
    });
    $('adminReleaseForm').addEventListener('submit', handleAdminReleaseSubmit);

    // Close modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal(overlay.id);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay.is-open').forEach((m) => closeModal(m.id));
      }
    });
  }

  // ---------------- Init ----------------
  function init() {
    $('currentVersionBadge').textContent = CLIENT_VERSION;
    initEvents();
    applyModeDefaults('mode60');
    updateSplitPosition(50);
    renderHistory();
    loadServerHealth();
    registerServiceWorker();
    // Silent background update check
    setTimeout(() => checkForUpdates({ silent: true }), 1800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
