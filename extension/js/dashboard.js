/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.2-beta
 */

(function () {
  'use strict';

  const STORAGE_KEYS = {
    SITES: 'sites',
    THEME_MODE: 'themeMode',
    ACCENT_COLOR: 'accentColor',
    NOTIFY_OFFLINE: 'notifyOffline',
    NOTIFY_UPDATES: 'notifyUpdates'
  };

  let allSites = [];
  let activeFilter = 'all';
  let searchQuery = '';
  let currentEditingSiteId = null;
  let activeView = 'sites'; // 'sites' | 'detail' | 'settings'

  // DOM References
  const els = {};

  function t(key, substitutions, fallback) {
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
        const msg = chrome.i18n.getMessage(key, substitutions);
        if (msg) return msg;
      }
    } catch (_) {
      // Fallback verwenden
    }
    return fallback !== undefined ? fallback : key;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(num) / Math.log(1024)));
    const val = num / Math.pow(1024, idx);
    return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function formatJobProgressText(job) {
    if (!job) return '';
    if (job.status === 'error') {
      return `Fehler: ${job.error || 'Backup fehlgeschlagen'}`;
    }
    if (job.status === 'done') {
      const sizeStr = job.totalBytes > 0 ? ` (${formatBytes(job.totalBytes)})` : '';
      return `Backup abgeschlossen${sizeStr} – Download gestartet.`;
    }

    switch (job.phase) {
      case 'dumping':
        return `Datenbank-Dump wird erstellt… (${job.percent || 35}%)`;
      case 'scanning':
        return `Dateiliste unter wp-content wird erfasst… (${job.percent || 5}%)`;
      case 'archiving':
        return `ZIP wird gepackt: ${job.processed || 0} / ${job.total || '?'} Dateien (${job.percent || 10}%)…`;
      case 'downloading': {
        const loaded = formatBytes(job.loadedBytes || 0);
        const total = job.totalBytes > 0 ? ` / ${formatBytes(job.totalBytes)}` : '';
        return `Download läuft: ${loaded}${total} (${job.percent || 90}%)…`;
      }
      default:
        return `Backup läuft… (${job.percent || 0}%)`;
    }
  }

  function cacheElements() {
    els.categoryNav = document.getElementById('db-category-nav');
    els.sitesView = document.getElementById('db-sites-view');
    els.detailView = document.getElementById('db-detail-view');
    els.settingsView = document.getElementById('db-settings-view');

    els.themeToggle = document.getElementById('db-theme-toggle');
    els.planBadge = document.getElementById('db-plan-badge');

    els.searchInput = document.getElementById('db-search');
    els.checkAllBtn = document.getElementById('db-check-all');
    els.addBtn = document.getElementById('db-add-btn');
    els.stats = document.getElementById('db-stats');
    els.grid = document.getElementById('db-grid');
    els.exportBtn = document.getElementById('db-export-btn');
    els.importInput = document.getElementById('db-import-input');

    // Detail View
    els.detailBack = document.getElementById('db-detail-back');
    els.detailTopbarActions = document.getElementById('detail-topbar-actions');
    els.modalTitle = document.getElementById('modal-title');
    els.modalLiveDetails = document.getElementById('modal-live-details');
    els.modalBackupSection = document.getElementById('modal-backup-section');
    els.btnBackupDb = document.getElementById('modal-btn-backup-db');
    els.btnBackupFiles = document.getElementById('modal-btn-backup-files');
    els.backupStatus = document.getElementById('modal-backup-status');

    // Site Form
    els.siteForm = document.getElementById('site-form');
    els.fieldId = document.getElementById('field-id');
    els.fieldName = document.getElementById('field-name');
    els.fieldCategory = document.getElementById('field-category');
    els.fieldUrl = document.getElementById('field-url');
    els.fieldUsername = document.getElementById('field-username');
    els.fieldAppPassword = document.getElementById('field-app-password');
    els.fieldNotes = document.getElementById('field-notes');
    els.deleteBtn = document.getElementById('modal-delete-btn');
    els.checkBtn = document.getElementById('modal-check-btn');

    // Settings
    els.settingsLicenseStatus = document.getElementById('settings-license-status');
    els.settingLicenseKey = document.getElementById('setting-license-key');
    els.btnActivateLicense = document.getElementById('btn-activate-license');
    els.btnRevalidateLicense = document.getElementById('btn-revalidate-license');
    els.btnDeactivateLicense = document.getElementById('btn-deactivate-license');
    els.settingsThemeGroup = document.getElementById('settings-theme-group');
    els.settingsAccentGrid = document.getElementById('settings-accent-grid');
    els.settingNotifyOffline = document.getElementById('setting-notify-offline');
    els.settingNotifyUpdates = document.getElementById('setting-notify-updates');
    els.btnTestNotification = document.getElementById('btn-test-notification');
  }

  /**
   * Erzeugt bei Bedarf die globale Topbar-Status-Pill für laufende Backups
   * und aktualisiert sie bei jedem Fortschrittsschritt.
   */
  function ensureTopbarBackupPill() {
    let pill = document.getElementById('owpd-topbar-backup-pill');
    if (pill) return pill;

    const anchor = els.stats || els.checkAllBtn || els.addBtn;
    if (!anchor || !anchor.parentElement) return null;

    pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'owpd-topbar-backup-pill';
    pill.className = 'owpd-btn owpd-btn--sm';
    pill.style.display = 'none';
    pill.style.alignItems = 'center';
    pill.style.gap = '0.6rem';
    pill.style.maxWidth = '32rem';
    pill.style.overflow = 'hidden';
    pill.style.textOverflow = 'ellipsis';
    pill.style.whiteSpace = 'nowrap';
    pill.style.cursor = 'pointer';
    pill.style.borderColor = 'var(--accent, var(--primary, #ff5500))';
    pill.title = 'Klicken, um zur Site-Detailansicht zu wechseln';

    pill.addEventListener('click', () => {
      const targetSiteId = pill.dataset.siteId;
      if (targetSiteId) {
        openSiteDetail(targetSiteId);
      }
    });

    anchor.parentElement.insertBefore(pill, anchor);
    return pill;
  }

  function renderGlobalBackupPill(allJobs) {
    const pill = ensureTopbarBackupPill();
    if (!pill) return;

    const jobs = Array.isArray(allJobs)
      ? allJobs
      : (window.OWPDBackup ? window.OWPDBackup.getActiveJobs() : []);

    if (!jobs.length) {
      pill.style.display = 'none';
      pill.dataset.siteId = '';
      return;
    }

    // Priorisiere aktiv laufende Jobs gegenüber kürzlich beendeten
    const runningJobs = jobs.filter((j) => j.status === 'running');
    const primary = runningJobs[0] || jobs[jobs.length - 1];
    const typeLabel = primary.type === 'db' ? 'DB' : 'ZIP';

    pill.dataset.siteId = primary.siteId;
    pill.style.display = 'inline-flex';

    if (primary.status === 'running') {
      const extraCount = runningJobs.length > 1 ? ` (+${runningJobs.length - 1})` : '';
      pill.style.borderColor = 'var(--accent, var(--primary, #ff5500))';
      pill.style.color = '';
      pill.innerHTML = `<span style="display:inline-block;width:0.7rem;height:0.7rem;border-radius:50%;background:var(--accent, #ff5500);flex-shrink:0;"></span>` +
        `<span>Backup (${typeLabel}): <strong>${escapeHtml(primary.siteName)}</strong> · ${primary.percent || 0}%${extraCount}</span>`;
    } else if (primary.status === 'done') {
      pill.style.borderColor = 'var(--success, #24a148)';
      pill.style.color = 'var(--success, #24a148)';
      pill.innerHTML = `<span>✓ Backup (${typeLabel}) fertig: <strong>${escapeHtml(primary.siteName)}</strong></span>`;
    } else {
      pill.style.borderColor = 'var(--danger, #da1e28)';
      pill.style.color = 'var(--danger, #da1e28)';
      pill.innerHTML = `<span>✕ Backup (${typeLabel}) fehlgeschlagen: <strong>${escapeHtml(primary.siteName)}</strong></span>`;
    }
  }

  /**
   * Synchronisiert Buttons & Statusanzeige in #db-detail-view mit einem laufenden
   * oder gerade abgeschlossenen Backup-Job dieser Site.
   */
  function syncDetailBackupUI(siteId) {
    if (!els.backupStatus || !els.btnBackupDb || !els.btnBackupFiles) return;

    const job = window.OWPDBackup && siteId ? window.OWPDBackup.getJob(siteId) : null;
    const hasPro = window.OWPDLicense ? window.OWPDLicense.hasPro() : false;

    if (!job) {
      els.btnBackupDb.disabled = !hasPro;
      els.btnBackupFiles.disabled = !hasPro;
      els.backupStatus.textContent = '';
      els.backupStatus.style.color = '';
      return;
    }

    const isRunning = job.status === 'running';
    els.btnBackupDb.disabled = isRunning || !hasPro;
    els.btnBackupFiles.disabled = isRunning || !hasPro;

    els.backupStatus.textContent = formatJobProgressText(job);
    if (job.status === 'error') {
      els.backupStatus.style.color = 'var(--danger, #da1e28)';
    } else if (job.status === 'done') {
      els.backupStatus.style.color = 'var(--success, #24a148)';
    } else {
      els.backupStatus.style.color = 'var(--text-secondary, inherit)';
    }
  }

  function switchView(viewName) {
    activeView = viewName;
    if (els.sitesView) els.sitesView.hidden = viewName !== 'sites';
    if (els.detailView) els.detailView.hidden = viewName !== 'detail';
    if (els.settingsView) els.settingsView.hidden = viewName !== 'settings';

    if (els.categoryNav) {
      els.categoryNav.querySelectorAll('.db-nav__item').forEach((item) => {
        const filter = item.dataset.filter;
        const isActive =
          (viewName === 'settings' && filter === '__settings__') ||
          (viewName === 'sites' && filter === activeFilter);
        item.classList.toggle('is-active', isActive);
      });
    }
  }

  function getTotalUpdatesCount(site) {
    const core = site.coreUpdate ? 1 : 0;
    const plugins = Number(site.pluginsCount) || 0;
    const themes = Number(site.themesCount) || 0;
    const translations = Number(site.translationsCount) || 0;
    return core + plugins + themes + translations;
  }

  function renderCategoryNav() {
    if (!els.categoryNav) return;

    const categories = new Map();
    allSites.forEach((site) => {
      const cat = (site.category || '').trim();
      if (cat) {
        categories.set(cat, (categories.get(cat) || 0) + 1);
      }
    });

    const updatesTotal = allSites.filter((s) => getTotalUpdatesCount(s) > 0).length;
    const offlineTotal = allSites.filter((s) => s.status === 'offline' || s.status === 'error' || s.status === 'auth_error').length;

    let html = `
      <button type="button" class="db-nav__item ${activeView === 'sites' && activeFilter === 'all' ? 'is-active' : ''}" data-filter="all">
        <span>Alle Instanzen</span>
        <span class="db-nav__count">${allSites.length}</span>
      </button>
      <button type="button" class="db-nav__item ${activeView === 'sites' && activeFilter === '__updates__' ? 'is-active' : ''}" data-filter="__updates__">
        <span>Updates verfügbar</span>
        <span class="db-nav__count">${updatesTotal}</span>
      </button>
      <button type="button" class="db-nav__item ${activeView === 'sites' && activeFilter === '__issues__' ? 'is-active' : ''}" data-filter="__issues__">
        <span>Offline / Fehler</span>
        <span class="db-nav__count">${offlineTotal}</span>
      </button>
    `;

    if (categories.size > 0) {
      html += `<div class="db-nav__divider" style="margin: 0.8rem 0; border-top: 1px solid var(--border-color);"></div>`;
      Array.from(categories.keys())
        .sort((a, b) => a.localeCompare(b))
        .forEach((cat) => {
          const isActive = activeView === 'sites' && activeFilter === cat;
          html += `
            <button type="button" class="db-nav__item ${isActive ? 'is-active' : ''}" data-filter="${escapeHtml(cat)}">
              <span>${escapeHtml(cat)}</span>
              <span class="db-nav__count">${categories.get(cat)}</span>
            </button>
          `;
        });
    }

    html += `
      <div class="db-nav__divider" style="margin: 0.8rem 0; border-top: 1px solid var(--border-color);"></div>
      <button type="button" class="db-nav__item ${activeView === 'settings' ? 'is-active' : ''}" data-filter="__settings__">
        <span>Settings & Lizenz</span>
      </button>
    `;

    els.categoryNav.innerHTML = html;
  }

  function getFilteredSites() {
    return allSites.filter((site) => {
      if (activeFilter === '__updates__' && getTotalUpdatesCount(site) === 0) {
        return false;
      }
      if (activeFilter === '__issues__' && !['offline', 'error', 'auth_error'].includes(site.status)) {
        return false;
      }
      if (
        activeFilter !== 'all' &&
        activeFilter !== '__updates__' &&
        activeFilter !== '__issues__' &&
        (site.category || '').trim() !== activeFilter
      ) {
        return false;
      }

      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const hay = `${site.name || ''} ${site.url || ''} ${site.category || ''} ${site.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }

  function renderStats() {
    if (!els.stats) return;
    const onlineCount = allSites.filter((s) => s.status === 'online').length;
    const updatesCount = allSites.reduce((acc, s) => acc + getTotalUpdatesCount(s), 0);
    els.stats.textContent = `${onlineCount}/${allSites.length} Online · ${updatesCount} Updates`;
  }

  function renderStatusBadge(site) {
    const status = site.status || 'neutral';
    const labels = {
      online: 'Online',
      offline: 'Offline',
      auth_error: 'Auth-Fehler',
      error: 'Fehler',
      neutral: 'Ungeprüft'
    };
    const cls = ['online', 'offline', 'auth_error'].includes(status)
      ? `owpd-badge--${status}`
      : status === 'error'
        ? 'owpd-badge--offline'
        : 'owpd-badge--neutral';

    return `<span class="owpd-badge ${cls}">${labels[status] || status}</span>`;
  }

  function renderGrid() {
    if (!els.grid) return;

    renderStats();
    const filtered = getFilteredSites();

    if (filtered.length === 0) {
      els.grid.innerHTML = `
        <div class="db-empty-state" style="grid-column: 1 / -1; padding: 3.2rem; text-align: center; border: 1px dashed var(--border-color); border-radius: 0.8rem;">
          <p style="margin-bottom: 1.2rem; color: var(--text-secondary);">Keine WordPress-Instanzen für diesen Filter gefunden.</p>
          <button type="button" class="owpd-btn owpd-btn--primary" id="db-empty-add-btn">+ Instanz hinzufügen</button>
        </div>
      `;
      const emptyAdd = document.getElementById('db-empty-add-btn');
      if (emptyAdd) {
        emptyAdd.addEventListener('click', () => openNewSiteDetail());
      }
      return;
    }

    els.grid.innerHTML = filtered
      .map((site) => {
        const totalUpdates = getTotalUpdatesCount(site);
        const wpMeta = site.wpVersion ? `WP ${escapeHtml(site.wpVersion)}` : 'WP –';
        const phpMeta = site.phpVersion ? `PHP ${escapeHtml(site.phpVersion)}` : 'PHP –';
        const updateBadge =
          totalUpdates > 0
            ? `<span class="owpd-badge owpd-badge--updates">${totalUpdates} Update${totalUpdates === 1 ? '' : 's'}</span>`
            : `<span class="owpd-badge owpd-badge--online">Up to date</span>`;

        const canLogin = Boolean(site.username && site.appPassword);

        return `
          <article class="db-card owpd-master-card" data-site-id="${escapeHtml(site.id)}">
            <div class="owpd-master-card__top">
              <div>
                <h3 class="owpd-master-card__name">${escapeHtml(site.name || site.url)}</h3>
                <a class="owpd-master-card__url" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.url.replace(/^https?:\/\//, ''))}</a>
              </div>
              ${renderStatusBadge(site)}
            </div>
            <div class="owpd-master-card__meta">
              <span>${wpMeta}</span>
              <span>${phpMeta}</span>
              ${updateBadge}
            </div>
            <div class="owpd-master-card__actions">
              <button
                type="button"
                class="owpd-btn owpd-btn--sm owpd-btn--login"
                data-action="autologin"
                data-id="${escapeHtml(site.id)}"
                ${canLogin ? '' : 'disabled title="WP Benutzername & Application Password hinterlegen"'}
              >1-Click Login</button>
              <button
                type="button"
                class="owpd-btn owpd-btn--sm"
                data-open-details="${escapeHtml(site.id)}"
              >Details →</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderLiveDetails(site) {
    if (!els.modalLiveDetails) return;

    if (!site) {
      els.modalLiveDetails.innerHTML = '';
      return;
    }

    const items = [];
    if (site.coreUpdate) {
      items.push(`<li><strong>WordPress Core:</strong> Update auf ${escapeHtml(site.newWpVersion || 'neue Version')} verfügbar</li>`);
    }
    (site.pluginsUpdates || []).forEach((p) => {
      items.push(`<li><strong>Plugin:</strong> ${escapeHtml(p.name)} (${escapeHtml(p.version)} → ${escapeHtml(p.new_version)})</li>`);
    });
    (site.themesUpdates || []).forEach((th) => {
      items.push(`<li><strong>Theme:</strong> ${escapeHtml(th.name)} (${escapeHtml(th.version)} → ${escapeHtml(th.new_version)})</li>`);
    });
    if ((site.translationsCount || 0) > 0) {
      items.push(`<li><strong>Übersetzungen:</strong> ${site.translationsCount} Paket(e) ausstehend</li>`);
    }

    const lastCheckedText = site.lastChecked
      ? new Date(site.lastChecked).toLocaleString()
      : 'Noch nie geprüft';

    els.modalLiveDetails.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:1.2rem;align-items:center;margin-bottom:1rem;">
        ${renderStatusBadge(site)}
        <span><strong>WP:</strong> ${escapeHtml(site.wpVersion || '–')}</span>
        <span><strong>PHP:</strong> ${escapeHtml(site.phpVersion || '–')}</span>
        ${site.bricksActive ? `<span><strong>Bricks:</strong> ${escapeHtml(site.bricksVersion || 'Aktiv')}</span>` : ''}
        <span style="color:var(--text-secondary);font-size:1.2rem;">Geprüft: ${escapeHtml(lastCheckedText)}</span>
      </div>
      ${
        items.length > 0
          ? `<ul style="margin:0.8rem 0 0 1.6rem;padding:0;">${items.join('')}</ul>`
          : `<p style="margin:0;color:var(--text-secondary);">Keine ausstehenden Updates bekannt.</p>`
      }
    `;
  }

  function openNewSiteDetail() {
    currentEditingSiteId = null;
    if (els.modalTitle) els.modalTitle.textContent = 'Neue WordPress-Instanz';
    if (els.fieldId) els.fieldId.value = '';
    if (els.fieldName) els.fieldName.value = '';
    if (els.fieldCategory) els.fieldCategory.value = '';
    if (els.fieldUrl) els.fieldUrl.value = '';
    if (els.fieldUsername) els.fieldUsername.value = '';
    if (els.fieldAppPassword) els.fieldAppPassword.value = '';
    if (els.fieldNotes) els.fieldNotes.value = '';

    if (els.deleteBtn) els.deleteBtn.hidden = true;
    if (els.checkBtn) els.checkBtn.hidden = true;
    if (els.modalBackupSection) els.modalBackupSection.hidden = true;
    renderLiveDetails(null);

    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    switchView('detail');
  }

  function openSiteDetail(siteId) {
    const site = allSites.find((s) => s.id === siteId);
    if (!site) {
      switchView('sites');
      return;
    }

    currentEditingSiteId = site.id;
    if (els.modalTitle) els.modalTitle.textContent = site.name || site.url;
    if (els.fieldId) els.fieldId.value = site.id;
    if (els.fieldName) els.fieldName.value = site.name || '';
    if (els.fieldCategory) els.fieldCategory.value = site.category || '';
    if (els.fieldUrl) els.fieldUrl.value = site.url || '';
    if (els.fieldUsername) els.fieldUsername.value = site.username || '';
    if (els.fieldAppPassword) els.fieldAppPassword.value = site.appPassword || '';
    if (els.fieldNotes) els.fieldNotes.value = site.notes || '';

    if (els.deleteBtn) els.deleteBtn.hidden = false;
    if (els.checkBtn) els.checkBtn.hidden = false;
    if (els.modalBackupSection) {
      els.modalBackupSection.hidden = !(site.username && site.appPassword);
    }

    renderLiveDetails(site);
    syncDetailBackupUI(site.id);

    const targetHash = `#site=${encodeURIComponent(site.id)}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', targetHash);
    }

    switchView('detail');
  }

  function closeSiteDetail() {
    currentEditingSiteId = null;
    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    switchView('sites');
    renderCategoryNav();
    renderGrid();
  }

  async function saveSitesToStorage() {
    await chrome.storage.local.set({ [STORAGE_KEYS.SITES]: allSites });
  }

  async function handleFormSubmit(e) {
    e.preventDefault();

    const rawUrl = (els.fieldUrl?.value || '').trim().replace(/\/+$/, '');
    if (!rawUrl) return;

    const now = Date.now();
    const isEdit = Boolean(currentEditingSiteId);

    if (!isEdit && window.OWPDLicense && !window.OWPDLicense.canAddSite(allSites.length)) {
      alert(`Dein aktueller Tarif erlaubt maximal ${window.OWPDLicense.getMaxSites()} WordPress-Instanzen. Bitte upgrade in den Settings auf Pro oder Ultimate.`);
      return;
    }

    if (isEdit) {
      const idx = allSites.findIndex((s) => s.id === currentEditingSiteId);
      if (idx !== -1) {
        allSites[idx] = {
          ...allSites[idx],
          name: (els.fieldName?.value || '').trim() || rawUrl.replace(/^https?:\/\//, ''),
          category: (els.fieldCategory?.value || '').trim(),
          url: rawUrl,
          username: (els.fieldUsername?.value || '').trim(),
          appPassword: (els.fieldAppPassword?.value || '').trim(),
          notes: (els.fieldNotes?.value || '').trim(),
          updatedAt: now
        };
      }
    } else {
      const newSite = {
        id: 'site-' + Math.random().toString(36).slice(2, 10),
        name: (els.fieldName?.value || '').trim() || rawUrl.replace(/^https?:\/\//, ''),
        category: (els.fieldCategory?.value || '').trim(),
        url: rawUrl,
        username: (els.fieldUsername?.value || '').trim(),
        appPassword: (els.fieldAppPassword?.value || '').trim(),
        notes: (els.fieldNotes?.value || '').trim(),
        status: 'neutral',
        httpCode: 0,
        companionActive: false,
        wpVersion: '',
        phpVersion: '',
        coreUpdate: false,
        newWpVersion: '',
        pluginsCount: 0,
        pluginsUpdates: [],
        themesCount: 0,
        themesUpdates: [],
        translationsCount: 0,
        translationsUpdates: [],
        bricksActive: false,
        bricksVersion: '',
        createdAt: now,
        updatedAt: now,
        lastChecked: 0
      };
      allSites.push(newSite);
      currentEditingSiteId = newSite.id;
    }

    await saveSitesToStorage();
    renderCategoryNav();
    renderGrid();

    if (currentEditingSiteId) {
      openSiteDetail(currentEditingSiteId);
      chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: currentEditingSiteId }, () => {
        void chrome.runtime.lastError;
      });
    }
  }

  async function handleDeleteSite() {
    if (!currentEditingSiteId) return;
    if (window.OWPDBackup && window.OWPDBackup.isSiteRunning(currentEditingSiteId)) {
      alert('Für diese Site läuft gerade noch ein Backup. Bitte warte, bis der Download abgeschlossen ist.');
      return;
    }
    if (!confirm('Diese WordPress-Instanz wirklich aus OWPD entfernen?')) return;

    allSites = allSites.filter((s) => s.id !== currentEditingSiteId);
    await saveSitesToStorage();
    closeSiteDetail();
  }

  async function triggerBackup(type) {
    if (!currentEditingSiteId || !window.OWPDBackup) return;
    const site = allSites.find((s) => s.id === currentEditingSiteId);
    if (!site) return;

    if (window.OWPDLicense && !window.OWPDLicense.hasPro()) {
      if (els.backupStatus) {
        els.backupStatus.style.color = 'var(--danger, #da1e28)';
        els.backupStatus.textContent = 'Backups sind ein Pro/Ultimate-Feature. Bitte aktiviere deine Lizenz in den Settings.';
      }
      return;
    }

    if (window.OWPDBackup.isSiteRunning(site.id)) {
      return;
    }

    try {
      if (type === 'db') {
        await window.OWPDBackup.runDatabaseBackup(site);
      } else {
        await window.OWPDBackup.runFilesBackup(site);
      }
    } catch (err) {
      // Fehlerzustand wird bereits über den globalen Job-Subscriber in syncDetailBackupUI angezeigt
      console.error('[OWPD Dashboard] Backup error:', err);
    }
  }

  function renderPlanUI() {
    if (!window.OWPDLicense) return;
    const state = window.OWPDLicense.getState();

    if (els.planBadge) {
      els.planBadge.textContent = state.plan_label || state.plan.toUpperCase();
      els.planBadge.dataset.plan = state.plan;
    }

    if (els.settingsLicenseStatus) {
      const maxLabel = state.max_sites >= 9999 ? 'Unbegrenzt' : `${state.max_sites} Instanzen`;
      const devicesLabel = state.max_activations ? ` · ${state.used_activations || 0}/${state.max_activations} Geräte` : '';
      els.settingsLicenseStatus.innerHTML = `
        <strong>Aktiver Tarif:</strong> ${escapeHtml(state.plan_label || state.plan)} (${maxLabel}${devicesLabel})
      `;
    }

    if (els.settingLicenseKey && state.license_key && !els.settingLicenseKey.value) {
      els.settingLicenseKey.value = state.license_key;
    }

    if (currentEditingSiteId) {
      syncDetailBackupUI(currentEditingSiteId);
    }
  }

  async function initSettingsUI() {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.THEME_MODE,
      STORAGE_KEYS.ACCENT_COLOR,
      STORAGE_KEYS.NOTIFY_OFFLINE,
      STORAGE_KEYS.NOTIFY_UPDATES
    ]);

    const themeMode = stored[STORAGE_KEYS.THEME_MODE] || 'system';
    const accentColor = stored[STORAGE_KEYS.ACCENT_COLOR] || 'carbon-orange';

    if (window.applyThemeAndAccent) {
      window.applyThemeAndAccent(themeMode, accentColor);
    }

    if (els.settingsThemeGroup) {
      els.settingsThemeGroup.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.themeChoice === themeMode);
      });
    }

    if (els.settingsAccentGrid) {
      els.settingsAccentGrid.querySelectorAll('[data-accent]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.accent === accentColor);
      });
    }

    if (els.settingNotifyOffline) {
      els.settingNotifyOffline.checked = stored[STORAGE_KEYS.NOTIFY_OFFLINE] !== false;
    }
    if (els.settingNotifyUpdates) {
      els.settingNotifyUpdates.checked = stored[STORAGE_KEYS.NOTIFY_UPDATES] !== false;
    }
  }

  function bindEvents() {
    // Globaler Backup-Job-Subscriber (hält Topbar-Pill & Detail-View jederzeit synchron)
    if (window.OWPDBackup && typeof window.OWPDBackup.subscribe === 'function') {
      window.OWPDBackup.subscribe((changedJob, allJobs) => {
        renderGlobalBackupPill(allJobs);
        if (currentEditingSiteId && (!changedJob || changedJob.siteId === currentEditingSiteId)) {
          syncDetailBackupUI(currentEditingSiteId);
        }
      });
    }

    // Sidebar Navigation
    if (els.categoryNav) {
      els.categoryNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.db-nav__item');
        if (!btn) return;
        const filter = btn.dataset.filter;

        if (filter === '__settings__') {
          currentEditingSiteId = null;
          switchView('settings');
          return;
        }

        activeFilter = filter || 'all';
        currentEditingSiteId = null;
        switchView('sites');
        renderCategoryNav();
        renderGrid();
      });
    }

    // Suche
    if (els.searchInput) {
      els.searchInput.addEventListener('input', () => {
        searchQuery = els.searchInput.value.trim();
        renderGrid();
      });
    }

    // Alle prüfen
    if (els.checkAllBtn) {
      els.checkAllBtn.addEventListener('click', () => {
        els.checkAllBtn.disabled = true;
        chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' }, () => {
          void chrome.runtime.lastError;
          els.checkAllBtn.disabled = false;
        });
      });
    }

    // Neue Instanz
    if (els.addBtn) {
      els.addBtn.addEventListener('click', () => openNewSiteDetail());
    }

    // Grid Karten-Aktionen (1-Click Login & Details)
    if (els.grid) {
      els.grid.addEventListener('click', (e) => {
        const loginBtn = e.target.closest('[data-action="autologin"]');
        if (loginBtn) {
          const siteId = loginBtn.dataset.id;
          if (!siteId) return;
          loginBtn.disabled = true;
          chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId }, (resp) => {
            void chrome.runtime.lastError;
            loginBtn.disabled = false;
            if (resp && !resp.ok && resp.error) {
              alert(`1-Click Login fehlgeschlagen: ${resp.error}`);
            }
          });
          return;
        }

        const detailBtn = e.target.closest('[data-open-details]');
        if (detailBtn) {
          openSiteDetail(detailBtn.dataset.openDetails);
        }
      });
    }

    // Detail View Events
    if (els.detailBack) {
      els.detailBack.addEventListener('click', () => closeSiteDetail());
    }

    if (els.siteForm) {
      els.siteForm.addEventListener('submit', handleFormSubmit);
    }

    if (els.deleteBtn) {
      els.deleteBtn.addEventListener('click', handleDeleteSite);
    }

    if (els.checkBtn) {
      els.checkBtn.addEventListener('click', () => {
        if (!currentEditingSiteId) return;
        els.checkBtn.disabled = true;
        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: currentEditingSiteId }, () => {
          void chrome.runtime.lastError;
          els.checkBtn.disabled = false;
        });
      });
    }

    if (els.btnBackupDb) {
      els.btnBackupDb.addEventListener('click', () => triggerBackup('db'));
    }

    if (els.btnBackupFiles) {
      els.btnBackupFiles.addEventListener('click', () => triggerBackup('files'));
    }

    // JSON Export / Import
    if (els.exportBtn) {
      els.exportBtn.addEventListener('click', () => {
        const payload = JSON.stringify({ exportedAt: new Date().toISOString(), sites: allSites }, null, 2);
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `owpd-sites-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      });
    }

    if (els.importInput) {
      els.importInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          const imported = Array.isArray(parsed) ? parsed : parsed.sites;
          if (!Array.isArray(imported)) throw new Error('Ungültiges JSON-Format');

          const maxSites = window.OWPDLicense ? window.OWPDLicense.getMaxSites() : 3;
          const existingUrls = new Set(allSites.map((s) => s.url));
          let added = 0;

          for (const item of imported) {
            if (!item || !item.url) continue;
            const cleanUrl = String(item.url).trim().replace(/\/+$/, '');
            if (existingUrls.has(cleanUrl)) continue;
            if (allSites.length >= maxSites) break;

            allSites.push({
              ...item,
              id: item.id || 'site-' + Math.random().toString(36).slice(2, 10),
              url: cleanUrl
            });
            existingUrls.add(cleanUrl);
            added++;
          }

          await saveSitesToStorage();
          renderCategoryNav();
          renderGrid();
          alert(`${added} Instanz(en) importiert.`);
        } catch (err) {
          alert(`Import fehlgeschlagen: ${err.message}`);
        } finally {
          els.importInput.value = '';
        }
      });
    }

    // Theme & Accent
    if (els.themeToggle) {
      els.themeToggle.addEventListener('click', async () => {
        const stored = await chrome.storage.local.get([STORAGE_KEYS.THEME_MODE, STORAGE_KEYS.ACCENT_COLOR]);
        const current = stored[STORAGE_KEYS.THEME_MODE] || 'system';
        const next = current === 'dark' ? 'light' : 'dark';
        await chrome.storage.local.set({ [STORAGE_KEYS.THEME_MODE]: next });
        if (window.applyThemeAndAccent) {
          window.applyThemeAndAccent(next, stored[STORAGE_KEYS.ACCENT_COLOR] || 'carbon-orange');
        }
        await initSettingsUI();
      });
    }

    if (els.settingsThemeGroup) {
      els.settingsThemeGroup.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-theme-choice]');
        if (!btn) return;
        const choice = btn.dataset.themeChoice;
        const stored = await chrome.storage.local.get([STORAGE_KEYS.ACCENT_COLOR]);
        await chrome.storage.local.set({ [STORAGE_KEYS.THEME_MODE]: choice });
        if (window.applyThemeAndAccent) {
          window.applyThemeAndAccent(choice, stored[STORAGE_KEYS.ACCENT_COLOR] || 'carbon-orange');
        }
        await initSettingsUI();
      });
    }

    if (els.settingsAccentGrid) {
      els.settingsAccentGrid.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-accent]');
        if (!btn) return;
        const accent = btn.dataset.accent;
        const stored = await chrome.storage.local.get([STORAGE_KEYS.THEME_MODE]);
        await chrome.storage.local.set({ [STORAGE_KEYS.ACCENT_COLOR]: accent });
        if (window.applyThemeAndAccent) {
          window.applyThemeAndAccent(stored[STORAGE_KEYS.THEME_MODE] || 'system', accent);
        }
        await initSettingsUI();
      });
    }

    // Notifications
    if (els.settingNotifyOffline) {
      els.settingNotifyOffline.addEventListener('change', async () => {
        await chrome.storage.local.set({ [STORAGE_KEYS.NOTIFY_OFFLINE]: els.settingNotifyOffline.checked });
      });
    }
    if (els.settingNotifyUpdates) {
      els.settingNotifyUpdates.addEventListener('change', async () => {
        await chrome.storage.local.set({ [STORAGE_KEYS.NOTIFY_UPDATES]: els.settingNotifyUpdates.checked });
      });
    }
    if (els.btnTestNotification) {
      els.btnTestNotification.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'SEND_TEST_NOTIFICATION' }, () => {
          void chrome.runtime.lastError;
        });
      });
    }

    // Lizenz-Aktionen
    if (els.btnActivateLicense && window.OWPDLicense) {
      els.btnActivateLicense.addEventListener('click', async () => {
        const key = (els.settingLicenseKey?.value || '').trim();
        if (!key) return;
        els.btnActivateLicense.disabled = true;
        try {
          await window.OWPDLicense.activate(key);
          renderPlanUI();
        } catch (err) {
          alert(`Aktivierung fehlgeschlagen: ${err.message}`);
        } finally {
          els.btnActivateLicense.disabled = false;
        }
      });
    }

    if (els.btnRevalidateLicense && window.OWPDLicense) {
      els.btnRevalidateLicense.addEventListener('click', async () => {
        els.btnRevalidateLicense.disabled = true;
        try {
          await window.OWPDLicense.revalidate();
          renderPlanUI();
        } finally {
          els.btnRevalidateLicense.disabled = false;
        }
      });
    }

    if (els.btnDeactivateLicense && window.OWPDLicense) {
      els.btnDeactivateLicense.addEventListener('click', async () => {
        await window.OWPDLicense.deactivateLocal();
        if (els.settingLicenseKey) els.settingLicenseKey.value = '';
        renderPlanUI();
      });
    }

    window.addEventListener('owpd:license-changed', () => renderPlanUI());

    // Live-Sync bei Background-Status-Updates
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEYS.SITES]) return;
      allSites = Array.isArray(changes[STORAGE_KEYS.SITES].newValue) ? changes[STORAGE_KEYS.SITES].newValue : [];
      renderCategoryNav();
      renderGrid();
      if (currentEditingSiteId) {
        const updatedSite = allSites.find((s) => s.id === currentEditingSiteId);
        if (updatedSite) {
          renderLiveDetails(updatedSite);
        }
      }
    });

    // Deep-Link Hash Handling (#site=<id>)
    window.addEventListener('hashchange', () => {
      const match = window.location.hash.match(/^#site=([^&]+)/);
      if (match) {
        openSiteDetail(decodeURIComponent(match[1]));
      }
    });
  }

  async function init() {
    cacheElements();
    bindEvents();

    if (window.OWPDLicense && typeof window.OWPDLicense.init === 'function') {
      await window.OWPDLicense.init();
    }
    renderPlanUI();
    await initSettingsUI();

    const stored = await chrome.storage.local.get([STORAGE_KEYS.SITES]);
    allSites = Array.isArray(stored[STORAGE_KEYS.SITES]) ? stored[STORAGE_KEYS.SITES] : [];

    renderCategoryNav();
    renderGrid();
    renderGlobalBackupPill();

    const hashMatch = window.location.hash.match(/^#site=([^&]+)/);
    if (hashMatch) {
      openSiteDetail(decodeURIComponent(hashMatch[1]));
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
