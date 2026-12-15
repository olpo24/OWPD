/**
 * OWPD Remote Updates Controller
 * Free: Individual Core, Plugin, Theme & Translation updates
 * Pro / Ultimate: Checkbox multi-select & batch updates
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 1.1.0
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */
(() => {
  'use strict';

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

  function encodeBasicAuth(username, appPassword) {
    const raw = `${username}:${appPassword}`;
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  // Fallback-Stecker-Icon (analog zu WordPress update-core.php)
  const FALLBACK_PLUGIN_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M16 7V3h-2v4h-4V3H8v4H6v5c0 2.97 2.16 5.43 5 5.91V21h2v-3.09c2.84-.48 5-2.94 5-5.91V7h-2z"/>
    </svg>
  `;

  const FALLBACK_THEME_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M18 4V3c0-.55-.45-1-1-1H5c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V6h1v4H9v11c0 .55.45 1 1 1h2c.55 0 1-.45 1-1v-9h8V4h-3z"/>
    </svg>
  `;

  const FALLBACK_CORE_SVG = `
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.486 2 2 6.486 2 12s4.486 10 10 10 10-4.486 10-10S17.514 2 12 2zm0 18c-4.411 0-8-3.589-8-8 0-1.15.249-2.241.689-3.23l3.797 10.405C6.245 18.089 4 15.308 4 12zm8 0c-.781 0-1.535-.116-2.249-.324l2.388-6.938 2.447 6.706c.016.039.035.075.055.111A7.943 7.943 0 0 1 12 20zm1.106-11.732c.48-.025.912-.076.912-.076.43-.051.379-.682-.051-.657 0 0-1.291.101-2.125.101-.784 0-2.101-.101-2.101-.101-.43-.025-.481.632-.051.657 0 0 .407.051.836.076l1.242 3.404-1.745 5.233-2.903-8.637c.481-.025.912-.076.912-.076.43-.051.379-.682-.051-.657 0 0-1.291.101-2.125.101-.15 0-.326-.004-.511-.01C6.817 5.29 9.234 4 12 4c2.083 0 3.98.797 5.405 2.102-.034-.002-.067-.007-.102-.007-.784 0-1.34.682-1.34 1.415 0 .657.379 1.213.784 1.87.303.531.657 1.213.657 2.198 0 .682-.262 1.473-.606 2.576l-.795 2.655-2.897-8.541z"/>
    </svg>
  `;

  // Laufzeit-State pro Site (Auswahl & laufende Updates)
  const siteStates = new Map();
  let unloadGuardBound = false;

  function getSiteState(siteId) {
    if (!siteStates.has(siteId)) {
      siteStates.set(siteId, {
        selectedPlugins: new Set(),
        selectedThemes: new Set(),
        updatingKeys: new Set(), // z. B. "core:core", "plugin:akismet/akismet.php", "theme:bricks", "translations:translations"
        errorsByKey: new Map(),
      });
    }
    return siteStates.get(siteId);
  }

  function isAnySiteUpdating() {
    for (const st of siteStates.values()) {
      if (st.updatingKeys.size > 0) return true;
    }
    return false;
  }

  function handleBeforeUnload(e) {
    if (!isAnySiteUpdating()) return;
    e.preventDefault();
    e.returnValue = t('updRunningGuardMsg', 'Remote updates are currently in progress. Leave this page anyway?');
    return e.returnValue;
  }

  function syncUnloadGuard() {
    const running = isAnySiteUpdating();
    if (running && !unloadGuardBound) {
      window.addEventListener('beforeunload', handleBeforeUnload);
      unloadGuardBound = true;
    } else if (!running && unloadGuardBound) {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unloadGuardBound = false;
    }
  }

  function resolvePluginTarget(p) {
    if (p.plugin) return String(p.plugin);
    if (p.slug) return `${p.slug}/${p.slug}.php`;
    return '';
  }

  function renderIconBox(iconUrl, fallbackSvg) {
    if (iconUrl && /^https?:\/\//i.test(iconUrl)) {
      return `
        <div class="owpd-plugin-icon">
          <img src="${escapeHtml(iconUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">
        </div>
      `;
    }
    return `<div class="owpd-plugin-icon">${fallbackSvg}</div>`;
  }

  function attachImageFallbacks(container) {
    container.querySelectorAll('.owpd-plugin-icon img').forEach((img) => {
      img.addEventListener('error', () => {
        const box = img.parentElement;
        if (box) {
          box.innerHTML = FALLBACK_PLUGIN_SVG;
        }
      }, { once: true });
    });
  }

  async function executeSingleUpdateRequest(site, type, target) {
    const cleanUrl = String(site.url || '').trim().replace(/\/+$/, '');
    const endpoint = `${cleanUrl}/wp-json/owpd/v1/updates/run`;
    const token = encodeBasicAuth(site.username, site.appPassword);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000); // 2 Min. Timeout pro Einzel-Update

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Basic ${token}`,
          'X-OWPD-Authorization': `Basic ${token}`,
        },
        body: JSON.stringify({ type, target }),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await res.json();
      } catch (_) {
        data = null;
      }

      if (res.status === 404 && data && data.code === 'rest_no_route') {
        throw new Error(
          t('updCompanionVersionHint', 'Please update the OWPD Companion plugin on this site to use remote updates.')
        );
      }

      if (!res.ok || !data || data.ok === false) {
        const msg = (data && data.message) ? data.message : `HTTP ${res.status}`;
        throw new Error(msg);
      }

      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Request timed out (120s).');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function renderSection(containerEl, site, options = {}) {
    if (!containerEl) return;

    const {
      hasPro = false,
      onPromptUpgrade = () => {},
      onNotify = () => {},
      onSiteUpdated = () => {},
    } = options;

    if (!site || !site.id) {
      containerEl.innerHTML = '';
      return;
    }

    const uiLang = (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) || 'en';
    const dateLocale = uiLang.startsWith('de') ? 'de-DE' : 'en-US';
    const formattedDate = site.lastChecked ? new Date(site.lastChecked).toLocaleString(dateLocale) : '–';

    // Nicht mit Companion verbunden -> Hinweis-Karte
    if (!site.companionActive) {
      containerEl.innerHTML = `
        <div class="owpd-detail-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;margin-bottom:1.2rem;">
            <strong style="font-size:1.45rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
            <span style="font-size:1.2rem;color:var(--text-muted);">${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}</span>
          </div>
          <div style="padding:1.2rem;background:var(--bg-surface-alt);border:1px solid var(--border-color);border-radius:var(--radius-md);font-size:1.3rem;color:var(--text-muted);">
            ${escapeHtml(t('companionHint', 'Connect OWPD Companion with an Application Password to view live updates.'))}
          </div>
        </div>
      `;
      return;
    }

    const st = getSiteState(site.id);
    const pluginsList = Array.isArray(site.pluginsUpdates) ? site.pluginsUpdates : [];
    const themesList = Array.isArray(site.themesUpdates) ? site.themesUpdates : [];
    const translationsList = Array.isArray(site.translationsUpdates) ? site.translationsUpdates : [];
    const hasCore = Boolean(site.coreUpdate);

    // Verwaiste Auswahlen bereinigen
    const validPluginTargets = new Set(pluginsList.map(resolvePluginTarget));
    for (const sel of Array.from(st.selectedPlugins)) {
      if (!validPluginTargets.has(sel)) st.selectedPlugins.delete(sel);
    }
    const validThemeSlugs = new Set(themesList.map((th) => String(th.slug || th.name || '')));
    for (const sel of Array.from(st.selectedThemes)) {
      if (!validThemeSlugs.has(sel)) st.selectedThemes.delete(sel);
    }

    const totalUpdates =
      (hasCore ? 1 : 0) +
      pluginsList.length +
      themesList.length +
      translationsList.length;

    const isBusy = st.updatingKeys.size > 0;

    // Alles aktuell
    if (totalUpdates === 0) {
      containerEl.innerHTML = `
        <div class="owpd-detail-card">
          <div class="owpd-upd-header">
            <div>
              <strong style="font-size:1.5rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
              <div style="font-size:1.2rem;color:var(--text-muted);margin-top:0.25rem;">
                ${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}
              </div>
            </div>
            <button type="button" class="owpd-btn owpd-btn--sm" id="updates-btn-refresh">
              ${escapeHtml(t('testStatusNow', 'Status jetzt testen'))}
            </button>
          </div>
          <div style="color:var(--success);font-size:1.35rem;font-weight:500;">
            ${escapeHtml(t('allUpToDateMsg', '✓ Alle Plugins, Themes und Core sind auf dem neuesten Stand.'))}
          </div>
        </div>
      `;
      bindRefreshButton(containerEl, site, onSiteUpdated);
      return;
    }

    // --- 1. WordPress Core Sektion ---
    let coreSectionHtml = '';
    if (hasCore) {
      const key = 'core:core';
      const updating = st.updatingKeys.has(key);
      const err = st.errorsByKey.get(key);
      coreSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionCore', 'WordPress Core'))}</span>
              <span class="owpd-badge owpd-badge--neutral">1</span>
            </h3>
          </div>
          <div class="owpd-upd-table">
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${renderIconBox('', FALLBACK_CORE_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">WordPress</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(site.wpVersion || '–')} → <strong style="color:var(--text-main);">${escapeHtml(site.newWpVersion || 'neu')}</strong>
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                <button
                  type="button"
                  class="owpd-btn owpd-btn--sm"
                  data-upd-single-type="core"
                  data-upd-single-target="core"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${escapeHtml(updating ? t('updActionUpdating', 'Aktualisiere…') : t('updBatchCore', 'WordPress aktualisieren'))}
                </button>
              </div>
            </div>
          </div>
        </section>
      `;
    }

    // --- 2. Plugins Sektion ---
    let pluginsSectionHtml = '';
    if (pluginsList.length > 0) {
      const selectedCount = st.selectedPlugins.size;
      const allChecked = hasPro && pluginsList.length > 0 && selectedCount === pluginsList.length;

      const groupBtnLabel =
        hasPro && selectedCount > 0 && selectedCount < pluginsList.length
          ? t('updBatchPluginsSelected', 'Ausgewählte Plugins aktualisieren ($1)', [selectedCount])
          : t('updBatchPluginsAll', 'Alle Plugins aktualisieren ($1)', [pluginsList.length]);

      const selectBar = (pos) =>
        hasPro
          ? `
            <div class="owpd-upd-selectbar owpd-upd-selectbar--${pos}">
              <label class="owpd-upd-check-label">
                <input type="checkbox" class="owpd-upd-check" data-upd-select-all="plugin" ${allChecked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
                <span>${escapeHtml(t('updSelectAll', 'Alle auswählen'))}</span>
              </label>
              <span style="font-family:var(--font-mono);font-size:1.1rem;">
                ${escapeHtml(t('updSelectedCount', '$1 / $2 ausgewählt', [selectedCount, pluginsList.length]))}
              </span>
            </div>
          `
          : '';

      const pluginRows = pluginsList
        .map((p) => {
          const target = resolvePluginTarget(p);
          const key = `plugin:${target}`;
          const updating = st.updatingKeys.has(key);
          const err = st.errorsByKey.get(key);
          const checked = st.selectedPlugins.has(target);
          const testedHint = p.tested
            ? ` · <span style="color:var(--text-faint);">${escapeHtml(t('updTestedWithWp', 'Kompatibel mit WP $1', [p.tested]))}</span>`
            : '';

          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${
                  hasPro
                    ? `<input type="checkbox" class="owpd-upd-check" data-upd-item-type="plugin" data-upd-item-target="${escapeHtml(target)}" ${checked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>`
                    : ''
                }
                ${renderIconBox(p.icon_url, FALLBACK_PLUGIN_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(p.name || p.slug)}</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(p.version || '–')} → <strong style="color:var(--text-main);">${escapeHtml(p.new_version || 'neu')}</strong>${testedHint}
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                <button
                  type="button"
                  class="owpd-btn owpd-btn--sm"
                  data-upd-single-type="plugin"
                  data-upd-single-target="${escapeHtml(target)}"
                  ${isBusy || !target ? 'disabled' : ''}
                >
                  ${escapeHtml(updating ? t('updActionUpdating', 'Aktualisiere…') : t('updActionSingle', 'Aktualisieren'))}
                </button>
              </div>
            </div>
          `;
        })
        .join('');

      pluginsSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionPlugins', 'Plugins'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${pluginsList.length}</span>
            </h3>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              data-upd-batch-group="plugin"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(groupBtnLabel)}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
          <div class="owpd-upd-table">
            ${selectBar('top')}
            ${pluginRows}
            ${selectBar('bottom')}
          </div>
        </section>
      `;
    }

    // --- 3. Themes Sektion ---
    let themesSectionHtml = '';
    if (themesList.length > 0) {
      const selectedCount = st.selectedThemes.size;
      const allChecked = hasPro && themesList.length > 0 && selectedCount === themesList.length;

      const groupBtnLabel =
        hasPro && selectedCount > 0 && selectedCount < themesList.length
          ? t('updBatchThemesSelected', 'Ausgewählte Themes aktualisieren ($1)', [selectedCount])
          : t('updBatchThemesAll', 'Alle Themes aktualisieren ($1)', [themesList.length]);

      const selectBar = (pos) =>
        hasPro
          ? `
            <div class="owpd-upd-selectbar owpd-upd-selectbar--${pos}">
              <label class="owpd-upd-check-label">
                <input type="checkbox" class="owpd-upd-check" data-upd-select-all="theme" ${allChecked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>
                <span>${escapeHtml(t('updSelectAll', 'Alle auswählen'))}</span>
              </label>
              <span style="font-family:var(--font-mono);font-size:1.1rem;">
                ${escapeHtml(t('updSelectedCount', '$1 / $2 ausgewählt', [selectedCount, themesList.length]))}
              </span>
            </div>
          `
          : '';

      const themeRows = themesList
        .map((th) => {
          const slug = String(th.slug || th.name || '');
          const key = `theme:${slug}`;
          const updating = st.updatingKeys.has(key);
          const err = st.errorsByKey.get(key);
          const checked = st.selectedThemes.has(slug);

          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''} ${err ? 'is-error' : ''}">
              <div class="owpd-upd-row__left">
                ${
                  hasPro
                    ? `<input type="checkbox" class="owpd-upd-check" data-upd-item-type="theme" data-upd-item-target="${escapeHtml(slug)}" ${checked ? 'checked' : ''} ${isBusy ? 'disabled' : ''}>`
                    : ''
                }
                ${renderIconBox(th.icon_url, FALLBACK_THEME_SVG)}
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(th.name || slug)}</div>
                  <div class="owpd-upd-row__meta">
                    ${escapeHtml(th.version || '–')} → <strong style="color:var(--text-main);">${escapeHtml(th.new_version || 'neu')}</strong>
                  </div>
                  ${err ? `<div class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
                </div>
              </div>
              <div class="owpd-upd-row__right">
                <button
                  type="button"
                  class="owpd-btn owpd-btn--sm"
                  data-upd-single-type="theme"
                  data-upd-single-target="${escapeHtml(slug)}"
                  ${isBusy || !slug ? 'disabled' : ''}
                >
                  ${escapeHtml(updating ? t('updActionUpdating', 'Aktualisiere…') : t('updActionSingle', 'Aktualisieren'))}
                </button>
              </div>
            </div>
          `;
        })
        .join('');

      themesSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionThemes', 'Themes'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${themesList.length}</span>
            </h3>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              data-upd-batch-group="theme"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(groupBtnLabel)}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
          <div class="owpd-upd-table">
            ${selectBar('top')}
            ${themeRows}
            ${selectBar('bottom')}
          </div>
        </section>
      `;
    }

    // --- 4. Übersetzungen Sektion ---
    let translationsSectionHtml = '';
    if (translationsList.length > 0) {
      const key = 'translations:translations';
      const updating = st.updatingKeys.has(key);
      const err = st.errorsByKey.get(key);

      const trRows = translationsList
        .map((tr) => {
          const targetName = tr.slug ? `${tr.slug} (${tr.type || 'plugin'})` : 'WordPress Core';
          return `
            <div class="owpd-upd-row ${updating ? 'is-updating' : ''}">
              <div class="owpd-upd-row__left">
                <div class="owpd-upd-row__info">
                  <div class="owpd-upd-row__name">${escapeHtml(targetName)}</div>
                  <div class="owpd-upd-row__meta">
                    [${escapeHtml(tr.language || '')}] → <strong style="color:var(--text-main);">${escapeHtml(tr.version || 'neu')}</strong>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join('');

      translationsSectionHtml = `
        <section class="owpd-upd-section">
          <div class="owpd-upd-section__head">
            <h3 class="owpd-upd-section__title">
              <span>${escapeHtml(t('updSectionTranslations', 'Übersetzungen'))}</span>
              <span class="owpd-badge owpd-badge--neutral">${translationsList.length}</span>
            </h3>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm"
              data-upd-single-type="translations"
              data-upd-single-target="translations"
              ${isBusy ? 'disabled' : ''}
            >
              ${escapeHtml(updating ? t('updActionUpdating', 'Aktualisiere…') : t('updBatchTranslations', 'Übersetzungen aktualisieren ($1)', [translationsList.length]))}
            </button>
          </div>
          <div class="owpd-upd-table">
            ${trRows}
            ${err ? `<div style="padding:0.8rem 1.1rem;" class="owpd-upd-row__error">✕ ${escapeHtml(err)}</div>` : ''}
          </div>
        </section>
      `;
    }

    containerEl.innerHTML = `
      <div class="owpd-detail-card">
        <div class="owpd-upd-header">
          <div>
            <strong style="font-size:1.5rem;">${escapeHtml(t('pendingUpdatesTitle', 'Ausstehende Updates'))}</strong>
            <div style="font-size:1.2rem;color:var(--text-muted);margin-top:0.25rem;">
              ${escapeHtml(t('updCardSubtitle', 'Einzelne Updates sind im Free-Tarif enthalten · Mehrfachauswahl & Sammel-Updates ab OWPD Pro.'))}
              · ${escapeHtml(t('lastCheck', 'Letzter Check: $1', [formattedDate]))}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:0.8rem;flex-wrap:wrap;">
            <button type="button" class="owpd-btn owpd-btn--sm" id="updates-btn-refresh" ${isBusy ? 'disabled' : ''}>
              ${escapeHtml(t('testStatusNow', 'Status jetzt testen'))}
            </button>
            <button
              type="button"
              class="owpd-btn owpd-btn--sm ${hasPro ? 'owpd-btn--primary' : ''}"
              id="updates-btn-run-all"
              ${isBusy ? 'disabled' : ''}
            >
              <span>${escapeHtml(t('updBatchEverything', 'Alle $1 Updates ausführen', [totalUpdates]))}</span>
              ${!hasPro ? '<span class="owpd-badge owpd-badge--pro-locked" style="padding:0.1rem 0.45rem;font-size:0.95rem;">PRO</span>' : ''}
            </button>
          </div>
        </div>

        ${coreSectionHtml}
        ${pluginsSectionHtml}
        ${themesSectionHtml}
        ${translationsSectionHtml}
      </div>
    `;

    attachImageFallbacks(containerEl);
    bindRefreshButton(containerEl, site, onSiteUpdated);

    // Warteschlange ausführen
    async function runQueue(tasks) {
      if (!tasks.length || st.updatingKeys.size > 0) return;

      // owpd-companion selbst immer als allerletztes Update ausführen
      const sortedTasks = [...tasks].sort((a, b) => {
        const aSelf = a.type === 'plugin' && a.target.startsWith('owpd-companion/');
        const bSelf = b.type === 'plugin' && b.target.startsWith('owpd-companion/');
        if (aSelf === bSelf) return 0;
        return aSelf ? 1 : -1;
      });

      let successCount = 0;
      let failCount = 0;

      for (const task of sortedTasks) {
        const key = `${task.type}:${task.target}`;
        st.errorsByKey.delete(key);
        st.updatingKeys.add(key);
        syncUnloadGuard();
        renderSection(containerEl, site, options);

        try {
          await executeSingleUpdateRequest(site, task.type, task.target);
          successCount++;
          if (task.type === 'plugin') st.selectedPlugins.delete(task.target);
          if (task.type === 'theme') st.selectedThemes.delete(task.target);
        } catch (err) {
          failCount++;
          st.errorsByKey.set(key, err.message || 'Update failed');
        } finally {
          st.updatingKeys.delete(key);
          syncUnloadGuard();
          renderSection(containerEl, site, options);
        }
      }

      if (successCount > 0 && failCount === 0) {
        onNotify(t('updSuccessToast', '✓ $1 Update(s) erfolgreich installiert.', [successCount]), 'success');
      } else if (successCount > 0 && failCount > 0) {
        onNotify(t('updPartialErrorToast', '$1 aktualisiert, $2 fehlgeschlagen.', [successCount, failCount]), 'error');
      } else if (failCount > 0) {
        const firstErr = Array.from(st.errorsByKey.values())[0] || 'Update failed';
        onNotify(`✕ ${firstErr}`, 'error');
      }

      // Frischen Status & Security-Scan über background.js anstoßen
      if (successCount > 0 && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        try {
          const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
          if (res && res.site) {
            onSiteUpdated(res.site);
          }
        } catch (_) {
          // Storage-Listener im Dashboard aktualisiert automatisch nach
        }
      }
    }

    // Einzel-Update Buttons (Free & Pro)
    containerEl.querySelectorAll('[data-upd-single-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runQueue([{
          type: btn.dataset.updSingleType,
          target: btn.dataset.updSingleTarget,
        }]);
      });
    });

    // Gruppen-"Alle auswählen" Checkboxen (Pro)
    containerEl.querySelectorAll('[data-upd-select-all]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const groupType = cb.dataset.updSelectAll;
        if (groupType === 'plugin') {
          if (cb.checked) {
            pluginsList.forEach((p) => st.selectedPlugins.add(resolvePluginTarget(p)));
          } else {
            st.selectedPlugins.clear();
          }
        } else if (groupType === 'theme') {
          if (cb.checked) {
            themesList.forEach((th) => st.selectedThemes.add(String(th.slug || th.name || '')));
          } else {
            st.selectedThemes.clear();
          }
        }
        renderSection(containerEl, site, options);
      });
    });

    // Einzel-Checkboxen (Pro)
    containerEl.querySelectorAll('[data-upd-item-target]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const itemType = cb.dataset.updItemType;
        const target = cb.dataset.updItemTarget;
        const targetSet = itemType === 'plugin' ? st.selectedPlugins : st.selectedThemes;
        if (cb.checked) targetSet.add(target);
        else targetSet.delete(target);
        renderSection(containerEl, site, options);
      });
    });

    // Gruppen-Batch-Button ("Alle Plugins aktualisieren" / "Ausgewählte Plugins aktualisieren")
    containerEl.querySelectorAll('[data-upd-batch-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!hasPro) {
          onPromptUpgrade(t('updSectionPlugins', 'Sammel-Updates'), 'Pro');
          return;
        }
        const groupType = btn.dataset.updBatchGroup;
        if (groupType === 'plugin') {
          const chosen = st.selectedPlugins.size > 0
            ? pluginsList.filter((p) => st.selectedPlugins.has(resolvePluginTarget(p)))
            : pluginsList;
          runQueue(chosen.map((p) => ({ type: 'plugin', target: resolvePluginTarget(p) })));
        } else if (groupType === 'theme') {
          const chosen = st.selectedThemes.size > 0
            ? themesList.filter((th) => st.selectedThemes.has(String(th.slug || th.name || '')))
            : themesList;
          runQueue(chosen.map((th) => ({ type: 'theme', target: String(th.slug || th.name || '') })));
        }
      });
    });

    // Globaler Button "Alle X Updates ausführen" (Pro)
    containerEl.querySelector('#updates-btn-run-all')?.addEventListener('click', () => {
      if (!hasPro) {
        onPromptUpgrade(t('pendingUpdatesTitle', 'Sammel-Updates'), 'Pro');
        return;
      }
      const allTasks = [];
      if (hasCore) allTasks.push({ type: 'core', target: 'core' });
      pluginsList.forEach((p) => allTasks.push({ type: 'plugin', target: resolvePluginTarget(p) }));
      themesList.forEach((th) => allTasks.push({ type: 'theme', target: String(th.slug || th.name || '') }));
      if (translationsList.length > 0) allTasks.push({ type: 'translations', target: 'translations' });
      runQueue(allTasks);
    });
  }

  function bindRefreshButton(containerEl, site, onSiteUpdated) {
    containerEl.querySelector('#updates-btn-refresh')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ type: 'CHECK_SINGLE_SITE', siteId: site.id });
        if (res && res.site) {
          onSiteUpdated(res.site);
        }
      } finally {
        btn.disabled = false;
      }
    });
  }

  window.OWPDUpdater = {
    renderSection,
  };
})();
