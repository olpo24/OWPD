/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.0-beta
 */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    SITES: 'sites',
    SETTINGS: 'owpd_settings',
  };

  const DEFAULT_SETTINGS = {
    theme: 'system',
    accent: 'blue',
    notifyOffline: true,
    notifyUpdates: true,
  };

  let state = {
    sites: [],
    settings: { ...DEFAULT_SETTINGS },
    filter: 'all', // 'all' | 'updates' | 'offline' | 'settings'
    searchQuery: '',
    editingSiteId: null,
  };

  // ---------------------------------------------------------------------------
  // Storage & i18n Helpers
  // ---------------------------------------------------------------------------

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (res) => resolve(res || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  function t(key, fallback = '', substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];

    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }

    let out = fallback || key;
    subs.forEach((val, idx) => {
      out = out.replace(`$${idx + 1}`, val);
    });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Lizenz-Helper (Free = 3 Sites, Pro = 6 Sites + Backups, Ultimate = ∞ + Backups)
  // ---------------------------------------------------------------------------

  function hasProOrUltimate() {
    if (!window.OWPDLicense) return false;
    if (typeof window.OWPDLicense.hasPro === 'function') {
      return window.OWPDLicense.hasPro();
    }
    const lic = getLicenseState();
    return Boolean(lic.valid && (lic.plan === 'pro' || lic.plan === 'ultimate'));
  }

  function canAddSite(count) {
    return window.OWPDLicense ? window.OWPDLicense.canAddSite(count) : count < 3;
  }

  function getMaxSites() {
    return window.OWPDLicense ? window.OWPDLicense.getMaxSites() : 3;
  }

  function getLicenseState() {
    return window.OWPDLicense
      ? window.OWPDLicense.getState()
      : { valid: false, plan: 'free', plan_label: 'Free', max_sites: 3 };
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('owpd-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'owpd-toast-container';
      container.style.cssText =
        'position:fixed;bottom:1.6rem;right:1.6rem;z-index:9999;display:flex;flex-direction:column;gap:0.6rem;';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const bg = type === 'error' ? '#dc2626' : type === 'success' ? '#16a34a' : '#1e293b';
    toast.style.cssText = `background:${bg};color:#fff;padding:0.9rem 1.4rem;border-radius:0.8rem;font-size:1.3rem;box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:34rem;line-height:1.4;`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => toast.remove(), 4200);
  }

  function promptUpgrade(featureLabel, requiredPlan = 'Pro') {
    const suffix = t(
      'licenseUpgradePrompt',
      'is available starting with OWPD $1. Activate your license under Settings.',
      [requiredPlan]
    );
    showToast(`„${featureLabel}“ ${suffix}`, 'info');
    switchView('settings');
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    window.addEventListener('owpd:license-changed', () => {
      renderLicenseUI();
      renderStats();
      renderGrid();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[STORAGE_KEYS.SITES]) {
        state.sites = Array.isArray(changes[STORAGE_KEYS.SITES].newValue)
          ? changes[STORAGE_KEYS.SITES].newValue
          : [];
        renderStats();
        renderGrid();
      }
      if (changes[STORAGE_KEYS.SETTINGS]) {
        state.settings = { ...DEFAULT_SETTINGS, ...(changes[STORAGE_KEYS.SETTINGS].newValue || {}) };
        applyThemeAndAccent();
      }
    });

    await loadData();
    applyThemeAndAccent();
    bindNavigation();
    bindTopbarAndModal();
    bindSettingsControls();
    bindLicenseControls();
    bindJsonExportImportControls();

    renderLicenseUI();
    renderStats();
    renderGrid();
  });

  async function loadData() {
    const data = await storageGet([STORAGE_KEYS.SITES, 'owpd_sites', STORAGE_KEYS.SETTINGS]);
    if (Array.isArray(data[STORAGE_KEYS.SITES])) {
      state.sites = data[STORAGE_KEYS.SITES];
    } else if (Array.isArray(data.owpd_sites)) {
      state.sites = data.owpd_sites;
    } else {
      state.sites = [];
    }
    state.settings = { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEYS.SETTINGS] || {}) };
  }

  // ---------------------------------------------------------------------------
  // Theme & Akzentfarben (für alle Tarife inkl. Free aktiv)
  // ---------------------------------------------------------------------------

  function applyThemeAndAccent() {
    const effectiveAccent = state.settings.accent || 'blue';

    if (window.OWPDThemes && typeof window.OWPDThemes.apply === 'function') {
      window.OWPDThemes.apply({
        theme: state.settings.theme || 'system',
        accent: effectiveAccent,
      });
    } else {
      document.documentElement.dataset.theme = state.settings.theme || 'system';
      document.documentElement.dataset.accent = effectiveAccent;
    }

    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.themeChoice === (state.settings.theme || 'system'));
    });
  }

  // ---------------------------------------------------------------------------
  // Lizenz-UI im Settings-Bereich & Header
  // ---------------------------------------------------------------------------

  function renderLicenseUI() {
    const lic = getLicenseState();
    const maxSites = getMaxSites();

    const badge = document.getElementById('db-plan-badge');
    if (badge) {
      badge.textContent = lic.plan_label || 'Free';
      badge.dataset.plan = lic.plan || 'free';
    }

    const statusBox = document.getElementById('settings-license-status');
    const keyInput = document.getElementById('setting-license-key');
    const revalidateBtn = document.getElementById('btn-revalidate-license');
    const deactivateBtn = document.getElementById('btn-deactivate-license');

    if (keyInput && lic.license_key && !keyInput.value) {
      keyInput.value = lic.license_key;
    }

    if (statusBox) {
      if (lic.valid) {
        const maxLabel =
          maxSites >= 9999
            ? t('licenseUnlimited', 'Unlimited')
            : `${maxSites} ${t('licenseSitesUnit', 'sites')}`;
        const expiryText = lic.expires_at
          ? `${t('licenseActiveUntil', 'Active until')}: ${lic.expires_at} (${t('licenseMonthlySub', 'monthly Ko-fi Membership')})`
          : t('licenseLifetime', 'Unlimited license');

        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(22,163,74,0.12);border:1px solid rgba(22,163,74,0.35);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseActivePrefix', '● Active: OWPD'))} ${escapeHtml(lic.plan_label)}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseLimitLabel', 'Site limit'))}: ${escapeHtml(maxLabel)} ·
              ${escapeHtml(t('licenseDevicesLabel', 'Devices'))}: ${lic.used_activations} / ${lic.max_activations} ·
              ${escapeHtml(expiryText)}
            </span>
          </div>
        `;
      } else {
        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseFreeTitle', 'Plan: OWPD Free (max. 3 sites)'))}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseFreeDesc', 'Upgrade with a monthly Ko-fi Membership to Pro (6 sites + DB & Files Backups) or Ultimate (Unlimited sites + DB & Files Backups).'))}
            </span>
          </div>
        `;
      }
    }

    if (revalidateBtn) revalidateBtn.hidden = !lic.license_key;
    if (deactivateBtn) deactivateBtn.hidden = !lic.valid;
  }

  function bindLicenseControls() {
    const keyInput = document.getElementById('setting-license-key');
    const activateBtn = document.getElementById('btn-activate-license');
    const revalidateBtn = document.getElementById('btn-revalidate-license');
    const deactivateBtn = document.getElementById('btn-deactivate-license');

    if (activateBtn && keyInput) {
      activateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        const rawKey = keyInput.value.trim();
        activateBtn.disabled = true;
        const orig = activateBtn.textContent;
        activateBtn.textContent = '...';

        const res = await window.OWPDLicense.activate(rawKey);
        activateBtn.disabled = false;
        activateBtn.textContent = orig;

        if (res.ok) {
          showToast(
            t('licenseActivatedToast', 'OWPD $1 activated!', [res.state.plan_label]),
            'success'
          );
          renderLicenseUI();
        } else {
          showToast(res.message || 'Invalid license key.', 'error');
        }
      });
    }

    if (revalidateBtn) {
      revalidateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        revalidateBtn.disabled = true;
        const res = await window.OWPDLicense.revalidate();
        revalidateBtn.disabled = false;

        if (res.ok) {
          showToast(
            t('licenseRefreshedToast', 'License status successfully refreshed.'),
            'success'
          );
        } else {
          showToast(res.message || 'License inactive.', 'error');
        }
        renderLicenseUI();
      });
    }

    if (deactivateBtn) {
      deactivateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        await window.OWPDLicense.deactivateLocal();
        if (keyInput) keyInput.value = '';
        showToast(
          t('licenseRemovedToast', 'License removed from this device (Free mode).'),
          'info'
        );
        renderLicenseUI();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Sidebar Navigation & Views
  // ---------------------------------------------------------------------------

  function switchView(filter) {
    state.filter = filter;

    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.classList.toggle('db-nav__item--active', btn.dataset.filter === filter);
    });

    const sitesView = document.getElementById('db-sites-view');
    const settingsView = document.getElementById('db-settings-view');

    if (filter === 'settings') {
      if (sitesView) sitesView.hidden = true;
      if (settingsView) settingsView.hidden = false;
      renderLicenseUI();
    } else {
      if (sitesView) sitesView.hidden = false;
      if (settingsView) settingsView.hidden = true;
      renderGrid();
    }
  }

  function bindNavigation() {
    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.filter || 'all');
      });
    });

    const themeToggle = document.getElementById('db-theme-toggle');
    if (themeToggle) {
      themeToggle.addEventListener('click', async () => {
        const order = ['system', 'light', 'dark'];
        const next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
        state.settings.theme = next;
        await storageSet({ [STORAGE_KEYS.SETTINGS]: state.settings });
        applyThemeAndAccent();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Topbar, Suche & Modal (#db-modal-backdrop / #site-form)
  // ---------------------------------------------------------------------------

  function bindTopbarAndModal() {
    const searchInput = document.getElementById('db-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value.trim().toLowerCase();
        renderGrid();
      });
    }

    const addBtn = document.getElementById('db-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (!canAddSite(state.sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [state.sites.length, getMaxSites(), nextPlan]
            ),
            'error'
          );
          switchView('settings');
          return;
        }
        openSiteModal(null);
      });
    }

    const checkAllBtn = document.getElementById('db-check-all');
    if (checkAllBtn) {
      checkAllBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OWPD_CHECK_ALL_SITES' }, () => {
          showToast(t('checkingAll', 'Checking all...'), 'info');
        });
      });
    }

    const backdrop = document.getElementById('db-modal-backdrop');
    const closeBtn = document.getElementById('modal-close');
    if (closeBtn && backdrop) {
      closeBtn.addEventListener('click', () => backdrop.classList.remove('is-open'));
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.remove('is-open');
      });
    }

    const form = document.getElementById('site-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const id = document.getElementById('field-id').value;
        if (!id && !canAddSite(state.sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [state.sites.length, getMaxSites(), nextPlan]
            ),
            'error'
          );
          return;
        }

        const rawUrl = document.getElementById('field-url').value.trim().replace(/\/+$/, '');
        const existing = id ? state.sites.find((s) => s.id === id) : null;

        const siteData = {
          ...(existing || {}),
          id: id || 'site-' + Date.now().toString(36),
          name: document.getElementById('field-name').value.trim() || rawUrl,
          category: document.getElementById('field-category').value.trim(),
          url: rawUrl,
          username: document.getElementById('field-username').value.trim(),
          appPassword: document.getElementById('field-app-password').value,
          notes: document.getElementById('field-notes').value,
          updatedAt: Date.now(),
        };

        if (id) {
          const idx = state.sites.findIndex((s) => s.id === id);
          if (idx !== -1) state.sites[idx] = siteData;
        } else {
          siteData.createdAt = Date.now();
          state.sites.push(siteData);
        }

        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (backdrop) backdrop.classList.remove('is-open');
        renderStats();
        renderGrid();
        showToast(t('save', 'Saved'), 'success');
      });
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        state.sites = state.sites.filter((s) => s.id !== id);
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (backdrop) backdrop.classList.remove('is-open');
        renderStats();
        renderGrid();
        showToast(t('deleteSite', 'Delete installation'), 'info');
      });
    }

    const checkBtn = document.getElementById('modal-check-btn');
    if (checkBtn) {
      checkBtn.addEventListener('click', () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        chrome.runtime.sendMessage({ type: 'OWPD_CHECK_SITE', siteId: id }, () => {
          showToast(t('testingStatus', 'Checking...'), 'info');
        });
      });
    }
  }

  function openSiteModal(site = null) {
    const backdrop = document.getElementById('db-modal-backdrop');
    if (!backdrop) return;

    document.getElementById('modal-title').textContent = site
      ? site.name
      : t('modalNewSite', 'New WordPress Installation');
    document.getElementById('field-id').value = site ? site.id : '';
    document.getElementById('field-name').value = site ? site.name || '' : '';
    document.getElementById('field-category').value = site ? site.category || '' : '';
    document.getElementById('field-url').value = site ? site.url || '' : 'https://';
    document.getElementById('field-username').value = site ? site.username || '' : '';
    document.getElementById('field-app-password').value = site ? site.appPassword || '' : '';

    const notesEl = document.getElementById('field-notes');
    if (notesEl) {
      notesEl.value = site ? site.notes || '' : '';
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    const checkBtn = document.getElementById('modal-check-btn');
    if (deleteBtn) deleteBtn.hidden = !site;
    if (checkBtn) checkBtn.hidden = !site;

    renderModalBackupSection(site);
    backdrop.classList.add('is-open');
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: Database (.sql.gz) & Files (.zip) Backups
  // ---------------------------------------------------------------------------

  function renderModalBackupSection(site) {
    const detailsEl = document.getElementById('modal-live-details');
    if (!detailsEl) return;

    let backupWrapper = document.getElementById('modal-backup-section');
    if (!backupWrapper) {
      backupWrapper = document.createElement('div');
      backupWrapper.id = 'modal-backup-section';
      detailsEl.insertAdjacentElement('afterend', backupWrapper);
    }

    if (!site || !site.id) {
      backupWrapper.innerHTML = '';
      backupWrapper.hidden = true;
      return;
    }

    backupWrapper.hidden = false;
    const isPro = hasProOrUltimate();
    const hasAuth = Boolean(site.username && site.appPassword);

    backupWrapper.innerHTML = `
      <div style="margin-bottom: 1.8rem; padding: 1.2rem; border: 1px solid var(--border, rgba(148,163,184,0.25)); border-radius: 0.8rem; background: rgba(148,163,184,0.06);">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem;">
          <strong style="font-size: 1.35rem;">Backups</strong>
          <span class="owpd-badge" style="font-size: 1.1rem; padding: 0.15rem 0.6rem; border-radius: 999px; background: rgba(148,163,184,0.2);">
            ${isPro ? 'Pro / Ultimate' : 'Pro Feature 🔒'}
          </span>
        </div>

        <div style="display: flex; gap: 0.8rem; flex-wrap: wrap;">
          <button
            type="button"
            id="modal-btn-backup-db"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            🗄️ Database (.sql.gz) ${isPro ? '' : '🔒'}
          </button>

          <button
            type="button"
            id="modal-btn-backup-files"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            📦 Files (.zip) ${isPro ? '' : '🔒'}
          </button>
        </div>

        ${
          !hasAuth
            ? `<div style="margin-top: 0.7rem; font-size: 1.2rem; opacity: 0.75;">
                 Hinterlege WP-Benutzername &amp; Application Password, um Backups zu starten.
               </div>`
            : ''
        }

        <div id="modal-backup-status" style="margin-top: 0.8rem; font-size: 1.25rem; opacity: 0.9;" hidden></div>
      </div>
    `;

    const btnDb = document.getElementById('modal-btn-backup-db');
    const btnFiles = document.getElementById('modal-btn-backup-files');
    const statusEl = document.getElementById('modal-backup-status');

    const setButtonsDisabled = (disabled) => {
      if (btnDb) btnDb.disabled = disabled || (isPro && !hasAuth);
      if (btnFiles) btnFiles.disabled = disabled || (isPro && !hasAuth);
    };

    const startBackup = async (type) => {
      if (!isPro) {
        const backdrop = document.getElementById('db-modal-backdrop');
        if (backdrop) backdrop.classList.remove('is-open');
        promptUpgrade('Database & Files Backups', 'Pro');
        return;
      }

      if (!window.OWPDBackup) {
        showToast('Backup-Modul (js/backup.js) wurde nicht geladen.', 'error');
        return;
      }

      setButtonsDisabled(true);
      statusEl.hidden = false;
      statusEl.style.color = '';
      statusEl.textContent =
        type === 'db' ? 'Erstelle Datenbank-Dump (.sql.gz)…' : 'Scanne Dateisystem…';

      const onProgress = ({ phase, percent, processed, total }) => {
        if (phase === 'dumping') {
          statusEl.textContent = `Datenbank wird exportiert (${percent}%)…`;
        } else if (phase === 'scanning') {
          statusEl.textContent = 'Dateien unter wp-content werden erfasst…';
        } else if (phase === 'archiving') {
          statusEl.textContent = `ZIP wird gepackt: ${processed} / ${total} Dateien (${percent}%)…`;
        } else if (phase === 'downloading') {
          statusEl.textContent = 'Backup wird heruntergeladen…';
        } else if (phase === 'done') {
          statusEl.style.color = '#16a34a';
          statusEl.textContent = '✓ Backup erfolgreich heruntergeladen und auf dem Server bereinigt.';
        }
      };

      try {
        if (type === 'db') {
          await window.OWPDBackup.runDatabaseBackup(site, onProgress);
          showToast('Database-Backup (.sql.gz) abgeschlossen.', 'success');
        } else {
          await window.OWPDBackup.runFilesBackup(site, onProgress);
          showToast('Files-Backup (.zip) abgeschlossen.', 'success');
        }
      } catch (err) {
        statusEl.style.color = '#dc2626';
        statusEl.textContent = `Fehler: ${err.message}`;
        showToast(`Backup fehlgeschlagen: ${err.message}`, 'error');
      } finally {
        setButtonsDisabled(false);
      }
    };

    if (btnDb) btnDb.addEventListener('click', () => startBackup('db'));
    if (btnFiles) btnFiles.addEventListener('click', () => startBackup('files'));
  }

  // ---------------------------------------------------------------------------
  // Settings Controls (Color Mode, Accent, Notifications)
  // ---------------------------------------------------------------------------

  function bindSettingsControls() {
    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.settings.theme = btn.dataset.themeChoice;
        await storageSet({ [STORAGE_KEYS.SETTINGS]: state.settings });
        applyThemeAndAccent();
      });
    });

    const accentGrid = document.getElementById('settings-accent-grid');
    if (accentGrid) {
      accentGrid.addEventListener('click', async (e) => {
        const swatch = e.target.closest('[data-accent]');
        if (!swatch) return;

        state.settings.accent = swatch.dataset.accent;
        await storageSet({ [STORAGE_KEYS.SETTINGS]: state.settings });
        applyThemeAndAccent();
      });
    }

    const notifyOffline = document.getElementById('setting-notify-offline');
    if (notifyOffline) {
      notifyOffline.checked = Boolean(state.settings.notifyOffline);
      notifyOffline.addEventListener('change', async (e) => {
        state.settings.notifyOffline = e.target.checked;
        await storageSet({ [STORAGE_KEYS.SETTINGS]: state.settings });
      });
    }

    const notifyUpdates = document.getElementById('setting-notify-updates');
    if (notifyUpdates) {
      notifyUpdates.checked = Boolean(state.settings.notifyUpdates);
      notifyUpdates.addEventListener('change', async (e) => {
        state.settings.notifyUpdates = e.target.checked;
        await storageSet({ [STORAGE_KEYS.SETTINGS]: state.settings });
      });
    }

    const testNotifyBtn = document.getElementById('btn-test-notification');
    if (testNotifyBtn) {
      testNotifyBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OWPD_TEST_NOTIFICATION' });
        showToast(t('testNotificationBtn', 'Send test notification'), 'info');
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Export / Import JSON (für alle Tarife inkl. Free aktiv)
  // ---------------------------------------------------------------------------

  function bindJsonExportImportControls() {
    const exportBtn = document.getElementById('db-export-btn');
    const importInput = document.getElementById('db-import-input');

    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        const payload = {
          version: '0.6.0-beta',
          exportedAt: new Date().toISOString(),
          sites: state.sites,
          settings: state.settings,
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `owpd-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });
    }

    if (importInput) {
      importInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
          const parsed = JSON.parse(await file.text());
          if (!Array.isArray(parsed.sites)) {
            throw new Error(t('invalidFormat', 'Invalid JSON format'));
          }

          state.sites = parsed.sites;
          if (parsed.settings) state.settings = { ...DEFAULT_SETTINGS, ...parsed.settings };

          await storageSet({
            [STORAGE_KEYS.SITES]: state.sites,
            [STORAGE_KEYS.SETTINGS]: state.settings,
          });

          applyThemeAndAccent();
          renderStats();
          renderGrid();
          showToast(
            t('importSuccess', '$1 installations imported.', [state.sites.length]),
            'success'
          );
        } catch (err) {
          showToast(
            t('importFailed', 'Import failed: $1', [err.message || 'Invalid JSON']),
            'error'
          );
        } finally {
          importInput.value = '';
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering: Stats (#db-stats) & Grid (#db-grid)
  // ---------------------------------------------------------------------------

  function renderStats() {
    const statsEl = document.getElementById('db-stats');
    if (!statsEl) return;

    const total = state.sites.length;
    const maxSites = getMaxSites();
    const maxLabel = maxSites >= 9999 ? '∞' : maxSites;
    const withUpdates = state.sites.filter((s) => (s.updatesCount || 0) > 0).length;
    const offline = state.sites.filter((s) => s.status === 'offline' || s.status === 'error').length;

    statsEl.innerHTML = `
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('statTotal', 'Total Installations'))} (${escapeHtml(getLicenseState().plan_label)})</div>
        <div class="db-stat-card__value">${total} / ${maxLabel}</div>
      </div>
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('statUpdates', 'Pending Updates'))}</div>
        <div class="db-stat-card__value">${withUpdates}</div>
      </div>
      <div class="db-stat-card">
        <div class="db-stat-card__label">${escapeHtml(t('navOffline', 'Offline / Errors'))}</div>
        <div class="db-stat-card__value">${offline}</div>
      </div>
    `;
  }

  function renderGrid() {
    const grid = document.getElementById('db-grid');
    if (!grid) return;

    const filtered = state.sites.filter((site) => {
      if (state.filter === 'updates' && !(site.updatesCount > 0)) return false;
      if (state.filter === 'offline' && site.status !== 'offline' && site.status !== 'error') {
        return false;
      }
      if (state.searchQuery) {
        const hay = `${site.name} ${site.url} ${site.category || ''}`.toLowerCase();
        if (!hay.includes(state.searchQuery)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;opacity:0.7;padding:2rem 0;">${escapeHtml(t('noMatchingSites', 'No matching installations found.'))}</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((site) => {
        const statusDot =
          site.status === 'offline' || site.status === 'error' ? '🔴' : '🟢';
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const updateBadge =
          (site.updatesCount || 0) > 0
            ? `<span class="owpd-badge owpd-badge--warn">${site.updatesCount === 1 ? escapeHtml(t('updateSingle', '1 Update')) : escapeHtml(t('updatePlural', '$1 Updates', [site.updatesCount]))}</span>`
            : '';
        const bricksBtn = site.bricksActive
          ? `<a href="${escapeHtml(site.url)}?bricks=run" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('bricksEditor', 'Bricks Editor'))}</a>`
          : '';

        return `
          <article class="db-card" data-id="${site.id}">
            <div class="db-card__header">
              <div>
                <h3 class="db-card__title">${statusDot} ${escapeHtml(site.name)} ${updateBadge}</h3>
                <a href="${escapeHtml(site.url)}" target="_blank" rel="noopener" class="db-card__url">${escapeHtml(site.url)}</a>
              </div>
              <button type="button" class="owpd-btn owpd-btn--sm" data-action="edit" data-id="${site.id}">✎</button>
            </div>
            <div class="db-card__actions" style="display:flex;gap:0.6rem;flex-wrap:wrap;margin-top:1.2rem;">
              <a href="${escapeHtml(site.url)}/wp-admin/" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('adminShort', 'Admin'))}</a>
              ${
                hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--success" data-action="autologin" data-id="${site.id}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                  : ''
              }
              ${bricksBtn}
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const site = state.sites.find((s) => s.id === btn.dataset.id);
        if (!site) return;

        if (btn.dataset.action === 'edit') {
          openSiteModal(site);
        } else if (btn.dataset.action === 'autologin') {
          const origText = btn.textContent;
          btn.disabled = true;
          btn.textContent = t('tokenLoading', 'Token...');

          chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId: site.id }, (res) => {
            btn.disabled = false;
            btn.textContent = origText;
            if (chrome.runtime.lastError || !res?.ok) {
              showToast(
                t(
                  'loginFailed',
                  '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                  [res?.error || chrome.runtime.lastError?.message || 'Error']
                ),
                'error'
              );
            }
          });
        }
      });
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
})();
