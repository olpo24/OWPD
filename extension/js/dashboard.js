/**
 * OWPD Fullscreen Dashboard Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.1-beta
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
    filter: 'all', // 'all' | 'updates' | 'offline' | 'settings'
    searchQuery: '',
    activeDetailSiteId: null,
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

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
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
  // Deep-Link Handler (#site=<id>)
  // ---------------------------------------------------------------------------

  function handleDeepLink() {
    if (window.location.hash.startsWith('#site=')) {
      const targetId = decodeURIComponent(window.location.hash.slice(6));
      const found = state.sites.find((s) => s.id === targetId);
      if (found) openSiteDetail(found);
    }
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
      if (state.activeDetailSiteId) {
        const currentSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
        if (currentSite) renderDetailBackupSection(currentSite);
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
        if (state.activeDetailSiteId) {
          const updatedSite = state.sites.find((s) => s.id === state.activeDetailSiteId);
          if (updatedSite) renderDetailLiveDetails(updatedSite);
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
          if (currentSite) renderDetailBackupSection(currentSite);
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

    state.sites = Array.isArray(data[STORAGE_KEYS.SITES]) ? data[STORAGE_KEYS.SITES] : [];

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
  // Theme & Akzentfarben (synchron mit js/themes.js)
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
  // Sidebar Navigation & Views (#db-sites-view / #db-detail-view / #db-settings-view)
  // ---------------------------------------------------------------------------

  function switchView(filter) {
    state.filter = filter;
    state.activeDetailSiteId = null;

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
  // Topbar, Suche & Detail-View (#db-detail-view / #site-form)
  // ---------------------------------------------------------------------------

  function bindTopbarAndDetailView() {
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
        openSiteDetail(null);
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

        const rawUrl = document.getElementById('field-url').value.trim().replace(/\/+$/, '');
        const existing = id ? state.sites.find((s) => s.id === id) : null;
        const finalId = id || 'site-' + Date.now().toString(36);

        const siteData = {
          ...(existing || {}),
          id: finalId,
          name: document.getElementById('field-name').value.trim() || rawUrl,
          category: document.getElementById('field-category').value.trim(),
          url: rawUrl,
          username: document.getElementById('field-username').value.trim(),
          appPassword: document.getElementById('field-app-password').value.trim(),
          notes: document.getElementById('field-notes').value.trim(),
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
        closeSiteDetail();
        renderStats();
        renderGrid();
        showToast(t('save', 'Saved'), 'success');
        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: finalId });
      });
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        const id = document.getElementById('field-id').value;
        if (!id || !confirm(t('confirmDelete', 'Really delete this installation?'))) return;
        state.sites = state.sites.filter((s) => s.id !== id);
        await storageSet({ [STORAGE_KEYS.SITES]: state.sites });
        closeSiteDetail();
        renderStats();
        renderGrid();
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
          openSiteDetail(res.site);
        }
      });
    }

    // Delegated Click-Handler für alle Buttons (1-Click Login & Details)
    document.body.addEventListener('click', (e) => {
      const detailsBtn = e.target.closest('[data-open-details], [data-edit-site], [data-action="edit"], [data-action="details"]');
      if (detailsBtn) {
        const siteId = detailsBtn.dataset.openDetails || detailsBtn.dataset.editSite || detailsBtn.dataset.id;
        const site = state.sites.find((s) => s.id === siteId);
        if (site) openSiteDetail(site);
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

  function renderDetailLiveDetails(site) {
    const detailsEl = document.getElementById('modal-live-details');
    if (!detailsEl) return;

    if (!site || !site.id) {
      detailsEl.innerHTML = '';
      return;
    }

    const statusBadge = renderStatusBadge(site);

    const wpBadge = site.wpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
      : '';
    const phpBadge = site.phpVersion
      ? `<span class="owpd-badge owpd-badge--neutral">PHP ${escapeHtml(site.phpVersion)}</span>`
      : '';
    const bricksBadge = site.bricksActive
      ? `<span class="owpd-badge owpd-badge--neutral">Bricks</span>`
      : '';

    let updatesBoxHtml = '';
    if (site.companionActive) {
      const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
      const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
      const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';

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

      updatesBoxHtml = `
        <div style="margin-top: 1.2rem; padding: 1.4rem; background: var(--bg-surface-alt); border: 1px solid var(--border-color); border-radius: var(--radius-md);">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.8rem;">
            <strong>${escapeHtml(t('pendingUpdatesTitle', 'Pending Updates'))}</strong>
            <span style="font-size: 1.2rem; color: var(--text-muted);">
              ${escapeHtml(t('lastCheck', 'Last check: $1', [formattedDate]))}
            </span>
          </div>
          ${
            allItems
              ? `<ul class="owpd-update-list">${allItems}</ul>`
              : `<div style="color: var(--success); font-size: 1.3rem;">${escapeHtml(t('allUpToDateMsg', 'Everything is up to date.'))}</div>`
          }
        </div>
      `;
    } else {
      updatesBoxHtml = `
        <div style="margin-top: 1.2rem; padding: 1.2rem; background: var(--bg-surface-alt); border: 1px solid var(--border-color); border-radius: var(--radius-md); font-size: 1.3rem; color: var(--text-muted);">
          ${escapeHtml(t('companionHint', 'Connect OWPD Companion with an Application Password to view live updates and create backups.'))}
        </div>
      `;
    }

    detailsEl.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:0.6rem;align-items:center;">
        ${statusBadge}
        ${wpBadge}
        ${phpBadge}
        ${bricksBadge}
      </div>
      ${updatesBoxHtml}
    `;
  }

  function openSiteDetail(site = null) {
    const sitesView = document.getElementById('db-sites-view');
    const settingsView = document.getElementById('db-settings-view');
    const detailView = document.getElementById('db-detail-view');
    if (!detailView) return;

    state.activeDetailSiteId = site ? site.id : null;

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
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        topbarActions.innerHTML = `
          ${
            hasAutoLogin
              ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
              : ''
          }
          <a href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('adminShort', 'Admin'))}</a>
          <a href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">Frontend ↗</a>
        `;
      } else {
        topbarActions.innerHTML = '';
      }
    }

    const deleteBtn = document.getElementById('modal-delete-btn');
    const checkBtn = document.getElementById('modal-check-btn');
    if (deleteBtn) deleteBtn.hidden = !site;
    if (checkBtn) checkBtn.hidden = !site;

    renderDetailLiveDetails(site);
    renderDetailBackupSection(site);

    if (sitesView) sitesView.hidden = true;
    if (settingsView) settingsView.hidden = true;
    detailView.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Pro & Ultimate Feature: Database (.sql.gz) & Files (.zip) Backups
  // ---------------------------------------------------------------------------

  function renderDetailBackupSection(site) {
    const detailsEl = document.getElementById('modal-live-details');
    const siteForm = document.getElementById('site-form');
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
    const accentColor = getActiveAccentHex();

    const proBadgeHtml = isPro
      ? `<span class="owpd-badge owpd-badge--neutral">Pro / Ultimate</span>`
      : `<span class="owpd-badge owpd-badge--pro-accent" style="background: color-mix(in srgb, var(--accent, ${accentColor}) 16%, transparent); color: var(--accent, ${accentColor}); border: 1px solid color-mix(in srgb, var(--accent, ${accentColor}) 45%, transparent); font-weight: 600;">Pro Feature</span>`;

    backupWrapper.innerHTML = `
      <div style="margin-bottom: 1.8rem; padding: 1.2rem; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface-alt);">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.9rem;">
          <strong style="font-size: 1.35rem;">Backups</strong>
          ${proBadgeHtml}
        </div>

        <div style="display: flex; gap: 0.8rem; flex-wrap: wrap;">
          <button
            type="button"
            id="modal-btn-backup-db"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            🗄️ Database (.sql.gz)
          </button>

          <button
            type="button"
            id="modal-btn-backup-files"
            class="owpd-btn owpd-btn--sm ${isPro ? '' : 'is-locked'}"
            ${isPro && !hasAuth ? 'disabled' : ''}
          >
            📦 Files (.zip)
          </button>
        </div>

        ${
          !hasAuth
            ? `<div style="margin-top: 0.7rem; font-size: 1.2rem; color: var(--text-muted);">
                 Hinterlege WP-Benutzername &amp; Application Password, um Backups zu starten.
               </div>`
            : ''
        }

        <div id="modal-backup-status" style="margin-top: 0.8rem; font-size: 1.2rem; font-family: var(--font-mono);" hidden></div>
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
        promptUpgrade('Database & Files Backups', 'Pro');
        return;
      }

      if (!window.OWPDBackup) {
        showToast('Backup-Modul (js/backup.js) wurde nicht geladen.', 'error');
        return;
      }

      setButtonsDisabled(true);
      statusEl.hidden = false;
      statusEl.style.color = 'var(--text-main)';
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
          statusEl.style.color = 'var(--success)';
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
        statusEl.style.color = 'var(--danger)';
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
  // Export / Import JSON
  // ---------------------------------------------------------------------------

  function bindJsonExportImportControls() {
    const exportBtn = document.getElementById('db-export-btn');
    const importInput = document.getElementById('db-import-input');

    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        const payload = {
          version: '0.6.1-beta',
          exportedAt: new Date().toISOString(),
          sites: state.sites,
          prefs: state.prefs,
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
          const importedSites = Array.isArray(parsed) ? parsed : parsed.sites;
          if (!Array.isArray(importedSites)) {
            throw new Error(t('invalidFormat', 'Invalid JSON format'));
          }

          state.sites = importedSites;
          if (parsed && !Array.isArray(parsed) && parsed.prefs) {
            state.prefs = { ...DEFAULT_PREFS, ...parsed.prefs };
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
  // Rendering: Stats (#db-stats) & Carbon Cards (#db-grid – analog .sp-card)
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
      const updatesCount = getTotalUpdatesCount(site);
      const isOffline =
        site.status === 'offline' || site.status === 'error' || site.status === 'auth_error';

      if (state.filter === 'updates' && !(updatesCount > 0)) return false;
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
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const updatesTotal = getTotalUpdatesCount(site);

        const updateBadge =
          updatesTotal > 0
            ? `<span class="owpd-badge owpd-badge--updates">${
                updatesTotal === 1
                  ? escapeHtml(t('updateSingle', '1 Update'))
                  : escapeHtml(t('updatePlural', '$1 Updates', [updatesTotal]))
              }</span>`
            : site.companionActive
            ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(t('upToDate', 'Up to date'))}</span>`
            : '';

        const wpBadge = site.wpVersion
          ? `<span class="owpd-badge owpd-badge--neutral">WP ${escapeHtml(site.wpVersion)}</span>`
          : '';

        const categoryBadge = site.category
          ? `<span class="owpd-badge owpd-badge--neutral">${escapeHtml(site.category)}</span>`
          : '';

        return `
          <article class="db-card sp-card" data-id="${escapeHtml(site.id)}">
            <div class="sp-card__top">
              <div>
                <h3 class="sp-card__name">${escapeHtml(site.name)}</h3>
                <a href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener" class="sp-card__url">
                  ${escapeHtml(cleanUrl.replace(/^https?:\/\//, ''))}
                </a>
              </div>
              ${renderStatusBadge(site)}
            </div>

            <div class="sp-card__meta">
              ${updateBadge}
              ${wpBadge}
              ${categoryBadge}
            </div>

            <div class="sp-card__actions">
              <div class="sp-card__quicklinks">
                ${
                  hasAutoLogin
                    ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--primary" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                    : `<a href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm owpd-btn--primary">${escapeHtml(t('adminShort', 'Admin'))}</a>`
                }
                <a href="${escapeHtml(cleanUrl)}/wp-admin/plugins.php" target="_blank" rel="noopener" class="owpd-btn owpd-btn--sm">${escapeHtml(t('plugins', 'Plugins'))}</a>
              </div>
              <button type="button" class="owpd-btn owpd-btn--sm" data-open-details="${escapeHtml(site.id)}">${escapeHtml(t('detailsArrow', 'Details →'))}</button>
            </div>
          </article>
        `;
      })
      .join('');
  }
})();
