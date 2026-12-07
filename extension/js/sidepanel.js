/**
 * OWPD Browser Sidepanel Controller
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.4-beta
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(() => {
  'use strict';

  const SEARCH_DEBOUNCE_MS = 150;

  let state = {
    sites: [],
    prefs: {
      themeMode: 'system',
      accentColor: 'carbon-orange',
    },
    searchQuery: '',
    missingPermissions: new Set(),
  };

  let searchDebounceTimer = null;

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

  function isLocalDevelopmentHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.test')
    );
  }

  function validateAndNormalizeSiteUrl(rawUrl) {
    const value = String(rawUrl || '').trim();
    if (!value) {
      return { ok: false, error: t('invalidUrlEmpty', 'URL is required.') };
    }

    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return { ok: false, error: t('invalidUrlSyntax', 'Invalid URL format.') };
    }

    const isHttps = parsed.protocol === 'https:';
    const isAllowedHttp = parsed.protocol === 'http:' && isLocalDevelopmentHost(parsed.hostname);

    if (!isHttps && !isAllowedHttp) {
      return {
        ok: false,
        error: t(
          'httpsRequiredError',
          'Only HTTPS URLs are allowed (HTTP is only permitted for localhost, .local, or .test).'
        ),
      };
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
    return { ok: true, url: normalized, origin: parsed.origin };
  }

  function getOriginPattern(siteUrl) {
    try {
      const parsed = new URL(siteUrl);
      return `${parsed.origin}/*`;
    } catch {
      return null;
    }
  }

  function hasHostPermissionForSite(siteUrl) {
    return new Promise((resolve) => {
      if (!chrome?.permissions?.contains) {
        resolve(true);
        return;
      }
      const pattern = getOriginPattern(siteUrl);
      if (!pattern) {
        resolve(false);
        return;
      }
      chrome.permissions.contains({ origins: [pattern] }, (granted) => {
        if (chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        resolve(Boolean(granted));
      });
    });
  }

  function requestHostPermissionForOrigin(origin) {
    return new Promise((resolve) => {
      if (!chrome?.permissions?.request) {
        resolve(true);
        return;
      }
      const cleanOrigin = String(origin || '').replace(/\/+$/, '');
      chrome.permissions.request({ origins: [`${cleanOrigin}/*`] }, (granted) => {
        if (chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        resolve(Boolean(granted));
      });
    });
  }

  async function refreshMissingPermissions() {
    const missing = new Set();
    await Promise.all(
      state.sites.map(async (site) => {
        if (!site || !site.url) return;
        const granted = await hasHostPermissionForSite(site.url);
        if (!granted) {
          missing.add(site.id);
        }
      })
    );
    state.missingPermissions = missing;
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

  function getSiteUpdateCount(site) {
    if (typeof site.updatesCount === 'number') return site.updatesCount;
    return (
      (site.pluginsCount || 0) +
      (site.themesCount || 0) +
      (site.translationsCount || 0) +
      (site.coreUpdate ? 1 : 0)
    );
  }

  function renderStatusBadge(site) {
    if (state.missingPermissions.has(site.id)) {
      return `<span class="owpd-badge owpd-badge--auth_error"><span class="owpd-dot"></span>${escapeHtml(t('permissionRequiredBadge', 'Permission'))}</span>`;
    }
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
      return `<span class="owpd-badge owpd-badge--pro-locked" data-action="open-details" data-id="${escapeHtml(site.id)}">⛨ Security · PRO</span>`;
    }

    if (!site.security || !site.security.counts) return '';

    const { total = 0, critical = 0, high = 0 } = site.security.counts;
    if (total === 0) {
      return `<span class="owpd-badge owpd-badge--online" style="cursor:pointer;" data-action="open-security" data-id="${escapeHtml(site.id)}">⛨ 0 Vulns</span>`;
    }

    const isSevere = critical > 0 || high > 0;
    const badgeClass = isSevere ? 'owpd-badge--danger' : 'owpd-badge--updates';
    const label =
      critical > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${critical} Crit`
        : high > 0
        ? `${total} Vuln${total === 1 ? '' : 's'} · ${high} High`
        : `${total} Vuln${total === 1 ? '' : 's'}`;

    return `<span class="owpd-badge ${badgeClass}" style="cursor:pointer;" data-action="open-security" data-id="${escapeHtml(site.id)}">⚠ ${escapeHtml(label)}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', async () => {
    if (window.OWPDLicense) {
      await window.OWPDLicense.init();
    }

    window.addEventListener('owpd:license-changed', () => {
      renderPlanBadge();
      renderActiveTabBox();
      renderSitesList();
    });

    chrome.storage.onChanged.addListener(async (changes, area) => {
      if (area !== 'local') return;
      if (changes.sites) {
        state.sites = Array.isArray(changes.sites.newValue) ? changes.sites.newValue : [];
        await refreshMissingPermissions();
        renderActiveTabBox();
        renderSitesList();
      }
      if (changes.themeMode || changes.accentColor) {
        if (changes.themeMode) state.prefs.themeMode = changes.themeMode.newValue || 'system';
        if (changes.accentColor) state.prefs.accentColor = changes.accentColor.newValue || 'carbon-orange';
        syncThemeUI();
      }
    });

    const data = await storageGet(['sites', 'themeMode', 'accentColor']);
    state.sites = Array.isArray(data.sites) ? data.sites : [];
    state.prefs = {
      themeMode: data.themeMode || 'system',
      accentColor: data.accentColor || 'carbon-orange',
    };

    syncThemeUI();
    bindHeaderEvents();
    renderPlanBadge();
    await refreshMissingPermissions();
    await renderActiveTabBox();
    renderSitesList();
  });

  function syncThemeUI() {
    if (typeof applyThemeAndAccent === 'function') {
      applyThemeAndAccent(state.prefs.themeMode, state.prefs.accentColor);
    }
  }

  function renderPlanBadge() {
    const badge = document.getElementById('sp-plan-badge');
    if (badge) {
      badge.textContent = getLicenseState().plan_label || 'Free';
    }
  }

  // ---------------------------------------------------------------------------
  // Header & Suche
  // ---------------------------------------------------------------------------

  function bindHeaderEvents() {
    const themeBtn = document.getElementById('sp-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', async () => {
        const order = ['system', 'light', 'dark'];
        const next = order[(order.indexOf(state.prefs.themeMode) + 1) % order.length];
        state.prefs.themeMode = next;
        await storageSet({ themeMode: next });
        syncThemeUI();
      });
    }

    const refreshBtn = document.getElementById('sp-refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'CHECK_ALL_SITES' });
      });
    }

    const openDashBtn = document.getElementById('sp-open-dashboard');
    if (openDashBtn) {
      openDashBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
      });
    }

    const searchInput = document.getElementById('sp-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const value = e.target.value.trim().toLowerCase();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          state.searchQuery = value;
          renderSitesList();
        }, SEARCH_DEBOUNCE_MS);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Aktiver Tab Kontext (.sp-active-context)
  // ---------------------------------------------------------------------------

  async function renderActiveTabBox() {
    const box = document.getElementById('sp-active-tab-box');
    if (!box) return;

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.startsWith('http')) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    let parsedTabUrl;
    try {
      parsedTabUrl = new URL(tab.url);
    } catch {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    const origin = parsedTabUrl.origin;
    const matched = state.sites.find((s) => {
      try {
        return new URL(s.url).origin === origin;
      } catch {
        return s.url.replace(/\/+$/, '') === origin;
      }
    });

    if (matched) {
      const cleanUrl = matched.url.replace(/\/+$/, '');
      const isWpAdmin = parsedTabUrl.pathname.includes('/wp-admin');
      const hasAutoLogin = Boolean(matched.username && matched.appPassword);
      const missingPerm = state.missingPermissions.has(matched.id);
      const bricksBaseUrl = `${parsedTabUrl.origin}${parsedTabUrl.pathname}`;

      box.hidden = false;
      box.innerHTML = `
        <div class="sp-active-context">
          <div class="sp-active-context__label">${escapeHtml(t('activeTabDetected', 'Active tab detected'))}</div>
          <div class="sp-active-context__title">${escapeHtml(matched.name)}</div>
          ${
            missingPerm
              ? `<div style="margin: 0.6rem 0; font-size: 1.15rem; color: var(--danger);">
                   ${escapeHtml(t('hostPermissionMissingHint', 'Browser host permission missing for status & auto-login.'))}
                 </div>`
              : ''
          }
          <div class="sp-active-context__links">
            ${
              missingPerm
                ? `<button type="button" class="owpd-btn owpd-btn--primary owpd-btn--sm" id="sp-context-grant-perm" data-site-id="${escapeHtml(matched.id)}">${escapeHtml(t('grantPermissionBtn', 'Grant Access'))}</button>`
                : isWpAdmin
                ? `<a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener noreferrer">Frontend ↗</a>`
                : hasAutoLogin
                ? `<button type="button" class="owpd-btn owpd-btn--login owpd-btn--sm" id="sp-context-autologin" data-site-id="${escapeHtml(matched.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                : `<a class="owpd-btn owpd-btn--login owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener noreferrer">WP-Admin</a>`
            }
            <a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/plugins.php" target="_blank" rel="noopener noreferrer">${escapeHtml(t('plugins', 'Plugins'))}</a>
            <a class="owpd-btn owpd-btn--sm" href="${escapeHtml(cleanUrl)}/wp-admin/update-core.php" target="_blank" rel="noopener noreferrer">${escapeHtml(t('updates', 'Updates'))}</a>
            ${
              matched.bricksActive
                ? `<a class="owpd-btn owpd-btn--sm" href="${escapeHtml(bricksBaseUrl)}?bricks=run" target="_blank" rel="noopener noreferrer">Bricks</a>`
                : ''
            }
          </div>
        </div>
      `;

      document.getElementById('sp-context-grant-perm')?.addEventListener('click', async () => {
        const granted = await requestHostPermissionForOrigin(origin);
        if (granted) {
          await refreshMissingPermissions();
          await renderActiveTabBox();
          renderSitesList();
          chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: matched.id });
        }
      });

      document.getElementById('sp-context-autologin')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId: btn.dataset.siteId }, (res) => {
          btn.disabled = false;
          btn.textContent = originalText;
          if (chrome.runtime.lastError || !res?.ok) {
            alert(
              t(
                'loginFailed',
                '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                [res?.error || chrome.runtime.lastError?.message || 'Error']
              )
            );
          }
        });
      });
      return;
    }

    const urlValidation = validateAndNormalizeSiteUrl(origin);
    const allowed = canAddSite(state.sites.length);
    const maxSites = getMaxSites();
    const lic = getLicenseState();
    const nextPlan = lic.plan === 'free' ? 'Pro' : 'Ultimate';

    box.hidden = false;
    box.innerHTML = `
      <div class="sp-active-context" style="display:flex;justify-content:space-between;align-items:center;gap:0.8rem;">
        <div style="min-width:0;">
          <div class="sp-active-context__label">${escapeHtml(t('activeTabDetected', 'Active tab detected'))}</div>
          <div class="owpd-master-card__url" style="margin-top:0;">${escapeHtml(origin.replace(/^https?:\/\//, ''))}</div>
        </div>
        <button type="button" id="sp-quick-add-btn" class="owpd-btn owpd-btn--sm ${allowed && urlValidation.ok ? 'owpd-btn--primary' : ''}">
          ${!urlValidation.ok ? 'HTTPS only' : allowed ? '+ Add' : `Limit (${state.sites.length}/${maxSites})`}
        </button>
      </div>
    `;

    const quickAddBtn = document.getElementById('sp-quick-add-btn');
    if (quickAddBtn) {
      quickAddBtn.addEventListener('click', async () => {
        if (!urlValidation.ok) {
          alert(urlValidation.error);
          return;
        }

        // Frischen Stand aus Storage laden, um Lost-Update-Race zu vermeiden
        const latestStore = await storageGet(['sites']);
        const currentSites = Array.isArray(latestStore.sites) ? latestStore.sites : [];

        if (!canAddSite(currentSites.length)) {
          alert(
            t(
              'licenseLimitReachedToast',
              'Limit reached ($1/$2). Upgrade to OWPD $3 to add more sites.',
              [currentSites.length, maxSites, nextPlan]
            )
          );
          return;
        }

        if (currentSites.some((s) => s.url.replace(/\/+$/, '') === urlValidation.url)) {
          state.sites = currentSites;
          await renderActiveTabBox();
          renderSitesList();
          return;
        }

        const granted = await requestHostPermissionForOrigin(urlValidation.origin);
        if (!granted) {
          alert(
            t(
              'hostPermissionDenied',
              'Host permission was denied. OWPD cannot connect to this site without permission.'
            )
          );
          return;
        }

        const now = Date.now();
        const newSite = {
          id: 'site-' + now.toString(36) + Math.random().toString(36).slice(2, 6),
          name: tab.title ? tab.title.split('–')[0].trim() : urlValidation.origin.replace(/^https?:\/\//, ''),
          url: urlValidation.url,
          category: '',
          username: '',
          appPassword: '',
          notes: '',
          status: 'neutral',
          createdAt: now,
          updatedAt: now,
        };

        const updatedSites = [...currentSites, newSite];
        await storageSet({ sites: updatedSites });
        state.sites = updatedSites;
        await refreshMissingPermissions();
        await renderActiveTabBox();
        renderSitesList();

        chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: newSite.id });
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Site-Karten (.sp-card → exakt wie Master Card)
  // ---------------------------------------------------------------------------

  function renderSitesList() {
    const list = document.getElementById('sp-sites-list');
    if (!list) return;

    const filtered = state.sites.filter((site) => {
      if (!state.searchQuery) return true;
      const hay = `${site.name} ${site.url} ${site.category || ''}`.toLowerCase();
      return hay.includes(state.searchQuery);
    });

    if (filtered.length === 0) {
      list.innerHTML = `
        <div class="owpd-empty">
          <p style="margin:0 0 1rem;">${escapeHtml(t('emptyDock', 'No WordPress sites in your dock yet.'))}</p>
          <button type="button" id="sp-empty-dash-btn" class="owpd-btn owpd-btn--primary owpd-btn--sm">
            ${escapeHtml(t('createInDashboard', 'Add in Dashboard'))}
          </button>
        </div>
      `;
      document.getElementById('sp-empty-dash-btn')?.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
      });
      return;
    }

    list.innerHTML = filtered
      .map((site) => {
        const cleanUrl = site.url.replace(/\/+$/, '');
        const hasAutoLogin = Boolean(site.username && site.appPassword);
        const missingPerm = state.missingPermissions.has(site.id);
        const updatesTotal = getSiteUpdateCount(site);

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
          <article class="sp-card owpd-master-card" data-id="${escapeHtml(site.id)}">
            <div class="owpd-master-card__top">
              <div>
                <h3 class="owpd-master-card__name">${escapeHtml(site.name)}</h3>
                <a href="${escapeHtml(cleanUrl)}/" target="_blank" rel="noopener noreferrer" class="owpd-master-card__url">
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
                missingPerm
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--primary" data-action="grant-permission" data-id="${escapeHtml(site.id)}">${escapeHtml(t('grantPermissionBtn', 'Grant Access'))}</button>`
                  : hasAutoLogin
                  ? `<button type="button" class="owpd-btn owpd-btn--sm owpd-btn--login" data-action="autologin" data-id="${escapeHtml(site.id)}">${escapeHtml(t('oneClickLogin', '1-Click Login'))}</button>`
                  : `<a href="${escapeHtml(cleanUrl)}/wp-admin/" target="_blank" rel="noopener noreferrer" class="owpd-btn owpd-btn--sm owpd-btn--login">${escapeHtml(t('adminShort', 'Admin'))}</a>`
              }
              <button type="button" class="owpd-btn owpd-btn--sm" data-action="open-details" data-id="${escapeHtml(site.id)}">${escapeHtml(t('detailsArrow', 'Details →'))}</button>
            </div>
          </article>
        `;
      })
      .join('');

    list.querySelectorAll('[data-action="grant-permission"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const site = state.sites.find((s) => s.id === btn.dataset.id);
        if (!site) return;
        try {
          const origin = new URL(site.url).origin;
          const granted = await requestHostPermissionForOrigin(origin);
          if (granted) {
            await refreshMissingPermissions();
            await renderActiveTabBox();
            renderSitesList();
            chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
          }
        } catch {
          // Ungültige URL
        }
      });
    });

    list.querySelectorAll('[data-action="autologin"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const siteId = btn.dataset.id;
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('tokenLoading', 'Token...');

        chrome.runtime.sendMessage({ type: 'ONE_CLICK_LOGIN', siteId }, (res) => {
          btn.disabled = false;
          btn.textContent = origText;
          if (chrome.runtime.lastError || !res?.ok) {
            alert(
              t(
                'loginFailed',
                '1-Click login failed ($1). Check OWPD Companion & Application Password.',
                [res?.error || chrome.runtime.lastError?.message || 'Error']
              )
            );
          }
        });
      });
    });

    list.querySelectorAll('[data-action="open-details"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD', siteId: btn.dataset.id });
      });
    });

    list.querySelectorAll('[data-action="open-security"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD', siteId: `${btn.dataset.id}&sec=1` });
      });
    });
  }
})();
