/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.0.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    SITES: 'sites',
    THEME_MODE: 'themeMode',
    ACCENT_COLOR: 'accentColor',
    NOTIFY_OFFLINE: 'notifyOffline',
    NOTIFY_UPDATES: 'notifyUpdates',
  };

  const DEFAULT_PREFS = {
    themeMode: 'system',
    accentColor: 'carbon-orange',
    notifyOffline: true,
    notifyUpdates: true,
  };

  const FALLBACK_ACCENTS = [
    { id: 'carbon-orange', i18nKey: 'accentOrange', fallback: 'Signal Orange', color: '#e8501f' },
    { id: 'electric-cobalt', i18nKey: 'accentCobalt', fallback: 'Electric Cobalt', color: '#2563eb' },
    { id: 'emerald-mint', i18nKey: 'accentEmerald', fallback: 'Emerald Terminal', color: '#059669' },
    { id: 'amber-volt', i18nKey: 'accentAmber', fallback: 'Amber Volt', color: '#d97706' },
    { id: 'cyber-violet', i18nKey: 'accentViolet', fallback: 'Hyper Violet', color: '#7c3aed' },
    { id: 'crimson-rose', i18nKey: 'accentCrimson', fallback: 'Crimson Pulse', color: '#e11d48' },
  ];

  const THEME_CYCLE = ['system', 'light', 'dark'];
  const THEME_ICONS = { system: '◐', light: '☀', dark: '☾' };

  let state = {
    sites: [],
    prefs: { ...DEFAULT_PREFS },
    filter: 'all',
    searchQuery: '',
    activeDetailSiteId: null,
    activeDetailTab: 'overview',
    sidebarCollapsed: false,
  };

  // ---------------------------------------------------------------------------
  // Storage, URL & i18n Helpers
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

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function sanitizeSafeHref(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ''));
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch (_) {
      // invalid URL
    }
    return '#';
  }

  function validateAndNormalizeSiteUrl(rawInput) {
    const trimmed = String(rawInput || '').trim().replace(/\/+$/, '');
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      throw new Error('Bitte eine gültige URL (z. B. https://example.de) eingeben.');
    }

    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.local') ||
      host.endsWith('.test');

    if (parsed.protocol === 'http:' && !isLocalHost) {
      throw new Error('Aus Sicherheitsgründen ist für Live-Websites nur https:// zulässig.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Nur http:// (lokal) und https:// URLs werden unterstützt.');
    }

    return parsed;
  }

  function getOriginPattern(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ''));
      return `${parsed.origin}/*`;
    } catch (_) {
      return null;
    }
  }

  async function requestOriginPermission(origin) {
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      return true;
    }
    try {
      return await chrome.permissions.request({ origins: [`${origin}/*`] });
    } catch (_) {
      return false;
    }
  }

  async function removeUnusedOriginPermission(deletedUrl, remainingSites) {
    if (!chrome.permissions || typeof chrome.permissions.remove !== 'function') {
      return;
    }
    const targetPattern = getOriginPattern(deletedUrl);
    if (!targetPattern) return;

    const stillUsed = (remainingSites || []).some(
      (s) => getOriginPattern(s.url) === targetPattern
    );
    if (stillUsed) return;

    try {
      await chrome.permissions.remove({ origins: [targetPattern] });
    } catch (_) {
      // Optional permissions API kann bei festen Manifest-Host-Permissions ablehnen
    }
  }

  async function getMissingOriginPatterns(sitesList) {
    if (!chrome.permissions || typeof chrome.permissions.contains !== 'function') {
      return [];
    }
    const uniquePatterns = Array.from(
      new Set((sitesList || []).map((s) => getOriginPattern(s.url)).filter(Boolean))
    );
    const missing = [];
    for (const pattern of uniquePatterns) {
      try {
        const granted = await chrome.permissions.contains({ origins: [pattern] });
        if (!granted) {
          missing.push(pattern);
        }
      } catch (_) {
        // ignore invalid pattern
      }
    }
    return missing;
  }

  function renderPermissionPromptBanner(missingPatterns) {
    const existing = document.getElementById('owpd-permission-banner');
    if (!missingPatterns || missingPatterns.length === 0) {
      if (existing) existing.remove();
      return;
    }

    const hostContainer = document.querySelector('#db-sites-view') || document.body;
    let banner = existing;
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'owpd-permission-banner';
      banner.style.cssText =
        'margin:0 0 1.4rem;padding:1rem 1.4rem;border-radius:0.8rem;background:rgba(232,80,31,0.12);border:1px solid rgba(232,80,31,0.4);display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;font-size:1.3rem;';
      const statsEl = document.getElementById('db-stats');
      if (statsEl && statsEl.parentElement === hostContainer) {
        hostContainer.insertBefore(banner, statsEl);
      } else {
        hostContainer.prepend(banner);
      }
    }

    banner.innerHTML = `
      <span>
        <strong>${escapeHtml(t('permMissingTitle', 'Website-Berechtigungen erforderlich'))}:</strong>
        ${escapeHtml(
          t(
            'permMissingDesc',
            'Für $1 importierte Website(s) fehlt noch die Browser-Zugriffsfreigabe.',
            [missingPatterns.length]
          )
        )}
      </span>
      <button type="button" id="owpd-btn-grant-missing-perms" class="owpd-btn owpd-btn--sm owpd-btn--primary">
        ${escapeHtml(t('permGrantBtn', 'Berechtigungen jetzt freigeben'))}
      </button>
    `;

    document.getElementById('owpd-btn-grant-missing-perms')?.addEventListener('click', async () => {
      if (!chrome.permissions || typeof chrome.permissions.request !== 'function') return;
      try {
        const granted = await chrome.permissions.request({ origins: missingPatterns });
        if (granted) {
          banner.remove();
          showToast(t('permGrantedToast', 'Website-Berechtigungen freigegeben.'), 'success');
          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        } else {
          showToast(t('permDeniedToast', 'Berechtigungen wurden nicht erteilt.'), 'error');
        }
      } catch (err) {
        showToast(err.message || 'Permission request failed.', 'error');
      }
    });
  }

  async function refreshMissingPermissionsUI() {
    const missing = await getMissingOriginPatterns(state.sites);
    renderPermissionPromptBanner(missing);
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 MB';
    const mb = num / (1024 * 1024);
    return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
  }

  function debounce(fn, delayMs = 150) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delayMs);
    };
  }

  // ---------------------------------------------------------------------------
  // Sidebar Collapse Control
  // ---------------------------------------------------------------------------

  function setSidebarCollapsed(collapsed) {
    state.sidebarCollapsed = Boolean(collapsed);
    const layout = document.getElementById('db-layout');
    const toggleBtn = document.getElementById('db-sidebar-toggle');
    if (layout) {
      layout.classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
    }
    if (toggleBtn) {
      toggleBtn.textContent = state.sidebarCollapsed ? '»' : '«';
      toggleBtn.setAttribute('aria-expanded', String(!state.sidebarCollapsed));
      toggleBtn.title = state.sidebarCollapsed
        ? t('expandSidebar', 'Sidebar aufklappen')
        : t('collapseSidebar', 'Sidebar einklappen');
    }
  }

  // ---------------------------------------------------------------------------
  // Globaler Backup-Status (Topbar-Pill & Detail-Sync)
  // ---------------------------------------------------------------------------

  function ensureTopbarBackupPill() {
    let pill = document.getElementById('owpd-topbar-backup-pill');
    if (pill) return pill;

    const sitesTopbar = document.querySelector('#db-sites-view .db-topbar');
    const checkAllBtn = document.getElementById('db-check-all');
    const targetParent = checkAllBtn?.parentElement || sitesTopbar;
    if (!targetParent) return null;

    pill = document.createElement('button');
    pill.type = 'button';
    pill.id = 'owpd-topbar-backup-pill';
    pill.className = 'owpd-btn owpd-btn--sm';
    pill.style.cssText =
      'display:none;align-items:center;gap:0.6rem;max-width:30rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;';
    pill.title = t('backupTopbarPillTitle', 'Click to open site details');

    pill.addEventListener('click', () => {
      const targetId = pill.dataset.siteId;
      if (!targetId) return;
      const targetSite = state.sites.find((s) => s.id === targetId);
      if (targetSite) {
        openSiteDetail(targetSite, { tab: 'backups' });
      }
    });

    if (checkAllBtn && checkAllBtn.parentElement === targetParent) {
      targetParent.insertBefore(pill, checkAllBtn);
    } else {
      targetParent.appendChild(pill);
    }

    return pill;
  }

  function renderGlobalBackupPill(allJobs) {
    const pill = ensureTopbarBackupPill();
    if (!pill) return;

    const jobs = Array.isArray(allJobs)
      ? allJobs
      : window.OWPDBackup && typeof window.OWPDBackup.getActiveJobs === 'function'
      ? window.OWPDBackup.getActiveJobs()
      : [];

    if (!jobs.length) {
      pill.style.display = 'none';
      pill.dataset.siteId = '';
      return;
    }

    const runningJobs = jobs.filter((j) => j.status === 'running');
    const primary = runningJobs[0] || jobs[jobs.length - 1];
    const typeLabel = primary.type === 'db' ? 'DB' : 'ZIP';

    pill.dataset.siteId = primary.siteId;
    pill.style.display = 'inline-flex';

    if (primary.status === 'running') {
      const extra = runningJobs.length > 1 ? ` (+${runningJobs.length - 1})` : '';
      pill.style.borderColor = 'var(--accent, #e8501f)';
      pill.style.color = '';
      pill.innerHTML =
        `<span style="display:inline-block;width:0.7rem;height:0.7rem;border-radius:50%;background:var(--accent, #e8501f);flex-shrink:0;"></span>` +
        `<span>Backup (${typeLabel}): <strong>${escapeHtml(primary.siteName)}</strong> · ${Number(primary.percent) || 0}%${extra}</span>`;
    } else if (primary.status === 'done') {
      pill.style.borderColor = 'var(--success, #16a34a)';
      pill.style.color = 'var(--success, #16a34a)';
      pill.textContent = t(
        'backupTopbarDone',
        '✓ Backup ($1) finished: $2',
        [typeLabel, primary.siteName]
      );
    } else {
      pill.style.borderColor = 'var(--danger, #dc2626)';
      pill.style.color = 'var(--danger, #dc2626)';
      pill.textContent = t(
        'backupTopbarError',
        '✕ Backup ($1) failed: $2',
        [typeLabel, primary.siteName]
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Lizenz-Helper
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
    const bg =
      type === 'error'
        ? '#dc2626'
        : type === 'warning'
        ? '#d97706'
        : type === 'success'
        ? '#16a34a'
        : '#1e293b';
    toast.style.cssText = `background:${bg};color:#fff;padding:0.9rem 1.4rem;border-radius:0.8rem;font-size:1.3rem;box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:34rem;line-height:1.4;`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => toast.remove(), 4800);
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
  // Deep-Link Handler (#site=<id> oder #site=<id>&sec=1)
  // ---------------------------------------------------------------------------

  function handleDeepLink() {
    if (window.location.hash.startsWith('#site=')) {
      const rawHash = window.location.hash.slice(6);
      const [encodedId, queryPart] = rawHash.split('&');
      const targetId = decodeURIComponent(encodedId);
      const found = state.sites.find((s) => s.id === targetId);
      if (found) {
        openSiteDetail(found, { tab: queryPart === 'sec=1' ? 'security' : 'overview' });
      }
    }
  }

  function renderDetailFileManagerSection(site) {
    if (!window.OWPDFileManager || typeof window.OWPDFileManager.renderSection !== 'function') {
      return;
    }
    window.OWPDFileManager.renderSection(site, {
      isPro: hasProOrUltimate(),
      accentColor: getActiveAccentHex(),
      promptUpgrade,
      showToast,
    });
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    if (window.OWPDBackup && typeof window.OWPDBackup.subscribe === 'function') {
      window.OWPDBackup.subscribe((changedJob, allJobs) => {
        renderGlobalBackupPill(allJobs);
        if (
          state.activeDetailSiteId &&
          (!changedJob || changedJob.siteId === state.activeDetailSiteId)
        ) {
          const activeSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (activeSite && typeof activeSite._syncBackupJobUI === 'function') {
            activeSite._syncBackupJobUI(changedJob || window.OWPDBackup.getJob(activeSite.id));
          }
        }
      });
    }

    window.addEventListener('owpd:license-changed', async () => {
      renderLicenseUI();
      renderStats();
      renderGrid();
      await refreshMissingPermissionsUI();
      if (state.activeDetailSiteId) {
        const currentSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
        if (currentSite) {
          renderDetailHeaderAndOverview(currentSite);
          renderDetailUpdatesSection(currentSite);
          renderDetailSecuritySection(currentSite);
          renderDetailBackupSection(currentSite);
          renderDetailFileManagerSection(currentSite);
        }
      }
    });

    window.addEventListener('hashchange', handleDeepLink);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      if (changes[STORAGE_KEYS.SITES]) {
        state.sites = Array.isArray(changes[STORAGE_KEYS.SITES].newValue)
          ? changes[STORAGE_KEYS.SITES].newValue
          : [];
        renderStats();
        renderGrid();
        refreshMissingPermissionsUI();
        if (state.activeDetailSiteId) {
          const updatedSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (updatedSite) {
            renderDetailHeaderAndOverview(updatedSite);
            renderDetailUpdatesSection(updatedSite);
            renderDetailSecuritySection(updatedSite);
          }
        }
      }

      if (changes[STORAGE_KEYS.THEME_MODE] || changes[STORAGE_KEYS.ACCENT_COLOR]) {
        if (changes[STORAGE_KEYS.THEME_MODE]) {
          state.prefs.themeMode = changes[STORAGE_KEYS.THEME_MODE].newValue || 'system';
        }
        if (changes[STORAGE_KEYS.ACCENT_COLOR]) {
          state.prefs.accentColor = changes[STORAGE_KEYS.ACCENT_COLOR].newValue || 'carbon-orange';
        }
        syncThemeAndAccentUI();
        if (state.activeDetailSiteId) {
          const currentSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (currentSite) {
            renderDetailSecuritySection(currentSite);
            renderDetailBackupSection(currentSite);
            renderDetailFileManagerSection(currentSite);
          }
        }
      }
    });

    await loadData();
    syncThemeAndAccentUI();
    bindNavigation();
    bindTopbarAndDetailView();
    bindSettingsControls();
    bindLicenseControls();
    bindJsonExportImportControls();

    renderLicenseUI();
    renderStats();
    renderGrid();
    renderGlobalBackupPill();
    await refreshMissingPermissionsUI();
    handleDeepLink();
  });

  async function loadData() {
    const data = await storageGet([
      STORAGE_KEYS.SITES,
      STORAGE_KEYS.THEME_MODE,
      STORAGE_KEYS.ACCENT_COLOR,
      STORAGE_KEYS.NOTIFY_OFFLINE,
      STORAGE_KEYS.NOTIFY_UPDATES,
    ]);

    const rawSites = Array.isArray(data[STORAGE_KEYS.SITES]) ? data[STORAGE_KEYS.SITES] : [];

    // Einmalige Bereinigung alter installedPlugins-/installedThemes-Altlasten im Storage
    let hadLegacyBlobs = false;
    state.sites = rawSites.map((site) => {
      if (!site || typeof site !== 'object') return site;
      if ('installedPlugins' in site || 'installedThemes' in site) {
        hadLegacyBlobs = true;
        const cleaned = { ...site };
        delete cleaned.installedPlugins;
        delete cleaned.installedThemes;
        return cleaned;
      }
      return site;
    });

    if (hadLegacyBlobs) {
      await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
    }

    state.prefs = {
      themeMode: data[STORAGE_KEYS.THEME_MODE] || DEFAULT_PREFS.themeMode,
      accentColor: data[STORAGE_KEYS.ACCENT_COLOR] || DEFAULT_PREFS.accentColor,
      notifyOffline:
        data[STORAGE_KEYS.NOTIFY_OFFLINE] !== undefined
          ? Boolean(data[STORAGE_KEYS.NOTIFY_OFFLINE])
          : DEFAULT_PREFS.notifyOffline,
      notifyUpdates:
        data[STORAGE_KEYS.NOTIFY_UPDATES] !== undefined
          ? Boolean(data[STORAGE_KEYS.NOTIFY_UPDATES])
          : DEFAULT_PREFS.notifyUpdates,
    };
  }

  // ---------------------------------------------------------------------------
  // Theme & Akzentfarben
  // ---------------------------------------------------------------------------

  function getAccentOptions() {
    if (window.OWPD_ACCENTS && typeof window.OWPD_ACCENTS === 'object') {
      return Object.entries(window.OWPD_ACCENTS).map(([id, cfg]) => ({
        id,
        i18nKey: cfg.labelKey || cfg.i18nKey || '',
        fallback: cfg.label || cfg.name || id,
        color: cfg.swatch || cfg.primary || cfg.light?.primary || '#e8501f',
      }));
    }
    return FALLBACK_ACCENTS;
  }

  function getActiveAccentHex() {
    const currentId = state.prefs.accentColor || 'carbon-orange';
    const match = getAccentOptions().find((opt) => opt.id === currentId);
    return match ? match.color : '#e8501f';
  }

  function renderAccentSwatches() {
    const grid = document.getElementById('settings-accent-grid');
    if (!grid) return;

    const currentAccent = state.prefs.accentColor || 'carbon-orange';
    const options = getAccentOptions();

    grid.innerHTML = options
      .map((opt) => {
        const isActive = opt.id === currentAccent;
        const label = opt.i18nKey ? t(opt.i18nKey, opt.fallback) : opt.fallback;
        return `
          <button
            type="button"
            class="owpd-swatch-btn ${isActive ? 'owpd-swatch-btn--active' : ''}"
            data-accent="${escapeHtml(opt.id)}"
          >
            <span class="owpd-swatch-btn__dot" style="background-color:${escapeHtml(opt.color)};"></span>
            <span>${escapeHtml(label)}</span>
          </button>
        `;
      })
      .join('');
  }

  function syncThemeAndAccentUI() {
    if (typeof window.applyThemeAndAccent === 'function') {
      window.applyThemeAndAccent(state.prefs.themeMode, state.prefs.accentColor);
    } else if (window.OWPDThemes && typeof window.OWPDThemes.applyTheme === 'function') {
      window.OWPDThemes.applyTheme(state.prefs.themeMode, state.prefs.accentColor);
    } else {
      document.documentElement.dataset.theme = state.prefs.themeMode;
      document.documentElement.dataset.accent = state.prefs.accentColor;
    }

    const themeToggle = document.getElementById('db-theme-toggle');
    if (themeToggle) {
      themeToggle.textContent = THEME_ICONS[state.prefs.themeMode] || '◐';
      themeToggle.title = `${t('toggleTheme', 'Switch theme')} (${t('theme_' + state.prefs.themeMode, state.prefs.themeMode)})`;
    }

    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      const active = btn.dataset.themeChoice === state.prefs.themeMode;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('owpd-segmented__btn--active', active);
    });

    renderAccentSwatches();
  }

  // ---------------------------------------------------------------------------
  // Lizenz-UI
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
              ${escapeHtml(t('licenseDevicesLabel', 'Devices'))}: ${Number(lic.used_activations) || 0} / ${Number(lic.max_activations) || 0} ·
              ${escapeHtml(expiryText)}
            </span>
          </div>
        `;
      } else {
        statusBox.innerHTML = `
          <div style="padding:1rem 1.2rem;border-radius:0.8rem;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.25);font-size:1.3rem;">
            <strong>${escapeHtml(t('licenseFreeTitle', 'Plan: OWPD Free (max. 3 sites)'))}</strong><br>
            <span style="opacity:0.85;font-size:1.2rem;">
              ${escapeHtml(t('licenseFreeDesc', 'Upgrade with a monthly Ko-fi Membership to Pro (6 sites + DB & Files Backups + Security Audit) or Ultimate (Unlimited sites + all Pro features).'))}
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
          await refreshMissingPermissionsUI();
          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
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
    state.activeDetailSiteId = null;

    setSidebarCollapsed(false);

    if (window.location.hash.startsWith('#site=')) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.classList.toggle('db-nav__item--active', btn.dataset.filter === filter);
    });

    const sitesView = document.getElementById('db-sites-view');
    const detailView = document.getElementById('db-detail-view');
    const settingsView = document.getElementById('db-settings-view');

    if (detailView) detailView.hidden = true;

    if (filter === 'settings') {
      if (sitesView) sitesView.hidden = true;
      if (settingsView) settingsView.hidden = false;
      renderLicenseUI();
    } else {
      if (sitesView) sitesView.hidden = false;
      if (settingsView) settingsView.hidden = true;
      renderGrid();
      refreshMissingPermissionsUI();
    }
  }

  function closeSiteDetail() {
    switchView(state.filter === 'settings' ? 'all' : state.filter);
  }

  function bindNavigation() {
    document.querySelectorAll('#db-category-nav .db-nav__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.filter || 'all');
      });
    });

    const sidebarToggle = document.getElementById('db-sidebar-toggle');
    if (sidebarToggle) {
      sidebarToggle.addEventListener('click', () => {
        setSidebarCollapsed(!state.sidebarCollapsed);
      });
    }

    const themeToggle = document.getElementById('db-theme-toggle');
    if (themeToggle) {
      themeToggle.addEventListener('click', async () => {
        const next = THEME_CYCLE[(THEME_CYCLE.indexOf(state.prefs.themeMode) + 1) % THEME_CYCLE.length];
        state.prefs.themeMode = next;
        await storageSet({ [STORAGE_KEYS.THEME_MODE]: next });
        syncThemeAndAccentUI();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Detail Sub-Navigation Tabs
  // ---------------------------------------------------------------------------

  function switchDetailTab(tabName) {
    state.activeDetailTab = tabName;

    document.querySelectorAll('#db-detail-subnav .owpd-detail-subnav__item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.detailTab === tabName);
    });

    document.querySelectorAll('#db-detail-view .owpd-detail-tab-panel').forEach((panel) => {
      panel.hidden = panel.dataset.detailPanel !== tabName;
    });
  }

  function updateDetailSubnavAvailability(isNewSite) {
    const subnav = document.getElementById('db-detail-subnav');
    if (!subnav) return;

    subnav.querySelectorAll('.owpd-detail-subnav__item').forEach((btn) => {
      const tab = btn.dataset.detailTab;
      if (isNewSite && tab !== 'settings') {
        btn.disabled = true;
        btn.style.opacity = '0.45';
        btn.style.cursor = 'not-allowed';
      } else {
        btn.disabled = false;
        btn.style.opacity = '';
        btn.style.cursor = '';
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Topbar, Suche & Detail-View
  // ---------------------------------------------------------------------------

  function bindTopbarAndDetailView() {
    const searchInput = document.getElementById('db-search');
    if (searchInput) {
      const handleSearch = debounce((val) => {
        state.searchQuery = val.trim().toLowerCase();
        renderGrid();
      }, 150);

      searchInput.addEventListener('input', (e) => {
        handleSearch(e.target.value);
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
        openSiteDetail(null, { tab: 'settings' });
      });
    }

    const checkAllBtn = document.getElementById('db-check-all');
    if (checkAllBtn) {
      checkAllBtn.addEventListener('click', async () => {
        checkAllBtn.disabled = true;
        const origText = checkAllBtn.textContent;
        checkAllBtn.textContent = t('checkingAll', 'Checking all...');
        await chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
        checkAllBtn.disabled = false;
        checkAllBtn.textContent = origText;
      });
    }

    const backBtn = document.getElementById('db-detail-back');
    if (backBtn) {
      backBtn.addEventListener('click', closeSiteDetail);
    }

    document.querySelectorAll('#db-detail-subnav .owpd-detail-subnav__item').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        switchDetailTab(btn.dataset.detailTab || 'overview');
      });
    });

    document.addEventListener('keydown', (e) => {
      const detailView = document.getElementById('db-detail-view');
      if (e.key === 'Escape' && detailView && !detailView.hidden) {
        closeSiteDetail();
      }
    });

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

        let parsedUrl;
        try {
          parsedUrl = validateAndNormalizeSiteUrl(document.getElementById('field-url').value);
        } catch (err) {
          showToast(err.message, 'error');
          return;
        }

        const cleanUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
        await requestOriginPermission(parsedUrl.origin);

        const existing = id ? state.sites.find((s) => s.id === id) : null;
        const finalId = id || 'site-' + Date.now().toString(36);

        const siteData = {
          ...(existing || {}),
          id: finalId,
          name: document.getElementById('field-name').value.trim() || cleanUrl,
          category: document.getElementById('field-category').value.trim(),
          url: cleanUrl,
          username: document.getElementById('field-username').value.trim(),
          appPassword: document.getElementById('field-app-password').value.trim(),
          notes: document.getElementById('field-notes').value.trim(),
          updatedAt: Date.now(),
        };

        const latestData = await storageGet([STORAGE_KEYS.SITES]);
        const currentSites = Array.isArray(latestData[STORAGE_KEYS.SITES]) ? latestData[STORAGE_KEYS.SITES] : state.sites;

        if (id) {
          const idx = currentSites.findIndex((s) => s.id === id);
          if (idx !== -1) {
            currentSites[idx] = { ...currentSites[idx], ...siteData };
          } else {
            currentSites.push(siteData);
          }
        } else {
          siteData.createdAt = Date.now();
          currentSites.push(siteData);
        }

        state.sites = currentSites;
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (existing && existing.url && existing.url !== cleanUrl) {
          await removeUnusedOriginPermission(existing.url, state.sites);
        }
        renderStats();
        renderGrid();
        await refreshMissingPermissionsUI();
        openSiteDetail(siteData, { tab: id ? state.activeDetailTab : 'overview' });
        showToast(t('save', 'Saved'), 'success');
        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: finalId });
      });
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        if (
          window.OWPDBackup &&
          typeof window.OWPDBackup.isSiteRunning === 'function' &&
          window.OWPDBackup.isSiteRunning(id)
        ) {
          showToast(
            t('backupCannotDeleteRunning', 'A backup is currently running for this site.'),
            'error'
          );
          return;
        }
        if (!confirm(t('confirmDelete', 'Really delete this installation?'))) return;
        const latestData = await storageGet([STORAGE_KEYS.SITES]);
        const currentSites = Array.isArray(latestData[STORAGE_KEYS.SITES]) ? latestData[STORAGE_KEYS.SITES] : state.sites;
        const deletedSite = currentSites.find((s) => s.id === id);
        state.sites = currentSites.filter((s) => s.id !== id);
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        if (deletedSite && deletedSite.url) {
          await removeUnusedOriginPermission(deletedSite.url, state.sites);
        }
        closeSiteDetail();
        renderStats();
        renderGrid();
        await refreshMissingPermissionsUI();
        showToast(t('deleteSite', 'Delete installation'), 'info');
      });
    }

    const checkBtn = document.getElementById('modal-check-btn');
    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id) return;
        checkBtn.disabled = true;
        const origText = checkBtn.textContent;
        checkBtn.textContent = t('testingStatus', 'Checking...');
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: id });
        checkBtn.disabled = false;
        checkBtn.textContent = origText;
        if (res && res.site) {
          openSiteDetail(res.site, { tab: state.activeDetailTab });
        }
      });
    }

    document.body.addEventListener('click', (e) => {
      const proUpsellBtn = e.target.closest('[data-action="upsell-security"]');
      if (proUpsellBtn) {
        promptUpgrade(t('securityAuditTitle', 'Security Audit (WPVulnerability)'), 'Pro');
        return;
      }

      const secBadgeBtn = e.target.closest('[data-open-security]');
      if (secBadgeBtn) {
        const siteId = secBadgeBtn.dataset.openSecurity;
        const site = state.sites.find((s) => s.id === siteId);
        if (site) openSiteDetail(site, { tab: 'security' });
        return;
      }

      const detailsBtn = e.target.closest('[data-open-details], [data-edit-site], [data-action="edit"], [data-action="details"]');
      if (detailsBtn) {
        const siteId = detailsBtn.dataset.openDetails || detailsBtn.dataset.editSite || detailsBtn.dataset.id;
        const site = state.sites.find((s) => s.id === siteId);
        if (site) openSiteDetail(site, { tab: 'overview' });
        return;
      }

      const loginBtn = e.target.closest('[data-action="autologin"]');
      if (loginBtn) {
        const siteId = loginBtn.dataset.siteId || loginBtn.dataset.id;
        const origText = loginBtn.textContent;
        loginBtn.disabled = true;
        loginBtn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId }, (res) => {
          loginBtn.disabled = false;
          loginBtn.textContent = origText;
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
  }

  function renderDetailHeaderAndOverview(site) {
    const badgesEl = document.getElementById('modal-header-badges');
    const overviewEl = document.getElementById('modal-overview-details');
    const updatesSubnavBadge = document.getElementById('subnav-badge-updates');
    const securitySubnavBadge = document.getElementById('subnav-badge-security');

    if (!site || !site.id) {
      if (badgesEl) badgesEl.innerHTML = '';
      if (overviewEl) overviewEl.innerHTML = '';
      return;
    }

    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';
    const updatesTotal = getTotalUpdatesCount(site);
    const vulnsTotal = getSiteVulnCount(site);

    if (updatesSubnavBadge) {
      updatesSubnavBadge.textContent = String(updatesTotal);
      updatesSubnavBadge.className = `owpd-badge ${
        updatesTotal > 0 ? 'owpd-badge--updates' : 'owpd-badge--neutral'
      }`;
    }

    if (securitySubnavBadge) {
      securitySubnavBadge.textContent = hasProOrUltimate() ? String(vulnsTotal) : 'PRO';
      securitySubnavBadge.className = `owpd-badge ${
        !hasProOrUltimate()
          ? 'owpd-badge--neutral'
          : vulnsTotal > 0
          ? 'owpd-badge--danger'
          : 'owpd-badge--online'
      }`;
    }

    const statusBadge = renderStatusBadge(site);
    const wpBadge = site.wpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
      : '';
    const phpBadge = site.phpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
      : '';
    const bricksBadge = site.bricksActive
      ? `<span class="owpd-badge owpd-badge--neutral">Bricks${site.bricksVersion ? ` ${escapeHtml(site.bricksVersion)}` : ''}</span>`
      : '';
    const lastCheckBadge = `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(
      t('lastCheck', 'Letzter Check: $1', [formattedDate])
    )}</span>`;

    if (badgesEl) {
      badgesEl.innerHTML = `${statusBadge}${wpBadge}${phpBadge}${bricksBadge}${lastCheckBadge}`;
    }

    if (overviewEl) {
      const cleanUrl = site.url.replace(/\/+$/, '');
      const safeCleanHref = sanitizeSafeHref(`${cleanUrl}/`);
      const companionBadge = site.companionActive
        ? `<span class="owpd-badge owpd-badge--online">OWPD Companion aktiv</span>`
        : `<span class="owpd-badge owpd-badge--neutral">Nur HTTP-Check</span>`;

      overviewEl.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.6rem;">
            <div>
              <strong style="font-size: 1.45rem;">${escapeHtml(t('detailOverviewTitle', 'Installations-Übersicht'))}</strong>
              <div style="font-size: 1.2rem; color: var(--text-muted); margin-top: 0.2rem;">
                <a href="${escapeHtml(safeCleanHref)}" target="_blank" rel="noopener" style="color: inherit; font-family: var(--font-mono);">${escapeHtml(cleanUrl)}</a>
                ${site.category ? ` · <span style="color: var(--primary); font-family: var(--font-mono); text-transform: uppercase;">${escapeHtml(site.category)}</span>` : ''}
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 0.8rem;">
              ${companionBadge}
              <button type="button" id="overview-btn-refresh" class="owpd-btn owpd-btn--sm">↻ ${escapeHtml(t('testStatusNow', 'Jetzt prüfen'))}</button>
            </div>
          </div>

          <div class="owpd-sec-kpis" style="margin-bottom: 1.8rem;">
            <div class="owpd-sec-kpi" style="cursor: pointer;" data-jump-tab="updates">
              <div class="owpd-sec-kpi__label">${escapeHtml(t('detailTabUpdates', 'Updates'))}</div>
              <div class="owpd-sec-kpi__val" style="color: ${updatesTotal > 0 ? 'var(--warning)' : 'var(--success)'};">${Number(updatesTotal) || 0}</div>
            </div>
            <div class="owpd-sec-kpi" style="cursor: pointer;" data-jump-tab="security">
              <div class="owpd-sec-kpi__label">${escapeHtml(t('detailTabSecurity', 'Sicherheit'))}</div>
              <div class="owpd-sec-kpi__val" style="color: ${!hasProOrUltimate() ? 'var(--text-muted)' : vulnsTotal > 0 ? 'var(--danger)' : 'var(--success)'};">${hasProOrUltimate() ? `${Number(vulnsTotal) || 0} Vulns` : 'PRO'}</div>
            </div>
            <div class="owpd-sec-kpi">
              <div class="owpd-sec-kpi__label">WordPress / PHP</div>
              <div class="owpd-sec-kpi__val">${escapeHtml(site.wpVersion || '–')} / ${escapeHtml(site.phpVersion || '–')}</div>
            </div>
            <div class="owpd-sec-kpi">
              <div class="owpd-sec-kpi__label">HTTP Status</div>
              <div class="owpd-sec-kpi__val">${escapeHtml(site.httpCode ? String(site.httpCode) : '–')}</div>
            </div>
          </div>

          <div style="display: flex; flex-direction: column; flex: 1; padding: 1.4rem; background: var(--bg-surface-alt); border: 1px solid var(--border-color); border-radius: var(--radius-md);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.8rem;">
              <strong style="font: 500 1.05rem var(--font-mono); letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted);">${escapeHtml(t('labelNotes', 'Notizen'))}</strong>
              <button type="button" class="owpd-btn owpd-btn--sm" data-jump-tab="settings">${escapeHtml(t('edit', 'Bearbeiten'))}</button>
            </div>
            <div style="font-size: 1.3rem; white-space: pre-wrap; color: ${site.notes ? 'var(--text-main)' : 'var(--text-muted)'};">
              ${site.notes ? escapeHtml(site.notes) : escapeHtml(t('noNotesHint', 'Keine Notizen hinterlegt.'))}
            </div>
          </div>
        </div>
      `;

      overviewEl.querySelectorAll('[data-jump-tab]').forEach((el) => {
        el.addEventListener('click', () => switchDetailTab(el.dataset.jumpTab));
      });

      document.getElementById('overview-btn-refresh')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
        btn.disabled = false;
        if (res && res.site) {
          openSiteDetail(res.site, { tab: state.activeDetailTab });
        }
      });
    }
  }

  function renderDetailUpdatesSection(site) {
  const detailsEl = document.getElementById('modal-live-details');
  if (!detailsEl) return;

  if (!site || !site.id) {
    detailsEl.innerHTML = '';
    return;
  }

  if (window.OWPDUpdater && typeof window.OWPDUpdater.renderSection === 'function') {
    window.OWPDUpdater.renderSection(detailsEl, site, {
      hasPro: hasProOrUltimate(),
      onPromptUpgrade: (label, requiredPlan) => promptUpgrade(label, requiredPlan),
      onNotify: (msg, type) => showToast(msg, type),
      onSiteUpdated: (updatedSite) => {
        if (updatedSite && updatedSite.id === state.activeDetailSiteId) {
          openSiteDetail(updatedSite, { tab: 'updates' });
        }
      },
    });
  }
}
    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';

    if (!site.companionActive) {
      detailsEl.innerHTML = `
        <div class="owpd-detail-card">
          <strong style="font-size: 1.45rem; margin-bottom: 0.8rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
          <div style="font-size: 1.3rem; color: var(--text-muted);">
            ${escapeHtml(t('companionHint', 'Connect OWPD Companion with an Application Password to view live updates, security audits, and create backups.'))}
          </div>
        </div>
      `;
      return;
    }

    const coreItem = site.coreUpdate
      ? `<li><span><strong>WordPress Core</strong></span><span>${escapeHtml(site.wpVersion)} → <strong>${escapeHtml(site.newWpVersion)}</strong></span></li>`
      : '';

    const pluginItems = (site.pluginsUpdates || [])
      .map((p) => `<li><span>Plugin: <strong>${escapeHtml(p.name)}</strong></span><span>${escapeHtml(p.version)} → <strong>${escapeHtml(p.new_version)}</strong></span></li>`)
      .join('');

    const themeItems = (site.themesUpdates || [])
      .map((tItem) => `<li><span>Theme: <strong>${escapeHtml(tItem.name)}</strong></span><span>${escapeHtml(tItem.version)} → <strong>${escapeHtml(tItem.new_version)}</strong></span></li>`)
      .join('');

    const translationItems = (site.translationsUpdates || [])
      .map((tr) => {
        const targetName = tr.slug ? `${tr.slug} (${tr.type || 'plugin'})` : 'WordPress Core';
        return `<li><span>Translation: <strong>${escapeHtml(targetName)}</strong> [${escapeHtml(tr.language)}]</span><span>→ <strong>${escapeHtml(tr.version || 'neu')}</strong></span></li>`;
      })
      .join('');

    const allItems = coreItem + pluginItems + themeItems + translationItems;

    detailsEl.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.4rem;">
          <div>
            <strong style="font-size: 1.45rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
            <div style="font-size: 1.2rem; color: var(--text-muted); margin-top: 0.2rem;">
              ${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}
            </div>
          </div>
          <button type="button" id="updates-btn-refresh" class="owpd-btn owpd-btn--sm">↻ ${escapeHtml(t('testStatusNow', 'Jetzt prüfen'))}</button>
        </div>
        ${
          allItems
            ? `<ul class="owpd-update-list">${allItems}</ul>`
            : `<div style="color: var(--success); font-size: 1.3rem;">✓ ${escapeHtml(t('allUpToDateMsg', 'Alles ist auf dem neuesten Stand.'))}</div>`
        }
      </div>
    `;

    document.getElementById('updates-btn-refresh')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
      btn.disabled = false;
      if (res && res.site) {
        openSiteDetail(res.site, { tab: 'updates' });
      }
    });
  }

  function openSiteDetail(site = null, options = {}) {
    const sitesView = document.getElementById('db-sites-view');
    const settingsView = document.getElementById('db-settings-view');
    const detailView = document.getElementById('db-detail-view');
    if (!detailView) return;

    state.activeDetailSiteId = site ? site.id : null;

    setSidebarCollapsed(true);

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

    const topbarActions = document.getElementById('detail-topbar-actions');
    if (topbarActions) {
      if (site && site.url) {
        const cleanUrl = site.url.replace(/\/+$/, '');
        const safeAdminHref = sanitizeSafeHref(`${cleanUrl}/wp-admin/`);
        const safeFrontHref = sanitizeSafeHref(`${cleanUrl}/`);
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        topbarActions.innerHTML = `
          ${
            hasAutoLogin
              ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
              : ''
          }
          <a href="${escapeHtml(safeAdminHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('adminShort', 'Admin'))}</a>
          <a href="${escapeHtml(safeFrontHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">Frontend ↗</a>
        `;
      } else {
        topbarActions.innerHTML = '';
      }
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    const checkBtn = document.getElementById('modal-check-btn');
    if (deleteBtn) deleteBtn.hidden = !site;
    if (checkBtn) checkBtn.hidden = !site;

    updateDetailSubnavAvailability(!site);
    renderDetailHeaderAndOverview(site);
    renderDetailUpdatesSection(site);
    renderDetailSecuritySection(site);
    renderDetailBackupSection(site);
    renderDetailFileManagerSection(site);

    const targetTab = !site
      ? 'settings'
      : options.scrollToSecurity
      ? 'security'
      : options.tab || 'overview';
    switchDetailTab(targetTab);

    if (sitesView) sitesView.hidden = true;
    if (settingsView) settingsView.hidden = true;
    detailView.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: WPVulnerability Security Audit
  // ---------------------------------------------------------------------------

  function renderDetailSecuritySection(site) {
    const secWrapper = document.getElementById('modal-security-section');
    if (!secWrapper) return;

    if (!site || !site.id) {
      secWrapper.innerHTML = '';
      return;
    }

    const isPro = hasProOrUltimate();
    const accentColor = getActiveAccentHex();

    if (!isPro) {
      secWrapper.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem; gap: 0.8rem;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('securityAuditTitle', 'Security & Vulnerabilities'))}</strong>
            <span class="owpd-badge" style="background: color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 16%, transparent); color: var(--accent, ${escapeHtml(accentColor)}); border: 1px solid color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 45%, transparent); font-weight: 600;">Pro Feature</span>
          </div>
          <p style="margin: 0 0 1.4rem; font-size: 1.3rem; color: var(--text-muted);">
            ${escapeHtml(t('securityProTeaserDesc', 'Automatically scan WordPress Core, all installed plugins, and themes against the WPVulnerability database (CVE & CVSS scores).'))}
          </p>
          <div>
            <button type="button" id="modal-btn-unlock-security" class="owpd-btn owpd-btn--sm owpd-btn--primary">
              ${escapeHtml(t('securityUnlockBtn', 'Unlock Security Audit'))}
            </button>
          </div>
        </div>
      `;

      document.getElementById('modal-btn-unlock-security')?.addEventListener('click', () => {
        promptUpgrade(t('securityAuditTitle', 'Security & Vulnerabilities'), 'Pro');
      });
      return;
    }

    const sec = site.security || null;
    const rawCounts = sec?.counts || {};
    const counts = {
      total: Number(rawCounts.total) || 0,
      critical: Number(rawCounts.critical) || 0,
      high: Number(rawCounts.high) || 0,
      medium: Number(rawCounts.medium) || 0,
      low: Number(rawCounts.low) || 0,
      core: Number(rawCounts.core) || 0,
      plugins: Number(rawCounts.plugins) || 0,
      themes: Number(rawCounts.themes) || 0,
    };
    const items = Array.isArray(sec?.items) ? sec.items : [];

    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const scannedDate = sec?.scannedAt
      ? new Date(sec.scannedAt).toLocaleString(dateLocale)
      : t('securityNeverScanned', 'Not scanned yet');

    const statusPillHtml = !site.companionActive
      ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(t('securityRequiresCompanion', 'Companion required'))}</span>`
      : !sec
      ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(t('statusUnchecked', 'Unchecked'))}</span>`
      : counts.total === 0
      ? `<span class="owpd-badge owpd-badge--online">${escapeHtml(t('securityNoVulnsShort', '0 Vulns · Secure'))}</span>`
      : `<span class="owpd-badge ${counts.critical > 0 || counts.high > 0 ? 'owpd-badge--danger' : 'owpd-badge--updates'}">${escapeHtml(
          counts.total === 1
            ? t('vulnSingle', '1 Vulnerability')
            : t('vulnPlural', '$1 Vulnerabilities', [counts.total])
        )}</span>`;

    const coreKpiVal = !sec
      ? '–'
      : counts.core > 0
      ? `<span style="color:var(--danger);">${counts.core} ${escapeHtml(t('vulnShort', 'Vulns'))}</span>`
      : `<span style="color:var(--success);">✓ OK</span>`;

    const pluginsKpiVal = !sec
      ? '–'
      : `${counts.plugins} / ${Number(sec.pluginsScanned) || 0}`;

    const themesKpiVal = !sec
      ? '–'
      : `${counts.themes} / ${Number(sec.themesScanned) || 0}`;

    const cvssKpiVal = sec?.maxCvss ? Number(sec.maxCvss).toFixed(1) : '–';

    const vulnItemsHtml = items
      .map((v, idx) => {
        const typeLabel =
          v.type === 'core' ? 'Core' : v.type === 'theme' ? 'Theme' : 'Plugin';
        const fixLabel = v.fixedVersion
          ? `${escapeHtml(v.installedVersion)} → ${escapeHtml(t('securityFixedIn', 'Fixed in $1', [v.fixedVersion]))}`
          : `${escapeHtml(v.installedVersion)} · ${escapeHtml(t('securityNoPatch', 'No patch available'))}`;
        const cveText = Array.isArray(v.cves) && v.cves.length > 0 ? v.cves.join(', ') : 'WPVDB';
        const cvssText = v.cvss ? ` ${Number(v.cvss).toFixed(1)}` : '';
        const safeAdvisoryHref = sanitizeSafeHref(v.advisoryUrl);

        return `
          <details class="owpd-vuln-item" ${idx === 0 ? 'open' : ''}>
            <summary class="owpd-vuln-item__summary">
              <div class="owpd-vuln-item__left">
                <span class="owpd-sev-pill owpd-sev-pill--${escapeHtml(v.severity)}">
                  ${escapeHtml(String(v.severity || 'medium').toUpperCase())}${escapeHtml(cvssText)}
                </span>
                <span class="owpd-vuln-item__title">${escapeHtml(v.componentName)}</span>
                <span class="owpd-badge owpd-badge--neutral">${escapeHtml(typeLabel)}</span>
              </div>
              <span class="owpd-vuln-item__meta">${fixLabel}</span>
            </summary>
            <div class="owpd-vuln-item__body">
              <div>${escapeHtml(v.description || v.title)}</div>
              <div class="owpd-vuln-item__footer">
                <span>${escapeHtml(cveText)}</span>
                ${
                  safeAdvisoryHref !== '#'
                    ? `<a href="${escapeHtml(safeAdvisoryHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">WPVulnerability Advisory ↗</a>`
                    : ''
                }
              </div>
            </div>
          </details>
        `;
      })
      .join('');

    secWrapper.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.8rem; margin-bottom: 1.4rem;">
          <div style="display: flex; align-items: center; gap: 0.8rem; flex-wrap: wrap;">
            <strong style="font-size: 1.45rem;">${escapeHtml(t('securityAuditTitle', 'Security & Vulnerabilities'))}</strong>
            ${statusPillHtml}
          </div>
          <div style="display: flex; align-items: center; gap: 0.8rem;">
            <span style="font-size: 1.15rem; color: var(--text-muted); font-family: var(--font-mono);">
              ${escapeHtml(scannedDate)}
            </span>
            <button
              type="button"
              id="modal-btn-scan-security"
              class="owpd-btn owpd-btn--sm"
              ${!site.companionActive ? 'disabled' : ''}
            >
              ⛨ ${escapeHtml(t('securityScanNowBtn', 'Scan now'))}
            </button>
          </div>
        </div>

        <div class="owpd-sec-kpis">
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">WordPress Core</div>
            <div class="owpd-sec-kpi__val">${coreKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Plugins (Vuln / Total)</div>
            <div class="owpd-sec-kpi__val">${pluginsKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Themes (Vuln / Total)</div>
            <div class="owpd-sec-kpi__val">${themesKpiVal}</div>
          </div>
          <div class="owpd-sec-kpi">
            <div class="owpd-sec-kpi__label">Max CVSS</div>
            <div class="owpd-sec-kpi__val">${cvssKpiVal}</div>
          </div>
        </div>

        ${
          !site.companionActive
            ? `<div style="font-size: 1.25rem; color: var(--text-muted);">
                ${escapeHtml(t('securityCompanionMissingHint', 'Connect OWPD Companion with an Application Password to run vulnerability scans.'))}
              </div>`
            : items.length > 0
            ? `<div class="owpd-vuln-list">${vulnItemsHtml}</div>`
            : sec
            ? `<div style="color: var(--success); font-size: 1.3rem;">
                ✓ ${escapeHtml(t('securityAllCleanMsg', 'No known vulnerabilities found in Core, Plugins, or Themes (Source: WPVulnerability).'))}
              </div>`
            : `<div style="font-size: 1.25rem; color: var(--text-muted);">
                ${escapeHtml(t('securityReadyHint', 'Click "Scan now" to check installed components against WPVulnerability.'))}
              </div>`
        }
      </div>
    `;

    const scanBtn = document.getElementById('modal-btn-scan-security');
    if (scanBtn) {
      scanBtn.addEventListener('click', async () => {
        scanBtn.disabled = true;
        const origText = scanBtn.textContent;
        scanBtn.textContent = t('securityScanning', 'Scanning...');

        const res = await chrome.runtime.sendMessage({
          type: 'SCAN_SITE_SECURITY',
          siteId: site.id,
          forceRefresh: true,
        });

        scanBtn.disabled = false;
        scanBtn.textContent = origText;

        if (res && res.ok && res.site) {
          renderDetailHeaderAndOverview(res.site);
          renderDetailSecuritySection(res.site);
          showToast(t('securityScanCompleteToast', 'Security audit completed.'), 'success');
        } else {
          showToast(t('securityScanFailedToast', 'Security scan failed.'), 'error');
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: Database (.sql.gz) & Files (.zip) Backups
  // ---------------------------------------------------------------------------

  function renderDetailBackupSection(site) {
    const backupWrapper = document.getElementById('modal-backup-section');
    if (!backupWrapper) return;

    if (!site || !site.id) {
      backupWrapper.innerHTML = '';
      return;
    }

    const isPro = hasProOrUltimate();
    const hasAuth = Boolean(site.username && site.appPassword);
    const accentColor = getActiveAccentHex();

    const proBadgeHtml = isPro
      ? `<span class="owpd-badge owpd-badge--neutral">Pro / Ultimate</span>`
      : `<span class="owpd-badge owpd-badge--pro-accent" style="background: color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 16%, transparent); color: var(--accent, ${escapeHtml(accentColor)}); border: 1px solid color-mix(in srgb, var(--accent, ${escapeHtml(accentColor)}) 45%, transparent); font-weight: 600;">Pro Feature</span>`;

    backupWrapper.innerHTML = `
      <div class="owpd-detail-card">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.2rem;">
          <strong style="font-size: 1.45rem;">${escapeHtml(t('backupSectionTitle', 'Backups'))}</strong>
          ${proBadgeHtml}
        </div>

        <p style="margin: 0 0 1.4rem; font-size: 1.25rem; color: var(--text-muted);">
          ${escapeHtml(t('backupSectionDesc', 'Create an on-demand compressed database dump (.sql.gz) or full wp-content archive (.zip). Temporary files are automatically removed from the server after download.'))}
        </p>

        <div style="display: flex; gap: 0.8rem; flex-wrap: wrap;">
          <button
            type="button"
            id="modal-btn-backup-db"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            ▤ ${escapeHtml(t('backupDbBtn', 'Database (.sql.gz)'))}
          </button>

          <button
            type="button"
            id="modal-btn-backup-files"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            ◫ ${escapeHtml(t('backupFilesBtn', 'Files (.zip)'))}
          </button>
        </div>

        ${
          !hasAuth
            ? `<div style="margin-top: 1rem; font-size: 1.2rem; color: var(--text-muted);">
                ${escapeHtml(t('backupAuthHint', 'Enter WP Username & Application Password to start backups.'))}
              </div>`
            : ''
        }

        <div id="modal-backup-progress-wrap" style="margin-top: 1.6rem;" hidden>
          <div style="height: 0.6rem; width: 100%; background: var(--border-color); border-radius: 999px; overflow: hidden;">
            <div
              id="modal-backup-progress-bar"
              style="height: 100%; width: 0%; background: var(--accent, ${escapeHtml(accentColor)}); transition: width 0.25s ease;"
            ></div>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.8rem; margin-top: 0.65rem; font-size: 1.2rem; font-family: var(--font-mono);">
            <span id="modal-backup-status"></span>
            <span id="modal-backup-pct" style="font-weight: 600;">0%</span>
          </div>
        </div>
      </div>
    `;

    const btnDb = document.getElementById('modal-btn-backup-db');
    const btnFiles = document.getElementById('modal-btn-backup-files');
    const progressWrap = document.getElementById('modal-backup-progress-wrap');
    const progressBar = document.getElementById('modal-backup-progress-bar');
    const statusEl = document.getElementById('modal-backup-status');
    const pctEl = document.getElementById('modal-backup-pct');

    const origDbText = btnDb ? btnDb.innerHTML : '';
    const origFilesText = btnFiles ? btnFiles.innerHTML : '';

    const setButtonsDisabled = (disabled, activeType = null) => {
      if (btnDb) {
        btnDb.disabled = disabled || (isPro && !hasAuth);
        btnDb.innerHTML =
          disabled && activeType === 'db'
            ? `◷ ${escapeHtml(t('backupDbRunningBtn', 'Database running…'))}`
            : origDbText;
      }
      if (btnFiles) {
        btnFiles.disabled = disabled || (isPro && !hasAuth);
        btnFiles.innerHTML =
          disabled && activeType === 'files'
            ? `◷ ${escapeHtml(t('backupFilesRunningBtn', 'Files running…'))}`
            : origFilesText;
      }
    };

    const renderProgressState = ({ phase, percent, processed, total, loadedBytes, totalBytes, error }) => {
      progressWrap.hidden = false;
      const safePct = Math.max(0, Math.min(100, percent || 0));
      progressBar.style.width = `${safePct}%`;
      pctEl.textContent = `${safePct}%`;

      if (phase === 'error') {
        progressBar.style.background = 'var(--danger)';
        statusEl.style.color = 'var(--danger)';
        pctEl.style.color = 'var(--danger)';
        statusEl.textContent = t('backupPhaseError', 'Error: $1', [
          error || t('backupFailedToast', 'Backup failed', ['']),
        ]);
        return;
      }

      progressBar.style.background = phase === 'done' ? 'var(--success)' : `var(--accent, ${accentColor})`;
      statusEl.style.color = phase === 'done' ? 'var(--success)' : 'var(--text-main)';
      pctEl.style.color = phase === 'done' ? 'var(--success)' : 'var(--text-main)';

      if (phase === 'dumping') {
        statusEl.textContent = t(
          'backupPhaseDumping',
          'Exporting & compressing database on server…'
        );
      } else if (phase === 'scanning') {
        statusEl.textContent = t(
          'backupPhaseScanning',
          'Collecting file list under wp-content…'
        );
      } else if (phase === 'archiving') {
        statusEl.textContent = t(
          'backupPhaseArchiving',
          'Packing ZIP archive: $1 / $2 files…',
          [processed, total]
        );
      } else if (phase === 'downloading') {
        if (totalBytes > 0) {
          const dlPct = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
          statusEl.textContent = t(
            'backupPhaseDownloadingPct',
            'Downloading: $1 / $2 ($3%)…',
            [formatBytes(loadedBytes), formatBytes(totalBytes), dlPct]
          );
        } else if (loadedBytes > 0) {
          statusEl.textContent = t(
            'backupPhaseDownloadingBytes',
            'Downloading: $1 received…',
            [formatBytes(loadedBytes)]
          );
        } else {
          statusEl.textContent = t(
            'backupPhaseConnecting',
            'Connecting to server for file download…'
          );
        }
      } else if (phase === 'done') {
        statusEl.textContent =
          totalBytes > 0
            ? t(
                'backupPhaseDoneSize',
                '✓ Backup downloaded successfully ($1) and cleaned up on server.',
                [formatBytes(totalBytes)]
              )
            : t(
                'backupPhaseDone',
                '✓ Backup downloaded successfully and cleaned up on server.'
              );
      }
    };

    site._syncBackupJobUI = (job) => {
      if (!document.getElementById('modal-backup-progress-wrap')) return;
      if (!job) {
        setButtonsDisabled(false);
        return;
      }
      if (job.status === 'running') {
        setButtonsDisabled(true, job.type);
        renderProgressState(job);
      } else if (job.status === 'done') {
        setButtonsDisabled(false);
        renderProgressState({ ...job, phase: 'done', percent: 100 });
      } else if (job.status === 'error') {
        setButtonsDisabled(false);
        renderProgressState({ ...job, phase: 'error' });
      }
    };

    if (window.OWPDBackup && typeof window.OWPDBackup.getJob === 'function') {
      const existingJob = window.OWPDBackup.getJob(site.id);
      if (existingJob) {
        site._syncBackupJobUI(existingJob);
      }
    }

    const startBackup = async (type) => {
      if (!isPro) {
        promptUpgrade('Database & Files Backups', 'Pro');
        return;
      }

      if (!window.OWPDBackup) {
        showToast(
          t('backupModuleMissing', 'Backup module (js/backup.js) could not be loaded.'),
          'error'
        );
        return;
      }

      setButtonsDisabled(true, type);
      progressWrap.hidden = false;
      progressBar.style.background = `var(--accent, ${accentColor})`;
      progressBar.style.width = type === 'db' ? '25%' : '5%';
      statusEl.style.color = 'var(--text-main)';
      pctEl.style.color = 'var(--text-main)';
      pctEl.textContent = type === 'db' ? '25%' : '5%';
      statusEl.textContent =
        type === 'db'
          ? t('backupStartDb', 'Creating database dump (.sql.gz) on server…')
          : t('backupStartFiles', 'Scanning filesystem under wp-content…');

      try {
        if (type === 'db') {
          await window.OWPDBackup.runDatabaseBackup(site, renderProgressState);
          showToast(
            t('backupDbSuccessToast', 'Database backup (.sql.gz) completed.'),
            'success'
          );
        } else {
          await window.OWPDBackup.runFilesBackup(site, renderProgressState);
          showToast(
            t('backupFilesSuccessToast', 'Files backup (.zip) completed.'),
            'success'
          );
        }
      } catch (err) {
        if (err.message !== 'BACKUP_ALREADY_RUNNING') {
          renderProgressState({ phase: 'error', percent: 0, error: err.message });
          showToast(
            t('backupFailedToast', 'Backup failed: $1', [err.message]),
            'error'
          );
        }
      } finally {
        setButtonsDisabled(false);
      }
    };

    if (btnDb) btnDb.addEventListener('click', () => startBackup('db'));
    if (btnFiles) btnFiles.addEventListener('click', () => startBackup('files'));
  }

  // ---------------------------------------------------------------------------
  // Settings Controls
  // ---------------------------------------------------------------------------

  function bindSettingsControls() {
    document.querySelectorAll('#settings-theme-group [data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.prefs.themeMode = btn.dataset.themeChoice;
        await storageSet({ [STORAGE_KEYS.THEME_MODE]: state.prefs.themeMode });
        syncThemeAndAccentUI();
      });
    });

    const accentGrid = document.getElementById('settings-accent-grid');
    if (accentGrid) {
      accentGrid.addEventListener('click', async (e) => {
        const swatch = e.target.closest('[data-accent]');
        if (!swatch) return;

        state.prefs.accentColor = swatch.dataset.accent;
        await storageSet({ [STORAGE_KEYS.ACCENT_COLOR]: state.prefs.accentColor });
        syncThemeAndAccentUI();
      });
    }

    const notifyOffline = document.getElementById('setting-notify-offline');
    if (notifyOffline) {
      notifyOffline.checked = Boolean(state.prefs.notifyOffline);
      notifyOffline.addEventListener('change', async (e) => {
        state.prefs.notifyOffline = e.target.checked;
        await storageSet({ [STORAGE_KEYS.NOTIFY_OFFLINE]: state.prefs.notifyOffline });
      });
    }

    const notifyUpdates = document.getElementById('setting-notify-updates');
    if (notifyUpdates) {
      notifyUpdates.checked = Boolean(state.prefs.notifyUpdates);
      notifyUpdates.addEventListener('change', async (e) => {
        state.prefs.notifyUpdates = e.target.checked;
        await storageSet({ [STORAGE_KEYS.NOTIFY_UPDATES]: state.prefs.notifyUpdates });
      });
    }

    const testNotifyBtn = document.getElementById('btn-test-notification');
    if (testNotifyBtn) {
      testNotifyBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'SEND_TEST_NOTIFICATION' });
        showToast(t('testNotificationSent', 'Test notification sent.'), 'info');
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Export / Import JSON (Merge-Erhalt bestehender Passwörter & Limit-Warnung)
  // ---------------------------------------------------------------------------

  function sanitizeImportedSite(raw, idx) {
    if (!raw || typeof raw !== 'object') return null;

    let parsedUrl;
    try {
      parsedUrl = validateAndNormalizeSiteUrl(raw.url);
    } catch (_) {
      return null;
    }

    const cleanUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
    const safeId =
      typeof raw.id === 'string' && /^site-[a-zA-Z0-9_-]{4,32}$/.test(raw.id)
        ? raw.id
        : `site-${Date.now().toString(36)}-${idx}`;

    return {
      id: safeId,
      name: String(raw.name || cleanUrl).slice(0, 120),
      category: String(raw.category || '').slice(0, 80),
      url: cleanUrl,
      username: String(raw.username || '').slice(0, 120),
      appPassword: '',
      notes: String(raw.notes || '').slice(0, 2000),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Date.now(),
    };
  }

  function bindJsonExportImportControls() {
    const exportBtn = document.getElementById('db-export-btn');
    const importInput = document.getElementById('db-import-input');

    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        const sanitizedSites = state.sites.map((s) => ({
          id: s.id,
          name: s.name,
          category: s.category || '',
          url: s.url,
          username: s.username || '',
          notes: s.notes || '',
          createdAt: s.createdAt || Date.now(),
          updatedAt: s.updatedAt || Date.now(),
        }));

        const payload = {
          version: '0.6.5-beta',
          exportedAt: new Date().toISOString(),
          credentialsStripped: true,
          sites: sanitizedSites,
          prefs: state.prefs,
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `owpd-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Export erstellt (Application Passwords aus Sicherheitsgründen entfernt).', 'info');
      });
    }

    if (importInput) {
      importInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
          const parsed = JSON.parse(await file.text());
          const rawList = Array.isArray(parsed) ? parsed : parsed?.sites;
          if (!Array.isArray(rawList)) {
            throw new Error(t('invalidFormat', 'Invalid JSON format'));
          }

          const allValidSites = rawList
            .map((item, idx) => sanitizeImportedSite(item, idx))
            .filter(Boolean);

          const maxAllowed = getMaxSites();
          const skippedCount = Math.max(0, allValidSites.length - maxAllowed);
          const boundedSites = allValidSites.slice(0, maxAllowed);

          // Bestehende Sites per ID oder normalisierter URL abgleichen, um appPassword & Live-Status zu erhalten
          const latestData = await storageGet([STORAGE_KEYS.SITES]);
          const existingList = Array.isArray(latestData[STORAGE_KEYS.SITES])
            ? latestData[STORAGE_KEYS.SITES]
            : state.sites;

          const byId = new Map(existingList.map((s) => [s.id, s]));
          const byUrl = new Map(
            existingList.map((s) => [String(s.url || '').replace(/\/+$/, '').toLowerCase(), s])
          );

          const mergedSites = boundedSites.map((imp) => {
            const urlKey = imp.url.replace(/\/+$/, '').toLowerCase();
            const match = byId.get(imp.id) || byUrl.get(urlKey) || null;
            if (!match) {
              return imp;
            }
            const keepPassword =
              match.appPassword &&
              (!imp.username || !match.username || imp.username === match.username);

            return {
              ...match,
              ...imp,
              id: match.id || imp.id,
              username: imp.username || match.username || '',
              appPassword: keepPassword ? match.appPassword : '',
              createdAt: match.createdAt || imp.createdAt,
              updatedAt: Date.now(),
            };
          });

          // Berechtigungen für nicht mehr enthaltene Origins aufräumen
          for (const oldSite of existingList) {
            if (oldSite && oldSite.url) {
              await removeUnusedOriginPermission(oldSite.url, mergedSites);
            }
          }

          state.sites = mergedSites;

          if (parsed && !Array.isArray(parsed) && parsed.prefs && typeof parsed.prefs === 'object') {
            const allowedThemes = ['system', 'light', 'dark'];
            state.prefs = {
              themeMode: allowedThemes.includes(parsed.prefs.themeMode)
                ? parsed.prefs.themeMode
                : DEFAULT_PREFS.themeMode,
              accentColor:
                typeof parsed.prefs.accentColor === 'string' && /^[a-z0-9-]+$/.test(parsed.prefs.accentColor)
                  ? parsed.prefs.accentColor
                  : DEFAULT_PREFS.accentColor,
              notifyOffline:
                parsed.prefs.notifyOffline !== undefined
                  ? Boolean(parsed.prefs.notifyOffline)
                  : DEFAULT_PREFS.notifyOffline,
              notifyUpdates:
                parsed.prefs.notifyUpdates !== undefined
                  ? Boolean(parsed.prefs.notifyUpdates)
                  : DEFAULT_PREFS.notifyUpdates,
            };
          }

          await storageSet({
            [STORAGE_KEYS.SITES]: state.sites,
            [STORAGE_KEYS.THEME_MODE]: state.prefs.themeMode,
            [STORAGE_KEYS.ACCENT_COLOR]: state.prefs.accentColor,
            [STORAGE_KEYS.NOTIFY_OFFLINE]: state.prefs.notifyOffline,
            [STORAGE_KEYS.NOTIFY_UPDATES]: state.prefs.notifyUpdates,
          });

          syncThemeAndAccentUI();
          renderStats();
          renderGrid();

          const missingOrigins = await getMissingOriginPatterns(state.sites);
          renderPermissionPromptBanner(missingOrigins);

          if (skippedCount > 0) {
            showToast(
              t(
                'importLimitWarning',
                'Warnung: $1 von $2 Installationen importiert ($3 wegen Plan-Limit von $4 ausgelassen).',
                [state.sites.length, allValidSites.length, skippedCount, maxAllowed]
              ),
              'warning'
            );
          } else {
            showToast(
              t('importSuccess', '$1 installations imported.', [state.sites.length]),
              'success'
            );
          }

          chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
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
  // Rendering: Stats (#db-stats) & Master Cards (#db-grid)
  // ---------------------------------------------------------------------------

  function getTotalUpdatesCount(site) {
    if (typeof site.updatesCount === 'number') return site.updatesCount;
    return (
      (site.pluginsCount || 0) +
      (site.themesCount || 0) +
      (site.translationsCount || 0) +
      (site.coreUpdate ? 1 : 0)
    );
  }

  function getSiteVulnCount(site) {
    return site.security?.counts?.total || 0;
  }

  function renderStatusBadge(site) {
    if (site.status === 'online') {
      return `<span class="owpd-badge owpd-badge--online"><span class="owpd-dot"></span>${escapeHtml(t('statusOnline', 'Online'))}</span>`;
    }
    if (site.status === 'auth_error') {
      return `<span class="owpd-badge owpd-badge--auth_error"><span class="owpd-dot"></span>${escapeHtml(t('statusAuthError', 'Auth Error'))}</span>`;
    }
    if (site.status === 'offline' || site.status === 'error') {
      return `<span class="owpd-badge owpd-badge--offline"><span class="owpd-dot"></span>${escapeHtml(t('statusOffline', 'Offline'))}</span>`;
    }
    return `<span class="owpd-badge owpd-badge--neutral"><span class="owpd-dot"></span>${escapeHtml(t('statusUnchecked', 'Unchecked'))}</span>`;
  }

  function renderSecurityMetaBadge(site) {
    if (!site.companionActive) return '';

    if (!hasProOrUltimate()) {
      return `<button type="button" class="owpd-badge owpd-badge--pro-locked" data-action="upsell-security" title="${escapeHtml(t('securityAuditTitle', 'Security Audit'))}">⛨ Security · PRO</button>`;
    }

    if (!site.security || !site.security.counts) return '';

    const total = Number(site.security.counts.total) || 0;
    const critical = Number(site.security.counts.critical) || 0;
    const high = Number(site.security.counts.high) || 0;

    if (total === 0) {
      return `<button type="button" class="owpd-badge owpd-badge--online" style="border:none;cursor:pointer;" data-open-security="${escapeHtml(site.id)}">⛨ 0 Vulns</button>`;
    }

    const isSevere = critical > 0 || high > 0;
    const badgeClass = isSevere ? 'owpd-badge--danger' : 'owpd-badge--updates';
    const label =
      critical > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${critical} Crit`
        : high > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${high} High`
        : `${total} Vuln${total === 1 ? '' : 's'}`;

    return `<button type="button" class="owpd-badge ${badgeClass}" style="border:none;cursor:pointer;" data-open-security="${escapeHtml(site.id)}">⚠ ${escapeHtml(label)}</button>`;
  }

  function renderStats() {
    const statsEl = document.getElementById('db-stats');
    if (!statsEl) return;

    const total = state.sites.length;
    const maxSites = getMaxSites();
    const maxLabel = maxSites >= 9999 ? '∞' : maxSites;
    const withUpdates = state.sites.filter((s) => getTotalUpdatesCount(s) > 0).length;
    const offline = state.sites.filter(
      (s) => s.status === 'offline' || s.status === 'error' || s.status === 'auth_error'
    ).length;

    const isPro = hasProOrUltimate();
    const totalVulns = isPro
      ? state.sites.reduce((sum, s) => sum + getSiteVulnCount(s), 0)
      : 'PRO';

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
      <div class="db-stat-card" style="cursor:pointer;" id="db-stat-vulns-card">
        <div class="db-stat-card__label">${escapeHtml(t('statVulnerabilities', 'Security Alerts'))}</div>
        <div class="db-stat-card__value">${totalVulns}</div>
      </div>
    `;

    document.getElementById('db-stat-vulns-card')?.addEventListener('click', () => {
      if (!isPro) {
        promptUpgrade(t('securityAuditTitle', 'Security & Vulnerabilities'), 'Pro');
      } else {
        switchView('vulnerable');
      }
    });
  }

  function renderGrid() {
    const grid = document.getElementById('db-grid');
    if (!grid) return;

    const filtered = state.sites.filter((site) => {
      const updatesCount = getTotalUpdatesCount(site);
      const vulnCount = getSiteVulnCount(site);
      const isOffline =
        site.status === 'offline' || site.status === 'error' || site.status === 'auth_error';

      if (state.filter === 'updates' && !(updatesCount > 0)) return false;
      if (state.filter === 'vulnerable' && !(vulnCount > 0)) return false;
      if (state.filter === 'offline' && !isOffline) return false;

      if (state.searchQuery) {
        const hay = `${site.name} ${site.url} ${site.category || ''} ${site.notes || ''}`.toLowerCase();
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
        const cleanUrl = site.url.replace(/\/$/, '');
        const safeCleanHref = sanitizeSafeHref(`${cleanUrl}/`);
        const safeAdminHref = sanitizeSafeHref(`${cleanUrl}/wp-admin/`);
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const updatesTotal = getTotalUpdatesCount(site);

        const wpBadge = site.wpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
          : '';
        const phpBadge = site.phpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
          : '';
        const updateBadge =
          updatesTotal > 0
            ? `<span class="owpd-badge owpd-badge--updates">${
                updatesTotal === 1
                  ? escapeHtml(t('updateSingle', '1 Update'))
                  : escapeHtml(t('updatePlural', '$1 Updates', [updatesTotal]))
              }</span>`
            : site.companionActive
            ? `<span class="owpd-badge owpd-badge--online">${escapeHtml(t('upToDate', 'Up to date'))}</span>`
            : '';

        const securityBadge = renderSecurityMetaBadge(site);

        return `
          <article class="db-card owpd-master-card" data-id="${escapeHtml(site.id)}">
            <div class="owpd-master-card__top">
              <div>
                <h3 class="owpd-master-card__name">${escapeHtml(site.name)}</h3>
                <a href="${escapeHtml(safeCleanHref)}" target="_blank" rel="noopener" class="owpd-master-card__url">
                  ${escapeHtml(cleanUrl.replace(/^https?:\/\//, ''))}
                </a>
              </div>
              ${renderStatusBadge(site)}
            </div>

            <div class="owpd-master-card__meta">
              ${wpBadge}
              ${phpBadge}
              ${updateBadge}
              ${securityBadge}
            </div>

            <div class="owpd-master-card__actions">
              ${
                hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                  : `<a href="${escapeHtml(safeAdminHref)}" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm owpd-btn--login">${escapeHtml(t('adminShort', 'Admin'))}</a>`
              }
              <button type="button" class="owpd-btn owpd-btn--sm" data-open-details="${escapeHtml(site.id)}">${escapeHtml(t('detailsArrow', 'Details →'))}</button>
            </div>
          </article>
        `;
      })
      .join('');
  }
})();
