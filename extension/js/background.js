/**
 * OWPD Background Service Worker
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.4-beta
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

importScripts('/js/license.js', '/js/security.js');

const BADGE_STYLE = 'dot';
const CHECK_CONCURRENCY = 4;

const ACCENT_BADGE_COLORS = {
  'carbon-orange': '#e8501f',
  'electric-cobalt': '#2563eb',
  'emerald-mint': '#059669',
  'amber-volt': '#d97706',
  'cyber-violet': '#7c3aed',
  'crimson-rose': '#e11d48',
};

const notificationSiteMap = new Map();
let activeCheckAllPromise = null;

function msg(key, substitutions = []) {
  return chrome.i18n.getMessage(key, substitutions) || key;
}

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('OWPD SidePanel Error:', err));

async function ensureAlarms() {
  const autoCheck = await chrome.alarms.get('owpdAutoCheck');
  if (!autoCheck) {
    chrome.alarms.create('owpdAutoCheck', { periodInMinutes: 60 });
  }

  const licenseCheck = await chrome.alarms.get('owpdLicenseRevalidate');
  if (!licenseCheck) {
    chrome.alarms.create('owpdLicenseRevalidate', { periodInMinutes: 720 });
  }
}

async function initBackground() {
  await ensureAlarms();
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }
  await checkAllStoredSites();
}

chrome.runtime.onInstalled.addListener(() => {
  initBackground();
});

chrome.runtime.onStartup.addListener(() => {
  initBackground();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'owpdAutoCheck') {
    await checkAllStoredSites();
  }
  if (alarm.name === 'owpdLicenseRevalidate' && self.OWPDLicense) {
    await self.OWPDLicense.init({ autoRevalidate: true });
  }
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  const siteId = notificationSiteMap.get(notificationId) || null;
  await openOrFocusDashboard(siteId);
  chrome.notifications.clear(notificationId);
  notificationSiteMap.delete(notificationId);
});

chrome.notifications.onClosed.addListener((notificationId) => {
  notificationSiteMap.delete(notificationId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.sites || changes.accentColor)) {
    chrome.storage.local.get(['sites', 'accentColor']).then(({ sites = [], accentColor }) => {
      updateExtensionBadge(sites, accentColor);
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'CHECK_ALL_SITES') {
    checkAllStoredSites().then((sites) => sendResponse({ ok: true, sites }));
    return true;
  }

  if (message.type === 'CHECK_SINGLE_SITE') {
    checkSingleSiteById(message.siteId).then((site) => sendResponse({ ok: true, site }));
    return true;
  }

  if (message.type === 'SCAN_SITE_SECURITY') {
    scanSingleSiteSecurityById(message.siteId, Boolean(message.forceRefresh))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'OPEN_DASHBOARD') {
    openOrFocusDashboard(message.siteId || null).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'ONE_CLICK_LOGIN') {
    executeOneClickLogin(message.siteId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'SEND_TEST_NOTIFICATION') {
    const notifId = `owpd-test-${Date.now()}`;
    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifTestTitle'),
      message: msg('notifTestBody'),
      priority: 1,
    });
    sendResponse({ ok: true });
    return true;
  }
});

function hasProAccess() {
  return Boolean(self.OWPDLicense && typeof self.OWPDLicense.hasPro === 'function' && self.OWPDLicense.hasPro());
}

function compactSecurityResult(sec) {
  if (!sec || typeof sec !== 'object') return sec;
  return {
    ...sec,
    items: Array.isArray(sec.items)
      ? sec.items.map((item) => ({
          ...item,
          description: item.description ? String(item.description).slice(0, 320) : '',
        }))
      : [],
  };
}

/**
 * Mergt frische Status-Felder pro Site-ID auf den aktuellen Storage-Stand,
 * damit parallele Bearbeitungen durch den Nutzer nicht überschrieben werden.
 */
async function mergeSiteStatusesIntoStorage(statusMap) {
  const { sites: latestSites = [] } = await chrome.storage.local.get('sites');
  const merged = latestSites.map((current) => {
    const patch = statusMap.get(current.id);
    if (!patch) return current;
    return {
      ...current,
      ...patch,
      name: current.name,
      category: current.category,
      url: current.url,
      username: current.username,
      appPassword: current.appPassword,
      notes: current.notes,
    };
  });

  await chrome.storage.local.set({ sites: merged });
  return merged;
}

