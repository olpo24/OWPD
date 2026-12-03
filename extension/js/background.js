/**
 * OWPD Background Service Worker
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.2-beta
 */

importScripts('/js/license.js', '/js/security.js');

const BADGE_STYLE = 'dot';

const ACCENT_BADGE_COLORS = {
  'carbon-orange': '#e8501f',
  'electric-cobalt': '#2563eb',
  'emerald-mint': '#059669',
  'amber-volt': '#d97706',
  'cyber-violet': '#7c3aed',
  'crimson-rose': '#e11d48',
};

const notificationSiteMap = new Map();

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
    chrome.alarms.create('owpdLicenseRevalidate', { periodInMinutes: 720 }); // Alle 12 Stunden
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

/**
 * 1-Click Admin Login (in Free, Pro und Ultimate verfügbar).
 */
async function executeOneClickLogin(siteId) {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const site = sites.find((s) => s.id === siteId);
  if (!site || !site.username || !site.appPassword) {
    return { ok: false, error: 'Missing credentials' };
  }

  const cleanUrl = site.url.replace(/\/$/, '');
  const token = btoa(`${site.username}:${site.appPassword}`);

  const res = await fetch(`${cleanUrl}/wp-json/owpd/v1/login-token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data.login_url) {
    await chrome.tabs.create({ url: data.login_url });
    return { ok: true };
  }

  throw new Error('No login URL returned');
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

  // Pro/Ultimate Security-Alert bei neu entdeckten Sicherheitslücken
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

async function fetchSiteStatus(site) {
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
    const response = await fetch(endpoint, { headers, signal: controller.signal });
    clearTimeout(timeout);

    if (!response.ok) {
      return {
        ...site,
        status: response.status === 401 || response.status === 403 ? 'auth_error' : 'error',
        httpCode: response.status,
        lastChecked: Date.now(),
      };
    }

    const data = await response.json();

    if (hasAuth) {
      const nextSite = {
        ...site,
        status: 'online',
        httpCode: 200,
        companionActive: true,
        wpVersion: data.wp_version || '',
        phpVersion: data.php_version || '',
        coreUpdate: Boolean(data.core_update),
        newWpVersion: data.new_wp_version || '',
        pluginsCount: Number(data.plugins_count || 0),
        pluginsUpdates: Array.isArray(data.plugins_updates) ? data.plugins_updates : [],
        installedPlugins: Array.isArray(data.installed_plugins) ? data.installed_plugins : [],
        themesCount: Number(data.themes_count || 0),
        themesUpdates: Array.isArray(data.themes_updates) ? data.themes_updates : [],
        installedThemes: Array.isArray(data.installed_themes) ? data.installed_themes : [],
        translationsCount: Number(data.translations_count || 0),
        translationsUpdates: Array.isArray(data.translations_updates) ? data.translations_updates : [],
        bricksActive: Boolean(data.bricks_active),
        bricksVersion: data.bricks_version || '',
        lastChecked: Date.now(),
      };

      // Automatischer WPVulnerability-Scan für Pro & Ultimate
      if (hasProAccess() && self.OWPDSecurity) {
        const securityResult = await self.OWPDSecurity.scanSite(nextSite, { forceRefresh: false });
        if (securityResult) {
          nextSite.security = securityResult;
        }
      }

      return nextSite;
    }

    return {
      ...site,
      status: 'online',
      httpCode: 200,
      companionActive: false,
      lastChecked: Date.now(),
    };
  } catch (err) {
    return {
      ...site,
      status: 'offline',
      httpCode: 0,
      lastChecked: Date.now(),
    };
  }
}

async function scanSingleSiteSecurityById(siteId, forceRefresh = true) {
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }
  if (!hasProAccess()) {
    return { ok: false, error: 'PRO_REQUIRED' };
  }

  const { sites = [], accentColor } = await chrome.storage.local.get(['sites', 'accentColor']);
  const idx = sites.findIndex((s) => s.id === siteId);
  if (idx === -1) return { ok: false, error: 'SITE_NOT_FOUND' };

  const targetSite = { ...sites[idx] };
  if (!targetSite.companionActive) {
    return { ok: false, error: 'COMPANION_REQUIRED' };
  }

  const securityResult = await self.OWPDSecurity.scanSite(targetSite, { forceRefresh });
  targetSite.security = securityResult;
  sites[idx] = targetSite;

  await chrome.storage.local.set({ sites });
  await updateExtensionBadge(sites, accentColor);
  return { ok: true, site: targetSite };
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

  const idx = sites.findIndex((s) => s.id === siteId);
  if (idx === -1) return null;

  const previousSite = { ...sites[idx] };
  const updatedSite = await fetchSiteStatus(previousSite);
  sites[idx] = updatedSite;

  await chrome.storage.local.set({ sites });
  await evaluateSiteNotifications(previousSite, updatedSite, { notifyOffline, notifyUpdates });
  await updateExtensionBadge(sites, accentColor);
  return updatedSite;
}

async function checkAllStoredSites() {
  if (self.OWPDLicense) {
    await self.OWPDLicense.init();
  }

  const {
    sites = [],
    accentColor,
    notifyOffline = true,
    notifyUpdates = true,
  } = await chrome.storage.local.get(['sites', 'accentColor', 'notifyOffline', 'notifyUpdates']);

  const updated = [];
  for (const site of sites) {
    const previousSite = { ...site };
    const nextSite = await fetchSiteStatus(previousSite);
    updated.push(nextSite);
    await evaluateSiteNotifications(previousSite, nextSite, { notifyOffline, notifyUpdates });
  }

  await chrome.storage.local.set({ sites: updated });
  await updateExtensionBadge(updated, accentColor);
  return updated;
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
