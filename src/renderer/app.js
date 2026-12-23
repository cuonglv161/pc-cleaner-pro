'use strict';

(function () {
  const api = window.pcCleaner;

  const state = {
    view: 'clean',
    lang: 'vi',
    theme: 'light',
    sysInfo: null,
    settings: null,
    scheduleStatus: null,

    // Clean tab
    cleanScan: null,
    cleanScanning: false,
    cleanCleaning: false,
    cleanProgressText: '',
    selectedRules: new Set(),
    expandedRules: new Set(),

    // Disk tab
    diskSubTab: 'storage', // storage | duplicates
    drivesData: null,
    diskResult: null,
    diskScanning: false,
    diskProgressText: '',
    diskTarget: null,

    // Duplicates tab
    dupFolder: '',
    dupMinSize: 102400,
    dupResult: null,
    dupScanning: false,
    dupProgressText: '',
    dupSelected: new Set(),

    // Uninstall tab
    apps: null,
    appsLoading: false,
    appsQuery: '',
    appsSort: 'name',

    // Registry tab
    regScan: null,
    regScanning: false,
    regCleaning: false,
    regSelected: new Set(),
    regBackups: [],

    // Updates tab
    updatesData: null,
    updatesScanning: false,
    updatingIds: new Set(),
    updatedIds: new Set(),

    // Startup tab
    startupItems: null,
    startupLoading: false,

    // History tab
    history: [],
    quarantineStats: null,
    expandedSessions: new Set()
  };

  const viewContainer = document.getElementById('viewContainer');
  const cleanStickyBar = document.getElementById('cleanStickyBar');
  const selectedSizeText = document.getElementById('selectedSizeText');
  const selectedCountText = document.getElementById('selectedCountText');
  const chkPermanentDelete = document.getElementById('chkPermanentDelete');
  const btnRunClean = document.getElementById('btnRunClean');
  const btnAdmin = document.getElementById('btnAdmin');
  const platformLabel = document.getElementById('platformLabel');
  const toastContainer = document.getElementById('toastContainer');
  const modalBackdrop = document.getElementById('modalBackdrop');
  const modalTitle = document.getElementById('modalTitle');
  const modalBody = document.getElementById('modalBody');
  const modalFooter = document.getElementById('modalFooter');
  const modalCloseBtn = document.getElementById('modalCloseBtn');

  function t(key, vars = {}) {
    const dict = window.I18N[state.lang] || window.I18N.vi;
    let str = dict[key] || window.I18N.vi[key] || key;
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return str;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    const dec = idx === 0 ? 0 : val >= 100 ? 0 : 1;
    const num = val.toFixed(dec);
    return `${state.lang === 'vi' ? num.replace('.', ',') : num} ${units[idx]}`;
  }

  function formatNumber(n) {
    const num = Number(n) || 0;
    return state.lang === 'vi'
      ? num.toLocaleString('vi-VN')
      : num.toLocaleString('en-US');
  }

  function formatSeconds(ms) {
    const sec = ((Number(ms) || 0) / 1000).toFixed(1);
    return state.lang === 'vi' ? sec.replace('.', ',') : sec;
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 4500);
  }

  function openModal(title, bodyHtml, footerButtons = []) {
    modalTitle.textContent = title;
    modalBody.innerHTML = bodyHtml;
    modalFooter.innerHTML = '';
    for (const btn of footerButtons) {
      const b = document.createElement('button');
      b.className = btn.className || 'btn btn-secondary';
      b.textContent = btn.label;
      b.addEventListener('click', () => btn.onClick && btn.onClick());
      modalFooter.appendChild(b);
    }
    modalBackdrop.classList.remove('hidden');
  }

  function closeModal() {
    modalBackdrop.classList.add('hidden');
  }

  modalCloseBtn.addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeModal();
  });

  function applyStaticI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    if (state.sysInfo) {
      platformLabel.textContent = state.sysInfo.platformLabel;
      if (state.sysInfo.isAdmin) {
        btnAdmin.textContent = t('runningAsAdmin');
        btnAdmin.classList.add('elevated');
      } else {
        btnAdmin.textContent = t('runAsAdmin');
        btnAdmin.classList.remove('elevated');
      }
    }
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.lang = state.lang;
  }

  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'disk' && !state.drivesData) loadDrives();
    if (viewName === 'uninstall' && !state.apps && !state.appsLoading) loadApps();
    if (viewName === 'registry') loadRegistryBackups();
    if (viewName === 'startup' && !state.startupItems && !state.startupLoading) loadStartup();
    if (viewName === 'history') loadHistory();
    if (viewName === 'settings') loadSettingsViewData();

    render();
  }

  // ==================== CLEAN VIEW ====================
  async function startCleanScan() {
    if (state.cleanScanning || state.cleanCleaning) return;
    state.cleanScanning = true;
    state.cleanProgressText = t('btnScanning');
    render();
    try {
      const res = await api.scanJunk();
      state.cleanScan = res;
      state.selectedRules.clear();
      for (const grp of res.groups) {
        for (const item of grp.items) {
          if (item.defaultChecked && !item.caution && item.fileCount > 0) {
            state.selectedRules.add(item.id);
          }
        }
      }
    } catch (err) {
      showToast(err.message || 'Scan failed', 'error');
    } finally {
      state.cleanScanning = false;
      render();
    }
  }

  async function runCleanAction() {
    if (state.cleanCleaning || state.cleanScanning || state.selectedRules.size === 0) return;
    const permanent = chkPermanentDelete.checked;
    state.cleanCleaning = true;
    render();
    try {
      const session = await api.cleanJunk(Array.from(state.selectedRules), { permanent });
      if (session.cleanedCount > 0) {
        const msgKey = permanent ? 'cleanPermSuccessToast' : 'cleanSuccessToast';
        showToast(t(msgKey, { size: formatBytes(session.totalFreed), count: formatNumber(session.cleanedCount) }), 'success');
      } else {
        showToast(t('cleanZeroToast'), 'info');
      }
      await startCleanScan();
    } catch (err) {
      showToast(err.message || 'Clean failed', 'error');
      state.cleanCleaning = false;
      render();
    }
  }

  function updateCleanStickyFooter() {
    if (state.view !== 'clean' || !state.cleanScan) {
      cleanStickyBar.classList.add('hidden');
      viewContainer.classList.remove('has-footer');
      return;
    }
    cleanStickyBar.classList.remove('hidden');
    viewContainer.classList.add('has-footer');

    let selBytes = 0;
    let selFiles = 0;
    for (const grp of state.cleanScan.groups) {
      for (const it of grp.items) {
        if (state.selectedRules.has(it.id)) {
          selBytes += it.size;
          selFiles += it.fileCount;
        }
      }
    }
    selectedSizeText.textContent = formatBytes(selBytes);
    selectedCountText.textContent = t('selectedFilesText', { count: formatNumber(selFiles) });
    btnRunClean.disabled = state.cleanCleaning || state.cleanScanning || state.selectedRules.size === 0;
    btnRunClean.textContent = state.cleanCleaning ? t('btnCleaning') : t('btnClean');
  }

  function renderCleanView() {
    const scanBtnLabel = state.cleanScanning
      ? t('btnScanning')
      : state.cleanScan
        ? t('btnRescan')
        : t('btnScanNow');

    let body = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('cleanTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('cleanSub'))}</p>
        </div>
        <button class="btn btn-primary" id="btnScanJunk" ${state.cleanScanning || state.cleanCleaning ? 'disabled' : ''}>
          ${state.cleanScanning ? '<span class="spinner"></span>' : ''}
          ${escapeHtml(scanBtnLabel)}
        </button>
      </div>
    `;

    if (state.cleanScanning) {
      body += `
        <div class="progress-banner">
          <span><span class="spinner" style="margin-right:8px;vertical-align:-2px;"></span>${escapeHtml(state.cleanProgressText)}</span>
        </div>
      `;
    }

    if (!state.cleanScan && !state.cleanScanning) {
      body += `<div class="empty-box">${escapeHtml(t('cleanReadyPrompt'))}</div>`;
      viewContainer.innerHTML = body;
      document.getElementById('btnScanJunk').addEventListener('click', startCleanScan);
      updateCleanStickyFooter();
      return;
    }

    if (state.cleanScan) {
      body += `
        <div class="metric-row">
          <div class="metric-big">${escapeHtml(formatBytes(state.cleanScan.totalBytes))}</div>
          <div class="metric-sub">${escapeHtml(t('scanSummary', {
            count: formatNumber(state.cleanScan.totalFiles),
            sec: formatSeconds(state.cleanScan.durationMs)
          }))}</div>
        </div>
      `;

      for (const grp of state.cleanScan.groups) {
        const gTitle = state.lang === 'vi' ? grp.nameVi : grp.nameEn;
        body += `
          <div class="card">
            <div class="card-header">
              <span>${escapeHtml(gTitle)}</span>
              <span class="card-header-right">${escapeHtml(formatBytes(grp.totalSize))}</span>
            </div>
        `;
        for (const item of grp.items) {
          const iName = state.lang === 'vi' ? item.nameVi : item.nameEn;
          const iDesc = state.lang === 'vi' ? item.descVi : item.descEn;
          const checked = state.selectedRules.has(item.id) ? 'checked' : '';
          const expanded = state.expandedRules.has(item.id);
          const cautionPill = item.caution ? `<span class="pill pill-warn">${escapeHtml(t('cautionBadge'))}</span>` : '';
          const adminPill = item.requiresAdmin && state.sysInfo && !state.sysInfo.isAdmin
            ? `<span class="pill pill-muted">${escapeHtml(t('adminBadge'))}</span>` : '';

          body += `
            <div class="list-row">
              <div class="row-left">
                <input type="checkbox" class="rule-chk" data-rule="${escapeHtml(item.id)}" ${checked}>
                <div class="row-info" data-expand="${escapeHtml(item.id)}" style="cursor:pointer;">
                  <div class="row-title">${escapeHtml(iName)} ${cautionPill} ${adminPill}</div>
                  <div class="row-desc">${escapeHtml(iDesc)} (${escapeHtml(formatNumber(item.fileCount))} ${escapeHtml(t('filesUnit'))})</div>
                </div>
              </div>
              <div class="row-right">
                <span class="size-col">${escapeHtml(formatBytes(item.size))}</span>
              </div>
            </div>
          `;
          if (expanded && item.sampleFiles && item.sampleFiles.length > 0) {
            body += `<div class="sub-file-list">`;
            for (const sf of item.sampleFiles) {
              body += `
                <div class="sub-file-item">
                  <span class="sub-file-path" title="${escapeHtml(sf.path)}">${escapeHtml(sf.path)}</span>
                  <span>${escapeHtml(formatBytes(sf.size))}</span>
                </div>
              `;
            }
            body += `</div>`;
          }
        }
        body += `</div>`;
      }
    }

    viewContainer.innerHTML = body;
    document.getElementById('btnScanJunk').addEventListener('click', startCleanScan);
    viewContainer.querySelectorAll('.rule-chk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const id = e.target.dataset.rule;
        if (e.target.checked) state.selectedRules.add(id);
        else state.selectedRules.delete(id);
        updateCleanStickyFooter();
      });
    });
    viewContainer.querySelectorAll('[data-expand]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.expand;
        if (state.expandedRules.has(id)) state.expandedRules.delete(id);
        else state.expandedRules.add(id);
        render();
      });
    });
    updateCleanStickyFooter();
  }

  // ==================== DISK & DUPLICATES VIEW ====================
  async function loadDrives() {
    try {
      state.drivesData = await api.getDrives();
      if (!state.dupFolder && state.drivesData.userHome) {
        state.dupFolder = state.drivesData.userHome;
      }
      if (state.view === 'disk') render();
    } catch (_) {}
  }

  async function scanDiskTarget(targetPath, forceRescan = false) {
    if (!targetPath) return;
    state.diskTarget = targetPath;
    state.diskScanning = true;
    state.diskProgressText = t('btnScanning');
    render();
    try {
      const res = await api.analyzeDisk(targetPath, { forceRescan });
      if (!res.cancelled) {
        state.diskResult = res;
      }
    } catch (err) {
      showToast(err.message || 'Disk scan failed', 'error');
    } finally {
      state.diskScanning = false;
      render();
    }
  }

  async function runDuplicateScan() {
    if (!state.dupFolder || state.dupScanning) return;
    state.dupScanning = true;
    state.dupProgressText = t('btnScanning');
    state.dupSelected.clear();
    render();
    try {
      const res = await api.findDuplicates(state.dupFolder, { minSizeBytes: state.dupMinSize });
      if (!res.cancelled) {
        state.dupResult = res;
      }
    } catch (err) {
      showToast(err.message || 'Duplicate scan failed', 'error');
    } finally {
      state.dupScanning = false;
      render();
    }
  }

  function renderDiskView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('diskTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('diskSub'))}</p>
        </div>
      </div>
      <div class="subtabs">
        <button class="subtab ${state.diskSubTab === 'storage' ? 'active' : ''}" data-subtab="storage">${escapeHtml(t('tabStorage'))}</button>
        <button class="subtab ${state.diskSubTab === 'duplicates' ? 'active' : ''}" data-subtab="duplicates">${escapeHtml(t('tabDuplicates'))}</button>
      </div>
    `;

    if (state.diskSubTab === 'storage') {
      html += renderStorageSubTab();
    } else {
      html += renderDuplicatesSubTab();
    }

    viewContainer.innerHTML = html;

    viewContainer.querySelectorAll('.subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.diskSubTab = btn.dataset.subtab;
        render();
      });
    });

    if (state.diskSubTab === 'storage') {
      bindStorageSubTabEvents();
    } else {
      bindDuplicatesSubTabEvents();
    }
  }

  function renderStorageSubTab() {
    const drives = state.drivesData ? state.drivesData.drives : [];
    const userHome = state.drivesData ? state.drivesData.userHome : '';

    let html = `<div class="drive-grid">`;
    for (const d of drives) {
      const isAct = state.diskTarget && state.diskTarget.toLowerCase() === d.path.toLowerCase();
      html += `
        <button class="drive-card ${isAct ? 'active' : ''}" data-drive-path="${escapeHtml(d.path)}">
          <div class="drive-title">${state.lang === 'vi' ? 'Ổ ' : 'Drive '}${escapeHtml(d.path)}</div>
          <div class="drive-bar"><div class="drive-bar-fill" style="width:${d.usedPercent}%"></div></div>
          <div class="drive-meta">${escapeHtml(t('driveFreeOf', { free: formatBytes(d.freeBytes), total: formatBytes(d.totalBytes) }))}</div>
        </button>
      `;
    }
    if (userHome) {
      const isAct = state.diskTarget && state.diskTarget.toLowerCase() === userHome.toLowerCase();
      html += `
        <button class="drive-card ${isAct ? 'active' : ''}" data-drive-path="${escapeHtml(userHome)}">
          <div class="drive-title">${escapeHtml(t('userFolderTitle'))}</div>
          <div class="drive-meta" style="margin-top:12px;">${escapeHtml(userHome)}</div>
        </button>
      `;
    }
    html += `
      <button class="drive-card" id="btnPickDiskFolder">
        <div class="drive-title">${escapeHtml(t('pickFolderTitle'))}</div>
        <div class="drive-meta" style="margin-top:12px;">${escapeHtml(t('pickFolderSub'))}</div>
      </button>
    </div>`;

    if (state.diskScanning) {
      html += `
        <div class="progress-banner">
          <span><span class="spinner" style="margin-right:8px;vertical-align:-2px;"></span>${escapeHtml(state.diskProgressText)}</span>
          <button class="btn btn-secondary btn-sm" id="btnCancelDisk">${escapeHtml(t('btnCancelScan'))}</button>
        </div>
      `;
      return html;
    }

    if (!state.diskResult) {
      html += `<div class="empty-box">${escapeHtml(t('diskPickPrompt'))}</div>`;
      return html;
    }

    const r = state.diskResult;
    html += `
      <div class="path-bar">
        ${r.parentPath ? `<button class="btn btn-secondary btn-sm" id="btnDiskUp">↑ ${escapeHtml(t('btnUpLevel'))}</button>` : ''}
        <span class="path-code">${escapeHtml(r.path)}</span>
        <button class="btn btn-secondary btn-sm" id="btnDiskRescan" style="margin-left:auto;">${escapeHtml(t('btnRescan'))}</button>
      </div>
      <div class="metric-row">
        <div class="metric-big">${escapeHtml(formatBytes(r.totalBytes))}</div>
        <div class="metric-sub">${escapeHtml(t('scanSummary', { count: formatNumber(r.fileCount), sec: formatSeconds(r.durationMs) }))}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('treemapTitle'))}</span>
          <span class="card-header-right" style="font-weight:400;font-size:12.5px;">${escapeHtml(t('treemapHint'))}</span>
        </div>
        <div class="treemap-wrap">
          <div class="treemap-canvas" id="treemapCanvas"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('foldersAndFiles'))}</span>
          <span class="card-header-right" style="font-weight:400;font-size:12.5px;">${escapeHtml(t('clickToOpenHint'))}</span>
        </div>
    `;

    const maxSize = r.children.length > 0 ? Math.max(1, r.children[0].size) : 1;
    for (const ch of r.children.slice(0, 80)) {
      const pct = Math.min(100, Math.round((ch.size / maxSize) * 100));
      html += `
        <div class="list-row">
          <div class="row-left" ${ch.isDir ? `data-drill="${escapeHtml(ch.path)}" style="cursor:pointer;"` : ''}>
            <span class="pill ${ch.isDir ? 'pill-info' : 'pill-muted'}">${ch.isDir ? 'DIR' : 'FILE'}</span>
            <div class="row-info">
              <div class="row-title">${escapeHtml(ch.name)}</div>
              <div class="row-desc">${ch.isDir ? `${formatNumber(ch.fileCount)} ${escapeHtml(t('filesUnit'))}` : escapeHtml(ch.path)}</div>
            </div>
          </div>
          <div class="row-right">
            <div class="mini-bar-wrap"><div class="mini-bar-fill" style="width:${pct}%"></div></div>
            <span class="size-col">${escapeHtml(formatBytes(ch.size))}</span>
            <button class="btn btn-secondary btn-sm" data-open-path="${escapeHtml(ch.path)}">${escapeHtml(t('btnOpenExplorer'))}</button>
            <button class="btn btn-danger-ghost btn-sm" data-quarantine-path="${escapeHtml(ch.path)}" data-quarantine-size="${ch.size}">${escapeHtml(t('btnQuarantine'))}</button>
          </div>
        </div>
      `;
    }
    html += `</div>`;

    if (r.largestFiles && r.largestFiles.length > 0) {
      html += `
        <div class="card">
          <div class="card-header">
            <span>${escapeHtml(t('largestFilesTitle'))}</span>
            <span class="card-header-right">${r.largestFiles.length}</span>
          </div>
      `;
      for (const lf of r.largestFiles.slice(0, 25)) {
        html += `
          <div class="list-row">
            <div class="row-left">
              <div class="row-info">
                <div class="row-title">${escapeHtml(lf.name)}</div>
                <div class="row-desc" title="${escapeHtml(lf.path)}">${escapeHtml(lf.path)}</div>
              </div>
            </div>
            <div class="row-right">
              <span class="size-col">${escapeHtml(formatBytes(lf.size))}</span>
              <button class="btn btn-secondary btn-sm" data-open-path="${escapeHtml(lf.path)}">${escapeHtml(t('btnOpenExplorer'))}</button>
              <button class="btn btn-danger-ghost btn-sm" data-quarantine-path="${escapeHtml(lf.path)}" data-quarantine-size="${lf.size}">${escapeHtml(t('btnQuarantine'))}</button>
            </div>
          </div>
        `;
      }
      html += `</div>`;
    }

    return html;
  }

  function bindStorageSubTabEvents() {
    viewContainer.querySelectorAll('[data-drive-path]').forEach((btn) => {
      btn.addEventListener('click', () => scanDiskTarget(btn.dataset.drivePath, false));
    });
    const pickBtn = document.getElementById('btnPickDiskFolder');
    if (pickBtn) {
      pickBtn.addEventListener('click', async () => {
        const picked = await api.pickFolder(state.diskTarget || (state.drivesData && state.drivesData.userHome));
        if (picked) scanDiskTarget(picked, true);
      });
    }
    const cancelBtn = document.getElementById('btnCancelDisk');
    if (cancelBtn) cancelBtn.addEventListener('click', () => api.cancelDiskScan());

    const upBtn = document.getElementById('btnDiskUp');
    if (upBtn && state.diskResult && state.diskResult.parentPath) {
      upBtn.addEventListener('click', () => scanDiskTarget(state.diskResult.parentPath, false));
    }
    const rescanBtn = document.getElementById('btnDiskRescan');
    if (rescanBtn && state.diskResult) {
      rescanBtn.addEventListener('click', () => scanDiskTarget(state.diskResult.path, true));
    }

    const canvas = document.getElementById('treemapCanvas');
    if (canvas && state.diskResult) {
      window.SquarifiedTreemap.render(canvas, state.diskResult.children, formatBytes, (folderPath) => {
        scanDiskTarget(folderPath, false);
      });
    }

    viewContainer.querySelectorAll('[data-drill]').forEach((el) => {
      el.addEventListener('click', () => scanDiskTarget(el.dataset.drill, false));
    });
    viewContainer.querySelectorAll('[data-open-path]').forEach((btn) => {
      btn.addEventListener('click', () => api.openInExplorer(btn.dataset.openPath));
    });
    viewContainer.querySelectorAll('[data-quarantine-path]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const p = btn.dataset.quarantinePath;
        const sz = Number(btn.dataset.quarantineSize) || 0;
        const res = await api.quarantinePaths([{ path: p, size: sz, category: 'disk_analyzer' }], {
          type: 'disk',
          label: 'Dọn từ Phân tích ổ đĩa',
          labelEn: 'Disk analyzer cleanup'
        });
        if (res.cleanedCount > 0) {
          showToast(t('cleanSuccessToast', { size: formatBytes(res.totalFreed), count: res.cleanedCount }), 'success');
          if (state.diskResult) scanDiskTarget(state.diskResult.path, true);
        } else {
          showToast(t('cleanZeroToast'), 'error');
        }
      });
    });
  }

  function renderDuplicatesSubTab() {
    let html = `
      <div class="card">
        <div class="setting-row">
          <div style="flex:1;min-width:0;">
            <div class="row-title">${escapeHtml(t('dupFolderLabel'))}</div>
            <div class="row-desc path-code">${escapeHtml(state.dupFolder || '-')}</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <select class="select" id="selDupMinSize">
              <option value="102400" ${state.dupMinSize === 102400 ? 'selected' : ''}>&gt;= 100 KB</option>
              <option value="1048576" ${state.dupMinSize === 1048576 ? 'selected' : ''}>&gt;= 1 MB</option>
              <option value="10485760" ${state.dupMinSize === 10485760 ? 'selected' : ''}>&gt;= 10 MB</option>
            </select>
            <button class="btn btn-secondary" id="btnPickDupFolder">${escapeHtml(t('dupBtnPick'))}</button>
            <button class="btn btn-primary" id="btnRunDupScan" ${state.dupScanning ? 'disabled' : ''}>${escapeHtml(t('dupBtnScan'))}</button>
          </div>
        </div>
      </div>
    `;

    if (state.dupScanning) {
      html += `
        <div class="progress-banner">
          <span><span class="spinner" style="margin-right:8px;vertical-align:-2px;"></span>${escapeHtml(state.dupProgressText)}</span>
          <button class="btn btn-secondary btn-sm" id="btnCancelDup">${escapeHtml(t('btnCancelScan'))}</button>
        </div>
      `;
      return html;
    }

    if (!state.dupResult) return html;

    if (state.dupResult.groups.length === 0) {
      html += `<div class="empty-box">${escapeHtml(t('dupNoneFound'))}</div>`;
      return html;
    }

    html += `
      <div class="toolbar">
        <div class="metric-sub" style="margin-right:auto;font-weight:600;color:var(--text-primary);">
          ${escapeHtml(t('dupSummary', {
            groups: formatNumber(state.dupResult.groupCount),
            size: formatBytes(state.dupResult.totalWastedBytes),
            files: formatNumber(state.dupResult.totalDuplicateFiles),
            sec: formatSeconds(state.dupResult.durationMs)
          }))}
        </div>
        <button class="btn btn-secondary btn-sm" id="btnDupAuto">${escapeHtml(t('dupAutoSelect'))}</button>
        <button class="btn btn-secondary btn-sm" id="btnDupClear">${escapeHtml(t('dupUnselectAll'))}</button>
        <button class="btn btn-primary btn-sm" id="btnDupClean" ${state.dupSelected.size === 0 ? 'disabled' : ''}>
          ${escapeHtml(t('dupDeleteSelected'))} (${state.dupSelected.size})
        </button>
      </div>
    `;

    for (const grp of state.dupResult.groups) {
      html += `
        <div class="card">
          <div class="card-header">
            <span>${escapeHtml(grp.files[0].name)} · ${grp.files.length} ${escapeHtml(t('filesUnit'))}</span>
            <span class="card-header-right">${escapeHtml(formatBytes(grp.size))} / file</span>
          </div>
      `;
      grp.files.forEach((f, idx) => {
        const checked = state.dupSelected.has(f.path) ? 'checked' : '';
        const origBadge = idx === 0 ? `<span class="pill pill-success">${escapeHtml(t('dupKeepOriginal'))}</span>` : '';
        html += `
          <div class="list-row">
            <div class="row-left">
              <input type="checkbox" class="dup-chk" data-path="${escapeHtml(f.path)}" ${checked}>
              <div class="row-info">
                <div class="row-title">${escapeHtml(f.name)} ${origBadge}</div>
                <div class="row-desc" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</div>
              </div>
            </div>
            <div class="row-right">
              <span class="row-desc">${escapeHtml(formatDateTime(f.mtimeMs))}</span>
              <button class="btn btn-secondary btn-sm" data-open-path="${escapeHtml(f.path)}">${escapeHtml(t('btnOpenExplorer'))}</button>
            </div>
          </div>
        `;
      });
      html += `</div>`;
    }

    return html;
  }

  function bindDuplicatesSubTabEvents() {
    document.getElementById('selDupMinSize').addEventListener('change', (e) => {
      state.dupMinSize = Number(e.target.value) || 102400;
    });
    document.getElementById('btnPickDupFolder').addEventListener('click', async () => {
      const picked = await api.pickFolder(state.dupFolder);
      if (picked) {
        state.dupFolder = picked;
        render();
      }
    });
    document.getElementById('btnRunDupScan').addEventListener('click', runDuplicateScan);
    const cancelBtn = document.getElementById('btnCancelDup');
    if (cancelBtn) cancelBtn.addEventListener('click', () => api.cancelDuplicates());

    const autoBtn = document.getElementById('btnDupAuto');
    if (autoBtn && state.dupResult) {
      autoBtn.addEventListener('click', () => {
        state.dupSelected.clear();
        for (const grp of state.dupResult.groups) {
          for (let i = 1; i < grp.files.length; i++) {
            state.dupSelected.add(grp.files[i].path);
          }
        }
        render();
      });
    }
    const clearBtn = document.getElementById('btnDupClear');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        state.dupSelected.clear();
        render();
      });
    }
    const cleanBtn = document.getElementById('btnDupClean');
    if (cleanBtn && state.dupResult) {
      cleanBtn.addEventListener('click', async () => {
        const entries = [];
        for (const grp of state.dupResult.groups) {
          for (const f of grp.files) {
            if (state.dupSelected.has(f.path)) {
              entries.push({ path: f.path, size: f.size, category: 'duplicates' });
            }
          }
        }
        const res = await api.quarantinePaths(entries, {
          type: 'duplicates',
          label: 'Xóa file trùng lặp',
          labelEn: 'Duplicate files cleanup'
        });
        showToast(t('cleanSuccessToast', { size: formatBytes(res.totalFreed), count: res.cleanedCount }), 'success');
        await runDuplicateScan();
      });
    }
    viewContainer.querySelectorAll('.dup-chk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const p = e.target.dataset.path;
        if (e.target.checked) state.dupSelected.add(p);
        else state.dupSelected.delete(p);
        render();
      });
    });
    viewContainer.querySelectorAll('[data-open-path]').forEach((btn) => {
      btn.addEventListener('click', () => api.openInExplorer(btn.dataset.openPath));
    });
  }

  // ==================== UNINSTALL VIEW ====================
  async function loadApps() {
    state.appsLoading = true;
    render();
    try {
      state.apps = await api.listInstalledApps();
    } catch (err) {
      showToast(err.message || 'Failed to load apps', 'error');
      state.apps = [];
    } finally {
      state.appsLoading = false;
      render();
    }
  }

  async function inspectLeftoversModal(appObj) {
    openModal(t('leftoversTitle', { name: appObj.name }), `<div style="padding:20px;text-align:center;"><span class="spinner"></span></div>`, []);
    const leftovers = await api.scanLeftovers(appObj);
    if (!leftovers || leftovers.length === 0) {
      openModal(t('leftoversTitle', { name: appObj.name }), `<div class="empty-box">${escapeHtml(t('leftoversNone'))}</div>`, [
        { label: 'OK', className: 'btn btn-primary', onClick: closeModal }
      ]);
      return;
    }

    let bodyHtml = '';
    leftovers.forEach((lf, idx) => {
      bodyHtml += `
        <div class="list-row" style="padding:10px 4px;">
          <div class="row-left">
            <input type="checkbox" class="leftover-chk" data-idx="${idx}" checked>
            <div class="row-info">
              <div class="row-title">${escapeHtml(lf.location)}</div>
              <div class="row-desc" title="${escapeHtml(lf.path)}">${escapeHtml(lf.path)}</div>
            </div>
          </div>
          <div class="row-right">
            <span class="size-col">${escapeHtml(formatBytes(lf.size))}</span>
          </div>
        </div>
      `;
    });

    openModal(t('leftoversTitle', { name: appObj.name }), bodyHtml, [
      { label: 'Hủy / Cancel', className: 'btn btn-secondary', onClick: closeModal },
      {
        label: t('leftoversCleanBtn'),
        className: 'btn btn-primary',
        onClick: async () => {
          const chosen = [];
          modalBody.querySelectorAll('.leftover-chk:checked').forEach((c) => {
            const lf = leftovers[Number(c.dataset.idx)];
            if (lf) chosen.push({ path: lf.path, size: lf.size, category: 'uninstall_leftovers' });
          });
          if (chosen.length === 0) {
            closeModal();
            return;
          }
          const res = await api.quarantinePaths(chosen, {
            type: 'uninstall',
            label: `Dọn file sót: ${appObj.name}`,
            labelEn: `Uninstall leftovers: ${appObj.name}`
          });
          closeModal();
          showToast(t('cleanSuccessToast', { size: formatBytes(res.totalFreed), count: res.cleanedCount }), 'success');
        }
      }
    ]);
  }

  function renderUninstallView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    let apps = Array.isArray(state.apps) ? state.apps.slice() : [];
    const q = state.appsQuery.trim().toLowerCase();
    if (q) {
      apps = apps.filter((a) => a.name.toLowerCase().includes(q) || (a.publisher || '').toLowerCase().includes(q));
    }
    if (state.appsSort === 'size') {
      apps.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    } else {
      apps.sort((a, b) => a.name.localeCompare(b.name));
    }

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('uninstallTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('uninstallSub'))}</p>
        </div>
        <button class="btn btn-secondary" id="btnRefreshApps" ${state.appsLoading ? 'disabled' : ''}>${escapeHtml(t('btnRefresh'))}</button>
      </div>
      <div class="toolbar">
        <input class="input" id="inpSearchApps" value="${escapeHtml(state.appsQuery)}" placeholder="${escapeHtml(t('searchAppsPlaceholder'))}">
        <select class="select" id="selSortApps">
          <option value="name" ${state.appsSort === 'name' ? 'selected' : ''}>${escapeHtml(t('sortByName'))}</option>
          <option value="size" ${state.appsSort === 'size' ? 'selected' : ''}>${escapeHtml(t('sortBySize'))}</option>
        </select>
      </div>
    `;

    if (state.appsLoading) {
      html += `<div class="progress-banner"><span><span class="spinner" style="margin-right:8px;"></span>${escapeHtml(t('btnScanning'))}</span></div>`;
      viewContainer.innerHTML = html;
      return;
    }

    html += `
      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('appsCountLabel', { count: formatNumber(apps.length) }))}</span>
        </div>
    `;

    for (const appObj of apps) {
      html += `
        <div class="list-row">
          <div class="row-left">
            <div class="row-info">
              <div class="row-title">${escapeHtml(appObj.name)} ${appObj.version ? `<span class="pill pill-muted">${escapeHtml(appObj.version)}</span>` : ''}</div>
              <div class="row-desc">${escapeHtml(appObj.publisher || appObj.scope)}${appObj.installDate ? ` · ${escapeHtml(appObj.installDate)}` : ''}</div>
            </div>
          </div>
          <div class="row-right">
            <span class="size-col">${appObj.sizeBytes > 0 ? escapeHtml(formatBytes(appObj.sizeBytes)) : '-'}</span>
            <button class="btn btn-secondary btn-sm" data-leftover-id="${escapeHtml(appObj.id)}">${escapeHtml(t('btnScanLeftovers'))}</button>
            <button class="btn btn-danger-ghost btn-sm" data-uninstall-id="${escapeHtml(appObj.id)}">${escapeHtml(t('btnUninstall'))}</button>
          </div>
        </div>
      `;
    }
    html += `</div>`;

    viewContainer.innerHTML = html;
    document.getElementById('btnRefreshApps').addEventListener('click', loadApps);
    const searchEl = document.getElementById('inpSearchApps');
    searchEl.addEventListener('input', (e) => {
      state.appsQuery = e.target.value;
      render();
      const ref = document.getElementById('inpSearchApps');
      if (ref) {
        ref.focus();
        ref.setSelectionRange(ref.value.length, ref.value.length);
      }
    });
    document.getElementById('selSortApps').addEventListener('change', (e) => {
      state.appsSort = e.target.value;
      render();
    });

    const appById = new Map((state.apps || []).map((a) => [a.id, a]));
    viewContainer.querySelectorAll('[data-leftover-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const appObj = appById.get(btn.dataset.leftoverId);
        if (appObj) inspectLeftoversModal(appObj);
      });
    });
    viewContainer.querySelectorAll('[data-uninstall-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const appObj = appById.get(btn.dataset.uninstallId);
        if (!appObj) return;
        btn.disabled = true;
        const res = await api.runUninstall(appObj);
        btn.disabled = false;
        if (res.ok) {
          await loadApps();
          await inspectLeftoversModal(appObj);
        } else {
          showToast(res.error || 'Uninstall cancelled', 'error');
        }
      });
    });
  }

  // ==================== REGISTRY VIEW ====================
  async function loadRegistryBackups() {
    try {
      state.regBackups = await api.listRegistryBackups();
      if (state.view === 'registry') render();
    } catch (_) {}
  }

  async function scanRegistryAction() {
    state.regScanning = true;
    render();
    try {
      const res = await api.scanRegistry();
      state.regScan = res;
      state.regSelected = new Set(res.issues.map((i) => i.id));
    } catch (err) {
      showToast(err.message || 'Registry scan failed', 'error');
    } finally {
      state.regScanning = false;
      render();
    }
  }

  async function cleanRegistryAction() {
    if (!state.regScan || state.regSelected.size === 0 || state.regCleaning) return;
    state.regCleaning = true;
    render();
    try {
      const chosen = state.regScan.issues.filter((i) => state.regSelected.has(i.id));
      const res = await api.cleanRegistry(chosen);
      if (res.ok) {
        showToast(t('regBackupSuccess', { count: res.cleanedCount }), 'success');
        await loadRegistryBackups();
        await scanRegistryAction();
      } else {
        showToast(res.error || 'Registry clean failed', 'error');
      }
    } finally {
      state.regCleaning = false;
      render();
    }
  }

  function renderRegistryView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('regTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('regSub'))}</p>
        </div>
        <div style="display:flex;gap:10px;">
          ${state.regScan && state.regScan.issues.length > 0 ? `
            <button class="btn btn-primary" id="btnCleanReg" ${state.regCleaning || state.regSelected.size === 0 ? 'disabled' : ''}>
              ${escapeHtml(t('regBtnClean'))} (${state.regSelected.size})
            </button>
          ` : ''}
          <button class="btn ${state.regScan ? 'btn-secondary' : 'btn-primary'}" id="btnScanReg" ${state.regScanning ? 'disabled' : ''}>
            ${state.regScanning ? '<span class="spinner"></span>' : ''}
            ${escapeHtml(t('regBtnScan'))}
          </button>
        </div>
      </div>
    `;

    if (state.regScanning) {
      html += `<div class="progress-banner"><span><span class="spinner" style="margin-right:8px;"></span>${escapeHtml(t('btnScanning'))}</span></div>`;
    } else if (state.regScan) {
      if (state.regScan.issues.length === 0) {
        html += `<div class="empty-box">${escapeHtml(t('regNoneFound'))}</div>`;
      } else {
        html += `
          <div class="metric-row">
            <div class="metric-big">${formatNumber(state.regScan.totalCount)}</div>
            <div class="metric-sub">${escapeHtml(t('regSummary', { count: formatNumber(state.regScan.totalCount), sec: formatSeconds(state.regScan.durationMs) }))}</div>
          </div>
          <div class="card">
        `;
        for (const iss of state.regScan.issues) {
          const catName = state.lang === 'vi' ? iss.categoryVi : iss.categoryEn;
          const checked = state.regSelected.has(iss.id) ? 'checked' : '';
          html += `
            <div class="list-row">
              <div class="row-left">
                <input type="checkbox" class="reg-chk" data-id="${escapeHtml(iss.id)}" ${checked}>
                <div class="row-info">
                  <div class="row-title">${escapeHtml(catName)} ${iss.requiresAdmin ? `<span class="pill pill-muted">${escapeHtml(t('adminBadge'))}</span>` : ''}</div>
                  <div class="row-desc" title="${escapeHtml(iss.regKey)}">${escapeHtml(iss.regKey)}${iss.valueName ? ` :: ${escapeHtml(iss.valueName)}` : ''}</div>
                  <div class="row-desc" style="color:var(--danger);">${escapeHtml(iss.detail)}</div>
                </div>
              </div>
            </div>
          `;
        }
        html += `</div>`;
      }
    }

    if (state.regBackups && state.regBackups.length > 0) {
      html += `
        <div class="card" style="margin-top:20px;">
          <div class="card-header">
            <span>${escapeHtml(t('regBackupTitle'))}</span>
            <span class="card-header-right">${state.regBackups.length}</span>
          </div>
      `;
      for (const bk of state.regBackups) {
        html += `
          <div class="list-row">
            <div class="row-left">
              <div class="row-info">
                <div class="row-title">${escapeHtml(formatDateTime(bk.timestamp))} ${bk.restored ? `<span class="pill pill-success">${escapeHtml(t('badgeRestored'))}</span>` : ''}</div>
                <div class="row-desc">${escapeHtml(bk.filePath)} (${bk.cleanedCount} entries)</div>
              </div>
            </div>
            <div class="row-right">
              <button class="btn btn-secondary btn-sm" data-restore-reg="${escapeHtml(bk.id)}">${escapeHtml(t('regBtnRestore'))}</button>
            </div>
          </div>
        `;
      }
      html += `</div>`;
    }

    viewContainer.innerHTML = html;
    document.getElementById('btnScanReg').addEventListener('click', scanRegistryAction);
    const cleanBtn = document.getElementById('btnCleanReg');
    if (cleanBtn) cleanBtn.addEventListener('click', cleanRegistryAction);

    viewContainer.querySelectorAll('.reg-chk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        if (e.target.checked) state.regSelected.add(e.target.dataset.id);
        else state.regSelected.delete(e.target.dataset.id);
        render();
      });
    });
    viewContainer.querySelectorAll('[data-restore-reg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await api.restoreRegistryBackup(btn.dataset.restoreReg);
        if (res.ok) {
          showToast(t('regRestoreSuccess'), 'success');
          loadRegistryBackups();
        } else {
          showToast(res.error || 'Restore failed', 'error');
        }
      });
    });
  }

  // ==================== UPDATES VIEW ====================
  async function scanUpdatesAction() {
    if (state.updatesScanning) return;
    state.updatesScanning = true;
    render();
    try {
      state.updatesData = await api.scanUpdates();
      state.updatedIds.clear();
    } catch (err) {
      showToast(err.message || 'Update scan failed', 'error');
    } finally {
      state.updatesScanning = false;
      render();
    }
  }

  function renderUpdatesView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('updatesTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('updatesSub'))}</p>
        </div>
        <button class="btn btn-primary" id="btnScanUpdates" ${state.updatesScanning ? 'disabled' : ''}>
          ${state.updatesScanning ? '<span class="spinner"></span>' : ''}
          ${escapeHtml(state.updatesScanning ? t('btnScanning') : t('updatesBtnScan'))}
        </button>
      </div>
    `;

    if (state.updatesScanning) {
      html += `<div class="progress-banner"><span><span class="spinner" style="margin-right:8px;"></span>${escapeHtml(t('btnScanning'))} (winget + Windows Update Driver)</span></div>`;
      viewContainer.innerHTML = html;
      return;
    }

    if (!state.updatesData) {
      html += `<div class="empty-box">${escapeHtml(t('updatesPrompt'))}</div>`;
      viewContainer.innerHTML = html;
      document.getElementById('btnScanUpdates').addEventListener('click', scanUpdatesAction);
      return;
    }

    const u = state.updatesData;
    html += `
      <div class="metric-row">
        <div class="metric-big">${escapeHtml(t('updatesCountTitle', { count: u.totalCount }))}</div>
        <div class="metric-sub">${escapeHtml(t('updatesScannedAt', { time: formatDateTime(u.scannedAt) }))}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('updatesSoftwareSection'))}</span>
          <span class="card-header-right">${escapeHtml(t('updatesSoftwareCount', { count: u.software.length }))}</span>
        </div>
    `;

    if (u.software.length === 0) {
      html += `<div class="list-row"><span class="row-desc">${escapeHtml(t('updatesNoneSoftware'))}</span></div>`;
    } else {
      for (const sw of u.software) {
        const isInstalling = state.updatingIds.has(sw.id);
        const isDone = state.updatedIds.has(sw.id);
        const btnLabel = isDone ? t('updatesBtnInstalled') : isInstalling ? t('updatesBtnInstalling') : t('updatesBtnInstall');
        html += `
          <div class="list-row">
            <div class="row-left">
              <div class="row-info">
                <div class="row-title">${escapeHtml(sw.name)}</div>
                <div class="row-desc">${escapeHtml(sw.id)}</div>
              </div>
            </div>
            <div class="row-right">
              <span class="version-diff">${escapeHtml(sw.currentVersion)} -> ${escapeHtml(sw.availableVersion)}</span>
              <button class="btn ${isDone ? 'btn-secondary' : 'btn-secondary'} btn-sm" data-update-pkg="${escapeHtml(sw.id)}" ${isInstalling || isDone ? 'disabled' : ''}>
                ${escapeHtml(btnLabel)}
              </button>
            </div>
          </div>
        `;
      }
    }
    html += `</div>`;

    html += `
      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('updatesDriverSection'))}</span>
          <button class="btn-link" id="btnOpenWinUpdate">${escapeHtml(t('updatesOpenWinUpdate'))}</button>
        </div>
        <div class="list-row" style="background:var(--bg-app);">
          <span class="row-desc">${escapeHtml(t('updatesDriverNote'))}</span>
        </div>
    `;

    if (!u.drivers || u.drivers.length === 0) {
      html += `<div class="list-row"><span class="row-desc">${escapeHtml(t('updatesNoneDrivers'))}</span></div>`;
    } else {
      for (const drv of u.drivers) {
        html += `
          <div class="list-row">
            <div class="row-left">
              <div class="row-info">
                <div class="row-title">${escapeHtml(drv.title)}</div>
                <div class="row-desc">${escapeHtml([drv.driverClass, drv.manufacturer, drv.date].filter(Boolean).join(' · '))}</div>
              </div>
            </div>
          </div>
        `;
      }
    }
    html += `</div>`;

    viewContainer.innerHTML = html;
    document.getElementById('btnScanUpdates').addEventListener('click', scanUpdatesAction);
    document.getElementById('btnOpenWinUpdate').addEventListener('click', () => api.openWindowsUpdate());

    viewContainer.querySelectorAll('[data-update-pkg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pkgId = btn.dataset.updatePkg;
        state.updatingIds.add(pkgId);
        render();
        const res = await api.updateSoftware(pkgId);
        state.updatingIds.delete(pkgId);
        if (res.ok) {
          state.updatedIds.add(pkgId);
          showToast(`${pkgId}: ${t('updatesBtnInstalled')}`, 'success');
        } else {
          showToast(res.error || `Failed to update ${pkgId}`, 'error');
        }
        render();
      });
    });
  }

  // ==================== STARTUP VIEW ====================
  async function loadStartup() {
    state.startupLoading = true;
    render();
    try {
      state.startupItems = await api.listStartup();
    } catch (err) {
      showToast(err.message || 'Failed to load startup items', 'error');
      state.startupItems = [];
    } finally {
      state.startupLoading = false;
      render();
    }
  }

  function renderStartupView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    const items = state.startupItems || [];
    const enabledCount = items.filter((i) => i.enabled).length;

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('startupTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('startupSub'))}</p>
        </div>
        <button class="btn btn-secondary" id="btnRefreshStartup" ${state.startupLoading ? 'disabled' : ''}>${escapeHtml(t('btnRefresh'))}</button>
      </div>
    `;

    if (state.startupLoading) {
      html += `<div class="progress-banner"><span><span class="spinner" style="margin-right:8px;"></span>${escapeHtml(t('btnScanning'))}</span></div>`;
      viewContainer.innerHTML = html;
      return;
    }

    html += `
      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('startupCountLabel', { enabled: enabledCount, total: items.length }))}</span>
        </div>
    `;

    items.forEach((it, idx) => {
      html += `
        <div class="list-row">
          <div class="row-left">
            <div class="row-info">
              <div class="row-title">
                ${escapeHtml(it.name)}
                <span class="pill pill-muted">${escapeHtml(it.sourceLabel)}</span>
                ${it.requiresAdmin && state.sysInfo && !state.sysInfo.isAdmin ? `<span class="pill pill-warn">${escapeHtml(t('adminBadge'))}</span>` : ''}
              </div>
              <div class="row-desc" title="${escapeHtml(it.command)}">${escapeHtml(it.command)}</div>
            </div>
          </div>
          <div class="row-right">
            <span class="pill ${it.enabled ? 'pill-success' : 'pill-muted'}">${escapeHtml(it.enabled ? t('startupEnabled') : t('startupDisabled'))}</span>
            <label class="switch">
              <input type="checkbox" class="startup-toggle" data-idx="${idx}" ${it.enabled ? 'checked' : ''}>
              <span class="slider"></span>
            </label>
          </div>
        </div>
      `;
    });
    html += `</div>`;

    viewContainer.innerHTML = html;
    document.getElementById('btnRefreshStartup').addEventListener('click', loadStartup);
    viewContainer.querySelectorAll('.startup-toggle').forEach((sw) => {
      sw.addEventListener('change', async (e) => {
        const item = items[Number(e.target.dataset.idx)];
        const desired = e.target.checked;
        const res = await api.toggleStartup(item, desired);
        if (res.ok) {
          item.enabled = desired;
        } else {
          e.target.checked = !desired;
          showToast(res.error || 'Toggle failed', 'error');
        }
        render();
      });
    });
  }

  // ==================== HISTORY VIEW ====================
  async function loadHistory() {
    try {
      const [hist, stats] = await Promise.all([api.getHistory(), api.getQuarantineStats()]);
      state.history = hist;
      state.quarantineStats = stats;
      if (state.view === 'history') render();
    } catch (_) {}
  }

  function renderHistoryView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    const st = state.quarantineStats || { totalEverFreed: 0, activeBytes: 0, sessionCount: 0, activeFiles: 0 };

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('historyTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('historySub'))}</p>
        </div>
        ${st.activeBytes > 0 ? `<button class="btn btn-danger-ghost" id="btnPurgeAllQ">${escapeHtml(t('btnPurgeAll'))}</button>` : ''}
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">${escapeHtml(t('statTotalFreed'))}</div>
          <div class="stat-val">${escapeHtml(formatBytes(st.totalEverFreed))}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">${escapeHtml(t('statInQuarantine'))}</div>
          <div class="stat-val">${escapeHtml(formatBytes(st.activeBytes))}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">${escapeHtml(t('statSessions'))}</div>
          <div class="stat-val">${formatNumber(st.sessionCount)}</div>
        </div>
      </div>
    `;

    if (!state.history || state.history.length === 0) {
      html += `<div class="empty-box">${escapeHtml(t('historyEmpty'))}</div>`;
      viewContainer.innerHTML = html;
      return;
    }

    for (const s of state.history) {
      const label = state.lang === 'vi' ? s.label : (s.labelEn || s.label);
      const daysLeft = Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 86400000));
      const canRestore = !s.permanent && !s.purged && s.restorableCount > 0;
      const expanded = state.expandedSessions.has(s.id);

      let badge = '';
      if (s.permanent) badge = `<span class="pill pill-danger">${escapeHtml(t('badgePermanent'))}</span>`;
      else if (s.purged) badge = `<span class="pill pill-muted">${escapeHtml(t('badgePurged'))}</span>`;
      else if (s.restorableCount === 0) badge = `<span class="pill pill-success">${escapeHtml(t('badgeRestored'))}</span>`;
      else badge = `<span class="pill pill-info">${escapeHtml(t('daysLeftText', { days: daysLeft }))}</span>`;

      html += `
        <div class="card">
          <div class="list-row">
            <div class="row-left">
              <div class="row-info">
                <div class="row-title">${escapeHtml(label)} ${badge}</div>
                <div class="row-desc">${escapeHtml(formatDateTime(s.timestamp))} · ${formatNumber(s.cleanedCount)} ${escapeHtml(t('filesUnit'))} · ${escapeHtml(formatBytes(s.totalFreed))}</div>
              </div>
            </div>
            <div class="row-right">
              ${s.items && s.items.length > 0 ? `<button class="btn-link" data-toggle-session="${escapeHtml(s.id)}">${escapeHtml(expanded ? t('btnHideDetails') : t('btnShowDetails'))}</button>` : ''}
              ${canRestore ? `<button class="btn btn-primary btn-sm" data-restore-session="${escapeHtml(s.id)}">${escapeHtml(t('btnRestoreAll'))}</button>` : ''}
              ${canRestore ? `<button class="btn btn-danger-ghost btn-sm" data-purge-session="${escapeHtml(s.id)}">${escapeHtml(t('btnPurgeSession'))}</button>` : ''}
            </div>
          </div>
      `;

      if (expanded && s.items && s.items.length > 0) {
        html += `<div class="sub-file-list">`;
        for (const it of s.items) {
          html += `
            <div class="sub-file-item">
              <span class="sub-file-path" title="${escapeHtml(it.originalPath)}">${escapeHtml(it.originalPath)}</span>
              <span>${escapeHtml(formatBytes(it.size))}</span>
              ${!it.restored && !s.purged && !s.permanent
                ? `<button class="btn btn-secondary btn-sm" data-restore-item="${escapeHtml(s.id)}|${escapeHtml(it.id)}">${escapeHtml(t('btnRestoreOne'))}</button>`
                : `<span class="pill pill-success">${escapeHtml(t('badgeRestored'))}</span>`
              }
            </div>
          `;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }

    viewContainer.innerHTML = html;

    const purgeAllBtn = document.getElementById('btnPurgeAllQ');
    if (purgeAllBtn) {
      purgeAllBtn.addEventListener('click', async () => {
        await api.purgeAllQuarantine();
        showToast(t('badgePurged'), 'success');
        loadHistory();
      });
    }
    viewContainer.querySelectorAll('[data-toggle-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.toggleSession;
        if (state.expandedSessions.has(sid)) state.expandedSessions.delete(sid);
        else state.expandedSessions.add(sid);
        render();
      });
    });
    viewContainer.querySelectorAll('[data-restore-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await api.restoreSession(btn.dataset.restoreSession);
        if (res.ok) {
          showToast(`${t('badgeRestored')}: ${res.restoredCount} ${t('filesUnit')}`, 'success');
          loadHistory();
        } else {
          showToast(res.error || 'Restore failed', 'error');
        }
      });
    });
    viewContainer.querySelectorAll('[data-purge-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api.purgeSession(btn.dataset.purgeSession);
        loadHistory();
      });
    });
    viewContainer.querySelectorAll('[data-restore-item]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [sid, iid] = btn.dataset.restoreItem.split('|');
        const res = await api.restoreItem(sid, iid);
        if (res.ok) {
          showToast(t('badgeRestored'), 'success');
          loadHistory();
        } else {
          showToast(res.error || 'Restore failed', 'error');
        }
      });
    });
  }

  // ==================== SETTINGS VIEW ====================
  async function loadSettingsViewData() {
    try {
      const [st, sc] = await Promise.all([api.getSettings(), api.getScheduleStatus()]);
      state.settings = st;
      state.scheduleStatus = sc;
      if (state.view === 'settings') render();
    } catch (_) {}
  }

  function renderSettingsView() {
    cleanStickyBar.classList.add('hidden');
    viewContainer.classList.remove('has-footer');

    const st = state.settings;
    if (!st) return;

    const sc = st.schedule;
    const schedStatusLine = state.scheduleStatus && state.scheduleStatus.registered
      ? t('scheduleStatusActive', { next: state.scheduleStatus.nextRun || '-' })
      : t('scheduleStatusOff');

    let html = `
      <div class="view-header">
        <div>
          <h1 class="view-title">${escapeHtml(t('settingsTitle'))}</h1>
          <p class="view-sub">${escapeHtml(t('settingsSub'))}</p>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><span>${escapeHtml(t('secGeneral'))}</span></div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblLanguage'))}</span>
          <select class="select" id="selLang">
            <option value="vi" ${st.lang === 'vi' ? 'selected' : ''}>Tiếng Việt</option>
            <option value="en" ${st.lang === 'en' ? 'selected' : ''}>English</option>
          </select>
        </div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblTheme'))}</span>
          <select class="select" id="selTheme">
            <option value="light" ${st.theme === 'light' ? 'selected' : ''}>${escapeHtml(t('themeLight'))}</option>
            <option value="dark" ${st.theme === 'dark' ? 'selected' : ''}>${escapeHtml(t('themeDark'))}</option>
          </select>
        </div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblRetention'))}</span>
          <select class="select" id="selRetention">
            ${[3, 7, 14, 30].map((d) => `<option value="${d}" ${st.quarantineDays === d ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
        </div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblTray'))}</span>
          <label class="switch">
            <input type="checkbox" id="chkTray" ${st.minimizeToTray ? 'checked' : ''}>
            <span class="slider"></span>
          </label>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('secSchedule'))}</span>
          <span class="pill ${sc.enabled ? 'pill-success' : 'pill-muted'}">${escapeHtml(sc.enabled ? t('startupEnabled') : t('startupDisabled'))}</span>
        </div>
        <div class="setting-row">
          <div>
            <div>${escapeHtml(t('lblScheduleEnable'))}</div>
            <div class="row-desc">${escapeHtml(schedStatusLine)}</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="chkSchedEnable" ${sc.enabled ? 'checked' : ''}>
            <span class="slider"></span>
          </label>
        </div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblScheduleFreq'))}</span>
          <select class="select" id="selSchedFreq">
            <option value="daily" ${sc.frequency === 'daily' ? 'selected' : ''}>${escapeHtml(t('freqDaily'))}</option>
            <option value="weekly" ${sc.frequency === 'weekly' ? 'selected' : ''}>${escapeHtml(t('freqWeekly'))}</option>
            <option value="monthly" ${sc.frequency === 'monthly' ? 'selected' : ''}>${escapeHtml(t('freqMonthly'))}</option>
          </select>
        </div>
        <div class="setting-row">
          <span>${escapeHtml(t('lblScheduleTime'))}</span>
          <input class="input" type="time" id="inpSchedTime" value="${escapeHtml(sc.time)}" style="width:140px;">
        </div>
        ${sc.frequency === 'weekly' ? `
          <div class="setting-row">
            <span>${escapeHtml(t('lblScheduleDay'))}</span>
            <select class="select" id="selSchedDow">
              ${['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map((d) => `<option value="${d}" ${sc.dayOfWeek === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </div>
        ` : ''}
        ${sc.frequency === 'monthly' ? `
          <div class="setting-row">
            <span>${escapeHtml(t('lblScheduleDay'))} (1-28)</span>
            <input class="input" type="number" min="1" max="28" id="inpSchedDom" value="${sc.dayOfMonth}" style="width:100px;">
          </div>
        ` : ''}
        <div class="setting-row">
          <span></span>
          <button class="btn btn-primary" id="btnSaveSchedule">${escapeHtml(t('btnSaveSchedule'))}</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span>${escapeHtml(t('secExclusions'))}</span>
          <button class="btn btn-secondary btn-sm" id="btnAddExclusion">${escapeHtml(t('btnAddExclusion'))}</button>
        </div>
        <div class="list-row" style="background:var(--bg-app);">
          <span class="row-desc">${escapeHtml(t('exclusionsHint'))}</span>
        </div>
    `;

    if (!st.exclusions || st.exclusions.length === 0) {
      html += `<div class="list-row"><span class="row-desc">-</span></div>`;
    } else {
      st.exclusions.forEach((ex, idx) => {
        html += `
          <div class="list-row">
            <span class="path-code">${escapeHtml(ex)}</span>
            <button class="btn btn-danger-ghost btn-sm" data-rm-ex="${idx}">${escapeHtml(t('btnRemove'))}</button>
          </div>
        `;
      });
    }
    html += `</div>`;

    viewContainer.innerHTML = html;

    async function savePatch(patch) {
      const res = await api.saveSettings(patch);
      state.settings = res.settings;
      state.lang = res.settings.lang;
      state.theme = res.settings.theme;
      applyStaticI18n();
      if (patch.schedule) {
        state.scheduleStatus = await api.getScheduleStatus();
        if (res.scheduleResult && !res.scheduleResult.ok) {
          showToast(res.scheduleResult.error || 'Failed to register Windows Task', 'error');
        } else {
          showToast(t('settingsSavedToast'), 'success');
        }
      } else {
        showToast(t('settingsSavedToast'), 'success');
      }
      render();
    }

    document.getElementById('selLang').addEventListener('change', (e) => savePatch({ lang: e.target.value }));
    document.getElementById('selTheme').addEventListener('change', (e) => savePatch({ theme: e.target.value }));
    document.getElementById('selRetention').addEventListener('change', (e) => savePatch({ quarantineDays: Number(e.target.value) }));
    document.getElementById('chkTray').addEventListener('change', (e) => savePatch({ minimizeToTray: e.target.checked }));

    document.getElementById('selSchedFreq').addEventListener('change', (e) => {
      state.settings.schedule.frequency = e.target.value;
      render();
    });

    document.getElementById('btnSaveSchedule').addEventListener('click', () => {
      const dowEl = document.getElementById('selSchedDow');
      const domEl = document.getElementById('inpSchedDom');
      const nextSched = {
        ...state.settings.schedule,
        enabled: document.getElementById('chkSchedEnable').checked,
        frequency: document.getElementById('selSchedFreq').value,
        time: document.getElementById('inpSchedTime').value || '09:00',
        dayOfWeek: dowEl ? dowEl.value : state.settings.schedule.dayOfWeek,
        dayOfMonth: domEl ? Number(domEl.value) : state.settings.schedule.dayOfMonth
      };
      savePatch({ schedule: nextSched });
    });

    document.getElementById('btnAddExclusion').addEventListener('click', async () => {
      const picked = await api.pickFolder();
      if (picked) {
        const next = [...(state.settings.exclusions || []), picked];
        savePatch({ exclusions: next });
      }
    });

    viewContainer.querySelectorAll('[data-rm-ex]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rmEx);
        const next = (state.settings.exclusions || []).filter((_, i) => i !== idx);
        savePatch({ exclusions: next });
      });
    });
  }

  // ==================== MASTER RENDER ====================
  function render() {
    applyStaticI18n();
    switch (state.view) {
      case 'clean': renderCleanView(); break;
      case 'disk': renderDiskView(); break;
      case 'uninstall': renderUninstallView(); break;
      case 'registry': renderRegistryView(); break;
      case 'updates': renderUpdatesView(); break;
      case 'startup': renderStartupView(); break;
      case 'history': renderHistoryView(); break;
      case 'settings': renderSettingsView(); break;
      default: renderCleanView();
    }
  }

  // ==================== GLOBAL EVENTS & BOOTSTRAP ====================
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  btnRunClean.addEventListener('click', runCleanAction);
  btnAdmin.addEventListener('click', async () => {
    if (state.sysInfo && state.sysInfo.isAdmin) return;
    const res = await api.relaunchAsAdmin();
    if (!res.ok) {
      showToast(res.error || 'Elevation cancelled', 'error');
    }
  });

  api.onProgress('clean:progress', (p) => {
    if (p && p.nameVi) {
      const label = state.lang === 'vi' ? p.nameVi : p.nameEn;
      state.cleanProgressText = `${t('btnScanning')} (${p.current}/${p.total}): ${label}`;
      const banner = viewContainer.querySelector('.progress-banner span');
      if (banner && state.view === 'clean') {
        banner.textContent = state.cleanProgressText;
      }
    }
  });

  api.onProgress('disk:progress', (p) => {
    if (p && state.diskScanning) {
      state.diskProgressText = t('diskScanning', {
        count: formatNumber(p.scannedFiles),
        size: formatBytes(p.scannedBytes)
      });
      const banner = viewContainer.querySelector('.progress-banner span');
      if (banner && state.view === 'disk') {
        banner.textContent = state.diskProgressText;
      }
    }
  });

  api.onProgress('duplicates:progress', (p) => {
    if (!p || !state.dupScanning) return;
    state.dupProgressText = p.phase === 'walk'
      ? t('dupScanningWalk', { count: formatNumber(p.scannedFiles) })
      : t('dupScanningHash', { done: formatNumber(p.done), total: formatNumber(p.total) });
    const banner = viewContainer.querySelector('.progress-banner span');
    if (banner && state.view === 'disk') {
      banner.textContent = state.dupProgressText;
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (state.view === 'disk' && state.diskSubTab === 'storage' && state.diskResult) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const canvas = document.getElementById('treemapCanvas');
        if (canvas) {
          window.SquarifiedTreemap.render(canvas, state.diskResult.children, formatBytes, (fp) => scanDiskTarget(fp, false));
        }
      }, 120);
    }
  });

  async function init() {
    const [sysInfo, settings] = await Promise.all([api.getSystemInfo(), api.getSettings()]);
    state.sysInfo = sysInfo;
    state.settings = settings;
    state.lang = settings.lang || 'vi';
    state.theme = settings.theme || 'light';
    render();
    // Auto-run safe read-only junk scan on first launch (just like the reference app)
    startCleanScan();
  }

  init();
})();