/**
 * 1-Click Admin Login (mit strikter Origin-Validierung der zurückgegebenen login_url)
 */
async function executeOneClickLogin(siteId) {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const site = sites.find((s) => s.id === siteId);
  if (!site || !site.username || !site.appPassword) {
    return { ok: false, error: 'Missing credentials' };
  }

  const cleanUrl = site.url.replace(/\/$/, '');
  const expectedOrigin = new URL(cleanUrl).origin;
  const token = btoa(`${site.username}:${site.appPassword}`);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  let res;
  try {
    res = await fetch(`${cleanUrl}/wp-json/owpd/v1/login-token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${token}`,
        'X-OWPD-Authorization': `Basic ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!data.login_url) {
    throw new Error('No login URL returned');
  }

  let parsedLoginUrl;
  try {
    parsedLoginUrl = new URL(String(data.login_url));
  } catch (_) {
    throw new Error('Invalid login URL returned');
  }

  if (
    (parsedLoginUrl.protocol !== 'https:' && parsedLoginUrl.protocol !== 'http:') ||
    parsedLoginUrl.origin !== expectedOrigin
  ) {
    throw new Error('Login URL origin mismatch');
  }

  await chrome.tabs.create({ url: parsedLoginUrl.href });
  return { ok: true };
}

async function openOrFocusDashboard(siteId) {
  const baseUrl = chrome.runtime.getURL('views/dashboard.html');
  const targetUrl = siteId ? `${baseUrl}#site=${encodeURIComponent(siteId)}` : baseUrl;

  const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existingTabs.length > 0) {
    const tab = existingTabs[0];
    await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: targetUrl });
  }
}

function getSiteUpdateCount(site) {
  return (
    (site.pluginsCount || 0) +
    (site.themesCount || 0) +
    (site.translationsCount || 0) +
    (site.coreUpdate ? 1 : 0)
  );
}

function isSiteOfflineOrError(site) {
  return site.status === 'offline' || site.status === 'error' || site.status === 'auth_error';
}

async function evaluateSiteNotifications(previousSite, updatedSite, prefs) {
  const { notifyOffline = true, notifyUpdates = true } = prefs;

  if (notifyOffline && isSiteOfflineOrError(updatedSite) && !isSiteOfflineOrError(previousSite)) {
    const notifId = `owpd-offline-${updatedSite.id}-${Date.now()}`;
    notificationSiteMap.set(notifId, updatedSite.id);

    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifOfflineTitle', [updatedSite.name]),
      message: msg('notifOfflineBody', [updatedSite.url]),
      priority: 2,
    });
  }

  const prevUpdates = getSiteUpdateCount(previousSite);
  const nextUpdates = getSiteUpdateCount(updatedSite);

  if (notifyUpdates && nextUpdates > 0 && nextUpdates > prevUpdates) {
    const notifId = `owpd-updates-${updatedSite.id}-${Date.now()}`;
    notificationSiteMap.set(notifId, updatedSite.id);

    const bodyText =
      nextUpdates === 1
        ? msg('notifUpdatesBodySingle', [updatedSite.name])
        : msg('notifUpdatesBodyPlural', [updatedSite.name, String(nextUpdates)]);

    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: msg('notifUpdatesTitle', [updatedSite.name]),
      message: bodyText,
      priority: 1,
    });
  }

  if (hasProAccess() && updatedSite.security && updatedSite.security.counts) {
    const prevVulns = previousSite.security?.counts?.total || 0;
    const nextVulns = updatedSite.security.counts.total || 0;

    if (nextVulns > 0 && nextVulns > prevVulns) {
      const notifId = `owpd-vuln-${updatedSite.id}-${Date.now()}`;
      notificationSiteMap.set(notifId, updatedSite.id);

      const bodyText =
        nextVulns === 1
          ? msg('notifVulnBodySingle', [updatedSite.name])
          : msg('notifVulnBodyPlural', [updatedSite.name, String(nextVulns)]);

      chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title: msg('notifVulnTitle', [updatedSite.name]),
        message: bodyText,
        priority: 2,
      });
    }
  }
}

