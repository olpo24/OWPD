/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.0-beta
 */

(() => {
  'use strict';

  const THEME_CYCLE = ['system', 'light', 'dark'];
  const THEME_ICONS = { system: '◐', light: '☀', dark: '☾' };

  const ACCENT_PRESETS = [
    { id: 'carbon-orange', key: 'accentOrange', color: '#e8501f' },
    { id: 'electric-cobalt', key: 'accentCobalt', color: '#2563eb' },
    { id: 'emerald-mint', key: 'accentEmerald', color: '#059669' },
    { id: 'amber-volt', key: 'accentAmber', color: '#d97706' },
    { id: 'cyber-violet', key: 'accentViolet', color: '#7c3aed' },
    { id: 'crimson-rose', key: 'accentCrimson', color: '#e11d48' },
  ];

  let currentFilter = 'all';

  function t(key, substitutions = []) {
    const subs = Array.isArray(substitutions)
      ? substitutions.map((v) => String(v))
      : [String(substitutions)];
    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }
    return key;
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

  function closeModal() {
    const backdrop = document.getElementById('db-modal-backdrop');
    if (!backdrop) return;
    backdrop.classList.remove('is-open', 'open');
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    window.addEventListener('owpd:license-changed', () => {
      renderLicenseUI();
      renderDashboard();
    });

    const navButtons = document.querySelectorAll('#db-category-nav .db-nav__item');
    const sitesView = document.getElementById('db-sites-view');
    const settingsView = document.getElementById('db-settings-view');
    const searchInput = document.getElementById('db-search');
    const addBtn = document.getElementById('db-add-btn');
    const checkAllBtn = document.getElementById('db-check-all');
    const themeToggleBtn = document.getElementById('db-theme-toggle');
    const exportBtn = document.getElementById('db-export-btn');
    const importInput = document.getElementById('db-import-input');

    const backdrop = document.getElementById('db-modal-backdrop');
    const modalClose = document.getElementById('modal-close');
    const siteForm = document.getElementById('site-form');
    const deleteBtn = document.getElementById('modal-delete-btn');
    const modalCheckBtn = document.getElementById('modal-check-btn');

    function switchTab(filter) {
      currentFilter = filter;
      navButtons.forEach((btn) => {
        btn.classList.toggle('db-nav__item--active', btn.dataset.filter === filter);
      });

      if (filter === 'settings') {
        sitesView.hidden = true;
        settingsView.hidden = false;
        renderLicenseUI();
      } else {
        sitesView.hidden = false;
        settingsView.hidden = true;
        renderDashboard();
      }
    }

    navButtons.forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.filter));
    });

    // Theme-Toggle im Sidebar-Header
    async function syncThemeControls() {
      const { themeMode = 'system', accentColor = 'carbon-orange' } = await chrome.storage.local.get([
        'themeMode',
        'accentColor',
      ]);
      if (themeToggleBtn) {
        themeToggleBtn.textContent = THEME_ICONS[themeMode] || '◐';
      }

      document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.themeChoice === themeMode);
      });

      document.querySelectorAll('#settings-accent-grid [data-accent]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.accent === accentColor);
      });
    }

    if (themeToggleBtn) {
      themeToggleBtn.addEventListener('click', async () => {
        const { themeMode = 'system', accentColor = 'carbon-orange' } = await chrome.storage.local.get([
          'themeMode',
          'accentColor',
        ]);
        const next = THEME_CYCLE[(THEME_CYCLE.indexOf(themeMode) + 1) % THEME_CYCLE.length];
        await chrome.storage.local.set({ themeMode: next });
        if (typeof applyThemeAndAccent === 'function') applyThemeAndAccent(next, accentColor);
        await syncThemeControls();
      });
    }

    // Settings: Color Mode
    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextMode = btn.dataset.themeChoice;
        const { accentColor = 'carbon-orange' } = await chrome.storage.local.get('accentColor');
        await chrome.storage.local.set({ themeMode: nextMode });
        if (typeof applyThemeAndAccent === 'function') applyThemeAndAccent(nextMode, accentColor);
        await syncThemeControls();
      });
    });

    // Settings: Accent Swatches (in Free, Pro & Ultimate verfügbar)
    const accentGrid = document.getElementById('settings-accent-grid');
    if (accentGrid) {
      accentGrid.innerHTML = ACCENT_PRESETS.map(
        (p) => `
          <button type="button" class="owpd-swatch" data-accent="${p.id}" title="${escapeHtml(t(p.key))}">
            <span class="owpd-swatch__dot" style="background:${p.color};"></span>
            <span>${escapeHtml(t(p.key))}</span>
          </button>
        `
      ).join('');

      accentGrid.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-accent]');
        if (!btn) return;
        const nextAccent = btn.dataset.accent;
        const { themeMode = 'system' } = await chrome.storage.local.get('themeMode');
        await chrome.storage.local.set({ accentColor: nextAccent });
        if (typeof applyThemeAndAccent === 'function') applyThemeAndAccent(themeMode, nextAccent);
        await syncThemeControls();
      });
    }

    // Settings: Notifications
    const notifyOfflineEl = document.getElementById('setting-notify-offline');
    const notifyUpdatesEl = document.getElementById('setting-notify-updates');
    const testNotifyBtn = document.getElementById('btn-test-notification');

    const prefs = await chrome.storage.local.get(['notifyOffline', 'notifyUpdates']);
    if (notifyOfflineEl) {
      notifyOfflineEl.checked = prefs.notifyOffline !== false;
      notifyOfflineEl.addEventListener('change', () => {
        chrome.storage.local.set({ notifyOffline: notifyOfflineEl.checked });
      });
    }
    if (notifyUpdatesEl) {
      notifyUpdatesEl.checked = prefs.notifyUpdates !== false;
      notifyUpdatesEl.addEventListener('change', () => {
        chrome.storage.local.set({ notifyUpdates: notifyUpdatesEl.checked });
      });
    }
    if (testNotifyBtn) {
      testNotifyBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'SEND_TEST_NOTIFICATION' });
      });
    }

    // Settings: License & Membership Controls
    bindLicenseControls();

    // Neue Instanz anlegen -> Limit-Prüfung (Free: 3, Pro: 6, Ultimate: 9999)
    if (addBtn) {
      addBtn.addEventListener('click', async () => {
        const { sites = [] } = await chrome.storage.local.get('sites');
        if (!canAddSite(sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t('licenseLimitReachedToast', [sites.length, getMaxSites(), nextPlan]),
            'error'
          );
          switchTab('settings');
          return;
        }
        openModal(null);
      });
    }

    if (checkAllBtn) {
      checkAllBtn.addEventListener('click', async () => {
        const orig = checkAllBtn.textContent;
        checkAllBtn.disabled = true;
        checkAllBtn.textContent = t('checkingAll');
        await chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        checkAllBtn.disabled = false;
        checkAllBtn.textContent = orig;
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', renderDashboard);
    }

    // JSON Export & Import (in Free, Pro & Ultimate verfügbar)
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        const { sites = [] } = await chrome.storage.local.get('sites');
        const blob = new Blob([JSON.stringify({ version: '0.6.0-beta', sites }, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `owpd-sites-${new Date().toISOString().slice(0, 10)}.json`;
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
          const importedSites = Array.isArray(parsed) ? parsed : parsed.sites;
          if (!Array.isArray(importedSites)) throw new Error(t('invalidFormat'));

          const maxSites = getMaxSites();
          const cappedSites = importedSites.slice(0, maxSites);
          await chrome.storage.local.set({ sites: cappedSites });
          showToast(t('importSuccess', [cappedSites.length]), 'success');

          if (importedSites.length > maxSites) {
            const lic = getLicenseState();
            const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
            showToast(
              t('licenseLimitReachedToast', [cappedSites.length, maxSites, nextPlan]),
              'error'
            );
          }
        } catch (err) {
          showToast(t('importFailed', [err.message]), 'error');
        } finally {
          importInput.value = '';
        }
      });
    }

    // Modal schließen & speichern
    if (modalClose) {
      modalClose.addEventListener('click', closeModal);
    }
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
      });
    }

    if (siteForm) {
      siteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const { sites = [] } = await chrome.storage.local.get('sites');
        const id = document.getElementById('field-id').value;

        if (!id && !canAddSite(sites.length)) {
          const lic = getLicenseState();
          const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';
          showToast(
            t('licenseLimitReachedToast', [sites.length, getMaxSites(), nextPlan]),
            'error'
          );
          return;
        }

        const rawUrl = document.getElementById('field-url').value.trim().replace(/\/$/, '');
        const existing = id ? sites.find((s) => s.id === id) : null;

        const updatedSite = {
          ...(existing || {}),
          id: id || 'site-' + Date.now().toString(36),
          name: document.getElementById('field-name').value.trim() || rawUrl,
          category: document.getElementById('field-category').value.trim(),
          url: rawUrl,
          username: document.getElementById('field-username').value.trim(),
          appPassword: document.getElementById('field-app-password').value.trim(),
          notes: document.getElementById('field-notes').value,
        };

        if (id) {
          const idx = sites.findIndex((s) => s.id === id);
          if (idx !== -1) sites[idx] = updatedSite;
        } else {
          sites.push(updatedSite);
        }

        await chrome.storage.local.set({ sites });
        closeModal();
        await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: updatedSite.id });
      });
    }

    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id || !confirm(t('confirmDelete'))) return;
        const { sites = [] } = await chrome.storage.local.get('sites');
        await chrome.storage.local.set({ sites: sites.filter((s) => s.id !== id) });
        closeModal();
      });
    }

    if (modalCheckBtn) {
      modalCheckBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        const orig = modalCheckBtn.textContent;
        modalCheckBtn.disabled = true;
        modalCheckBtn.textContent = t('testingStatus');
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: id });
        modalCheckBtn.disabled = false;
        modalCheckBtn.textContent = orig;
        if (res?.site) renderLiveDetails(res.site);
      });
    }

    // Zentraler Delegated-Click-Handler auf document.body (1-Click Login & Details/Backups)
    document.body.addEventListener('click', async (e) => {
      const loginBtn = e.target.closest('[data-action="autologin"]');
      if (loginBtn) {
        const siteId = loginBtn.dataset.siteId || loginBtn.dataset.id;
        const orig = loginBtn.textContent;
        loginBtn.disabled = true;
        loginBtn.textContent = t('tokenLoading');
        const res = await chrome.runtime.sendMessage({
          type: 'ONE_CLICK_LOGIN',
          siteId,
        });
        loginBtn.disabled = false;
        loginBtn.textContent = orig;
        if (!res || !res.ok) {
          alert(t('loginFailed', [res?.error || 'Error']));
        }
        return;
      }

      const editBtn = e.target.closest('[data-edit-site], [data-open-details], [data-action="edit"]');
      if (editBtn) {
        const siteId = editBtn.dataset.editSite || editBtn.dataset.openDetails || editBtn.dataset.id;
        const { sites = [] } = await chrome.storage.local.get('sites');
        const site = sites.find((s) => s.id === siteId);
        if (site) openModal(site);
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') {
        if (changes.sites) renderDashboard();
        if (changes.themeMode || changes.accentColor) syncThemeControls();
      }
    });

    await syncThemeControls();
    renderLicenseUI();
    await renderDashboard();

    // Deep-Link aus Sidepanel (#site=...)
    if (window.location.hash.startsWith('#site=')) {
      const targetId = decodeURIComponent(window.location.hash.slice(6));
      const { sites = [] } = await chrome.storage.local.get('sites');
      const found = sites.find((s) => s.id === targetId);
      if (found) openModal(found);
    }
  });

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
            ? t('licenseUnlimited')
            : `${maxSites} ${t('licenseSitesUnit')}`;
        const expiryText = lic.expires_at
          ? `${t('licenseActiveUntil')}: ${lic.expires_at} (${t('licenseMonthlySub')})`
          : t('licenseLifetime');

        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(22,163,74,0.12);border:1px solid rgba(22,163,74,0.35);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseActivePrefix'))} ${escapeHtml(lic.plan_label)}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseLimitLabel'))}: ${escapeHtml(maxLabel)} ·
              ${escapeHtml(t('licenseDevicesLabel'))}: ${lic.used_activations} / ${lic.max_activations} ·
              ${escapeHtml(expiryText)}
            </span>
          </div>
        `;
      } else {
        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseFreeTitle'))}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseFreeDesc'))}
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
          showToast(t('licenseActivatedToast', [res.state.plan_label]), 'success');
          renderLicenseUI();
          renderDashboard();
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
          showToast(t('licenseRefreshedToast'), 'success');
        } else {
          showToast(res.message || 'License inactive.', 'error');
        }
        renderLicenseUI();
        renderDashboard();
      });
    }

    if (deactivateBtn) {
      deactivateBtn.addEventListener('click', async () => {
        if (!window.OWPDLicense) return;
        await window.OWPDLicense.deactivateLocal();
        if (keyInput) keyInput.value = '';
        showToast(t('licenseRemovedToast'), 'info');
        renderLicenseUI();
        renderDashboard();
      });
    }
  }

  function openModal(site) {
    const backdrop = document.getElementById('db-modal-backdrop');
    if (!backdrop) return;

    document.getElementById('modal-title').textContent = site ? site.name : t('modalNewSite');
    document.getElementById('field-id').value = site ? site.id : '';
    document.getElementById('field-name').value = site ? site.name || '' : '';
    document.getElementById('field-category').value = site ? site.category || '' : '';
    document.getElementById('field-url').value = site ? site.url || '' : 'https://';
    document.getElementById('field-username').value = site ? site.username || '' : '';
    document.getElementById('field-app-password').value = site ? site.appPassword || '' : '';
    document.getElementById('field-notes').value = site ? site.notes || '' : '';

    document.getElementById('modal-delete-btn').hidden = !site;
    document.getElementById('modal-check-btn').hidden = !site;

    renderLiveDetails(site);
    renderModalBackupSection(site);

    backdrop.classList.add('is-open', 'open');
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: Database (.sql.gz) & Files (.zip) Backups
  // ---------------------------------------------------------------------------

  function renderModalBackupSection(site) {
    const siteForm = document.getElementById('site-form');
    const detailsEl = document.getElementById('modal-live-details');
    const anchorEl = detailsEl || siteForm;
    if (!anchorEl) return;

    let backupWrapper = document.getElementById('modal-backup-section');
    if (!backupWrapper) {
      backupWrapper = document.createElement('div');
      backupWrapper.id = 'modal-backup-section';
      if (detailsEl) {
        detailsEl.insertAdjacentElement('afterend', backupWrapper);
      } else {
        siteForm.insertAdjacentElement('beforebegin', backupWrapper);
      }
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
      <div style="margin-bottom: 1.8rem; padding: 1.2rem; border: 1px solid var(--border-color, rgba(148,163,184,0.25)); border-radius: var(--radius-md, 0.8rem); background: var(--bg-surface-alt, rgba(148,163,184,0.06));">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem;">
          <strong style="font-size: 1.35rem;">Backups</strong>
          <span class="owpd-badge owpd-badge--neutral">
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
            ? `<div style="margin-top: 0.7rem; font-size: 1.2rem; color: var(--text-muted, inherit); opacity: 0.75;">
                 Hinterlege WP-Benutzername &amp; Application Password, um Backups zu starten.
               </div>`
            : ''
        }

        <div id="modal-backup-status" style="margin-top: 0.8rem; font-size: 1.2rem; font-family: var(--font-mono, monospace);" hidden></div>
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
        closeModal();
        showToast(
          t('licenseUpgradePrompt', ['Pro']) ||
            'Backups (Database & Files) sind ab OWPD Pro verfügbar.',
          'info'
        );
        const settingsNavBtn = document.querySelector('#db-category-nav [data-filter="settings"]');
        if (settingsNavBtn) settingsNavBtn.click();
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

  function renderLiveDetails(site) {
    const box = document.getElementById('modal-live-details');
    if (!box) return;

    if (!site) {
      box.innerHTML = `<div class="owpd-hint">${escapeHtml(t('companionHint'))}</div>`;
      return;
    }

    const totalUpdates =
      (site.pluginsCount || 0) +
      (site.themesCount || 0) +
      (site.translationsCount || 0) +
      (site.coreUpdate ? 1 : 0);

    const lastCheckStr = site.lastChecked
      ? t('lastCheck', [new Date(site.lastChecked).toLocaleString()])
      : '';

    const items = [];
    if (site.coreUpdate) {
      items.push(`<li>WordPress Core → <strong>${escapeHtml(site.newWpVersion)}</strong></li>`);
    }
    (site.pluginsUpdates || []).forEach((p) => {
      items.push(`<li>Plugin: ${escapeHtml(p.name)} (${escapeHtml(p.version)} → ${escapeHtml(p.new_version)})</li>`);
    });
    (site.themesUpdates || []).forEach((th) => {
      items.push(`<li>Theme: ${escapeHtml(th.name)} (${escapeHtml(th.version)} → ${escapeHtml(th.new_version)})</li>`);
    });

    box.innerHTML = `
      <div style="font-size:1.2rem;opacity:0.75;margin-bottom:0.6rem;">${escapeHtml(lastCheckStr)}</div>
      ${
        totalUpdates > 0
          ? `<strong>${escapeHtml(t('pendingUpdatesTitle'))} (${totalUpdates})</strong><ul>${items.join('')}</ul>`
          : `<div>${escapeHtml(t('allUpToDateMsg'))}</div>`
      }
    `;
  }

  async function renderDashboard() {
    const { sites = [] } = await chrome.storage.local.get('sites');
    const statsEl = document.getElementById('db-stats');
    const gridEl = document.getElementById('db-grid');
    const query = (document.getElementById('db-search')?.value || '').trim().toLowerCase();

    const maxSites = getMaxSites();
    const maxLabel = maxSites >= 9999 ? '∞' : maxSites;
    const onlineCount = sites.filter((s) => s.status === 'online').length;
    const updatesTotal = sites.reduce(
      (sum, s) =>
        sum +
        (s.pluginsCount || 0) +
        (s.themesCount || 0) +
        (s.translationsCount || 0) +
        (s.coreUpdate ? 1 : 0),
      0
    );

    statsEl.innerHTML = `
      <div class="db-stat">
        <div class="db-stat__label">${escapeHtml(t('statTotal'))} (${escapeHtml(getLicenseState().plan_label)})</div>
        <div class="db-stat__value">${sites.length} / ${maxLabel}</div>
      </div>
      <div class="db-stat">
        <div class="db-stat__label">${escapeHtml(t('statOnline'))}</div>
        <div class="db-stat__value">${onlineCount}</div>
      </div>
      <div class="db-stat">
        <div class="db-stat__label">${escapeHtml(t('statUpdates'))}</div>
        <div class="db-stat__value">${updatesTotal}</div>
      </div>
    `;

    const filtered = sites.filter((s) => {
      const totalUpd =
        (s.pluginsCount || 0) +
        (s.themesCount || 0) +
        (s.translationsCount || 0) +
        (s.coreUpdate ? 1 : 0);

      if (currentFilter === 'updates' && totalUpd === 0) return false;
      if (
        currentFilter === 'offline' &&
        s.status !== 'offline' &&
        s.status !== 'error' &&
        s.status !== 'auth_error'
      ) {
        return false;
      }

      if (query) {
        const hay = `${s.name} ${s.url} ${s.category || ''} ${s.notes || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      gridEl.innerHTML = `<div class="owpd-empty">${escapeHtml(t('noMatchingSites'))}</div>`;
      return;
    }

    gridEl.innerHTML = filtered
      .map((site) => {
        const cleanUrl = site.url.replace(/\/$/, '');
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const totalUpdates =
          (site.pluginsCount || 0) +
          (site.themesCount || 0) +
          (site.translationsCount || 0) +
          (site.coreUpdate ? 1 : 0);

        const statusLabel =
          site.status === 'online'
            ? t('statusOnline')
            : site.status === 'auth_error'
            ? t('statusAuthError')
            : site.status === 'offline'
            ? t('statusOffline')
            : t('statusUnchecked');

        const updateBadge =
          totalUpdates === 1
            ? t('updateSingle')
            : totalUpdates > 1
            ? t('updatePlural', [String(totalUpdates)])
            : t('upToDate');

        return `
          <article class="db-card">
            <div class="db-card__top">
              <div>
                <h2 class="db-card__title">${escapeHtml(site.name)}</h2>
                <a class="db-card__url" href="${cleanUrl}" target="_blank" rel="noopener">${escapeHtml(cleanUrl.replace(/^https?:\/\//, ''))}</a>
              </div>
              <span class="owpd-badge owpd-badge--${site.status || 'neutral'}">
                <span class="owpd-dot"></span>${escapeHtml(statusLabel)}
              </span>
            </div>

            <div class="db-card__meta">
              ${site.category ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(site.category)}</span>` : ''}
              ${site.wpVersion ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>` : ''}
              ${site.phpVersion ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion.split('-')[0])}</span>` : ''}
              <span class="owpd-badge ${totalUpdates > 0 ? 'owpd-badge--updates' : 'owpd-badge--neutral'}">${escapeHtml(updateBadge)}</span>
            </div>

            <div class="db-card__actions">
              ${
                hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--success owpd-btn--sm" data-action="autologin" data-site-id="${site.id}">${escapeHtml(t('oneClickLogin'))}</button>`
                  : `<a class="owpd-btn owpd-btn--sm" href="${cleanUrl}/wp-admin/" target="_blank">WP-Admin</a>`
              }
              <a class="owpd-btn owpd-btn--sm" href="${cleanUrl}/wp-admin/update-core.php" target="_blank">${escapeHtml(t('updates'))}</a>
              ${
                site.bricksActive
                  ? `<a class="owpd-btn owpd-btn--sm" href="${cleanUrl}/?bricks=run" target="_blank">${escapeHtml(t('bricksEditor'))}</a>`
                  : ''
              }
              <button type="button" class="owpd-btn owpd-btn--sm" data-edit-site="${site.id}">${escapeHtml(t('detailsArrow'))}</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[m]));
  }
})();