async function fetchSiteStatusPatch(site) {
  const cleanUrl = site.url.replace(/\/$/, '');
  const hasAuth = Boolean(site.username && site.appPassword);
  const endpoint = hasAuth ? `${cleanUrl}/wp-json/owpd/v1/status` : `${cleanUrl}/wp-json/`;

  const headers = { Accept: 'application/json' };
  if (hasAuth) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    headers.Authorization = `Basic ${token}`;
    headers['X-OWPD-Authorization'] = `Basic ${token}`;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let response;
    try {
      response = await fetch(endpoint, { headers, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      return {
        status: response.status === 401 || response.status === 403 ? 'auth_error' : 'error',
        httpCode: response.status,
        lastChecked: Date.now(),
      };
    }

    const data = await response.json();

    if (hasAuth) {
      const scanContext = {
        ...site,
        status: 'online',
        httpCode: 200,
        companionActive: true,
        wpVersion: data.wp_version || '',
        phpVersion: data.php_version || '',
        installedPlugins: Array.isArray(data.installed_plugins) ? data.installed_plugins : [],
        installedThemes: Array.isArray(data.installed_themes) ? data.installed_themes : [],
      };

      const statusPatch = {
        status: 'online',
        httpCode: 200,
        companionActive: true,
        wpVersion: data.wp_version || '',
        phpVersion: data.php_version || '',
        coreUpdate: Boolean(data.core_update),
        newWpVersion: data.new_wp_version || '',
        pluginsCount: Number(data.plugins_count || 0),
        pluginsUpdates: Array.isArray(data.plugins_updates) ? data.plugins_updates : [],
        themesCount: Number(data.themes_count || 0),
        themesUpdates: Array.isArray(data.themes_updates) ? data.themes_updates : [],
        translationsCount: Number(data.translations_count || 0),
        translationsUpdates: Array.isArray(data.translations_updates) ? data.translations_updates : [],
        bricksActive: Boolean(data.bricks_active),
        bricksVersion: data.bricks_version || '',
        lastChecked: Date.now(),
      };

      if (hasProAccess() && self.OWPDSecurity) {
        const securityResult = await self.OWPDSecurity.scanSite(scanContext, { forceRefresh: false });
        if (securityResult) {
          statusPatch.security = compactSecurityResult(securityResult);
        }
      }

      return statusPatch;
    }

    return {
      status: 'online',
      httpCode: 200,
      companionActive: false,
      lastChecked: Date.now(),
    };
  } catch (err) {
    return {
      status: 'offline',
      httpCode: 0,
      lastChecked: Date.now(),
    };
  }
}

async function scanSingleSiteSecurityById(siteId, forceRefresh = true) {
  try {
    if (self.OWPDLicense) {
      await self.OWPDLicense.init();
    }
    if (!hasProAccess()) {
      return { ok: false, error: 'PRO_REQUIRED' };
    }

    const { sites = [], accentColor } = await chrome.storage.local.get(['sites', 'accentColor']);
    const targetSite = sites.find((s) => s.id === siteId);
    if (!targetSite) return { ok: false, error: 'SITE_NOT_FOUND' };
    if (!targetSite.companionActive) return { ok: false, error: 'COMPANION_REQUIRED' };
    if (!targetSite.username || !targetSite.appPassword) {
      return { ok: false, error: 'MISSING_CREDENTIALS' };
    }

    const cleanUrl = targetSite.url.replace(/\/$/, '');
    const token = btoa(`${targetSite.username}:${targetSite.appPassword}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let statusRes;
    try {
      statusRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/status`, {
        headers: {
          Authorization: `Basic ${token}`,
          'X-OWPD-Authorization': `Basic ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!statusRes.ok) {
      return { ok: false, error: `HTTP_${statusRes.status}` };
    }

    const statusData = await statusRes.json();
    const scanTarget = {
      ...targetSite,
      wpVersion: statusData.wp_version || targetSite.wpVersion || '',
      installedPlugins: Array.isArray(statusData.installed_plugins) ? statusData.installed_plugins : [],
      installedThemes: Array.isArray(statusData.installed_themes) ? statusData.installed_themes : [],
    };

    const securityResult = await self.OWPDSecurity.scanSite(scanTarget, { forceRefresh });
    const compacted = compactSecurityResult(securityResult);

    const statusMap = new Map([[siteId, { security: compacted }]]);
    const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
    const updatedSite = mergedSites.find((s) => s.id === siteId) || { ...targetSite, security: compacted };

    await updateExtensionBadge(mergedSites, accentColor);
    return { ok: true, site: updatedSite };
  } catch (err) {
    const errCode = err?.name === 'AbortError' ? 'TIMEOUT' : err?.message || 'SCAN_FAILED';
    return { ok: false, error: errCode };
  }
}

async function checkSingleSiteById(siteId) {
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }

  const {
    sites = [],
    accentColor,
    notifyOffline = true,
    notifyUpdates = true,
  } = await chrome.storage.local.get(['sites', 'accentColor', 'notifyOffline', 'notifyUpdates']);

  const previousSite = sites.find((s) => s.id === siteId);
  if (!previousSite) return null;

  const statusPatch = await fetchSiteStatusPatch(previousSite);
  const previewUpdated = { ...previousSite, ...statusPatch };

  const statusMap = new Map([[siteId, statusPatch]]);
  const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
  const finalSite = mergedSites.find((s) => s.id === siteId) || previewUpdated;

  await evaluateSiteNotifications(previousSite, finalSite, { notifyOffline, notifyUpdates });
  await updateExtensionBadge(mergedSites, accentColor);
  return finalSite;
}

async function checkAllStoredSites() {
  if (activeCheckAllPromise) {
    return activeCheckAllPromise;
  }

  activeCheckAllPromise = (async () => {
    try {
      if (self.OWPDLicense) {
        await self.OWPDLicense.init();
      }

      const {
        sites = [],
        accentColor,
        notifyOffline = true,
        notifyUpdates = true,
      } = await chrome.storage.local.get(['sites', 'accentColor', 'notifyOffline', 'notifyUpdates']);

      if (sites.length === 0) {
        await updateExtensionBadge([], accentColor);
        return [];
      }

      const statusMap = new Map();
      let cursor = 0;

      const worker = async () => {
        while (cursor < sites.length) {
          const currentIndex = cursor++;
          const previousSite = { ...sites[currentIndex] };
          const patch = await fetchSiteStatusPatch(previousSite);
          statusMap.set(previousSite.id, patch);

          const previewUpdated = { ...previousSite, ...patch };
          await evaluateSiteNotifications(previousSite, previewUpdated, { notifyOffline, notifyUpdates });
        }
      };

      const workerCount = Math.min(CHECK_CONCURRENCY, sites.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      const mergedSites = await mergeSiteStatusesIntoStorage(statusMap);
      await updateExtensionBadge(mergedSites, accentColor);
      return mergedSites;
    } finally {
      activeCheckAllPromise = null;
    }
  })();

  return activeCheckAllPromise;
}

async function updateExtensionBadge(sites, accentColor = 'carbon-orange') {
  let totalUpdates = 0;
  let offlineCount = 0;
  let criticalOrHighVulns = 0;

  for (const s of sites) {
    if (isSiteOfflineOrError(s)) {
      offlineCount++;
    }
    totalUpdates += getSiteUpdateCount(s);
    if (s.security && s.security.counts) {
      criticalOrHighVulns += (s.security.counts.critical || 0) + (s.security.counts.high || 0);
    }
  }

  if (offlineCount > 0 || criticalOrHighVulns > 0) {
    await chrome.action.setBadgeText({ text: BADGE_STYLE === 'dot' ? '•' : '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#d12a2a' });
    await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    return;
  }

  if (totalUpdates > 0) {
    const badgeColor = ACCENT_BADGE_COLORS[accentColor] || ACCENT_BADGE_COLORS['carbon-orange'];
    await chrome.action.setBadgeText({
      text: BADGE_STYLE === 'dot' ? '•' : String(totalUpdates),
    });
    await chrome.action.setBadgeBackgroundColor({ color: badgeColor });
    await chrome.action.setBadgeTextColor({ color: '#ffffff' });
    return;
  }

  await chrome.action.setBadgeText({ text: '' });
}
