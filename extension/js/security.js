/**
 * OWPD WPVulnerability Security Audit Client (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.2-beta
 */

(function (global) {
  'use strict';

  const API_BASE = 'https://api.wpvulnerability.net';
  const CACHE_KEY = 'vulnCache';
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 Stunden Cache pro Slug
  const REQUEST_TIMEOUT_MS = 10000;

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

  /**
   * Vergleicht zwei SemVer-ähnliche Versionsstrings (-1: a < b, 0: a == b, 1: a > b).
   */
  function compareVersions(a, b) {
    const cleanA = String(a || '').trim().replace(/^v/i, '');
    const cleanB = String(b || '').trim().replace(/^v/i, '');
    if (!cleanA || !cleanB) return 0;

    const partsA = cleanA.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
    const partsB = cleanB.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
    const maxLen = Math.max(partsA.length, partsB.length);

    for (let i = 0; i < maxLen; i++) {
      const numA = partsA[i] || 0;
      const numB = partsB[i] || 0;
      if (numA < numB) return -1;
      if (numA > numB) return 1;
    }
    return 0;
  }

  /**
   * Prüft, ob die installierte Version laut WPVulnerability Operator-Regel betroffen ist.
   */
  function isVersionAffected(installedVersion, operatorObj) {
    if (!installedVersion || !operatorObj) return false;

    const minVer = operatorObj.min_version || '';
    const minOp = operatorObj.min_operator || '';
    const maxVer = operatorObj.max_version || '';
    const maxOp = operatorObj.max_operator || '';

    if (minVer && minOp) {
      const cmpMin = compareVersions(installedVersion, minVer);
      if (minOp === 'gt' && !(cmpMin > 0)) return false;
      if (minOp === 'gte' && !(cmpMin >= 0)) return false;
      if (minOp === 'eq' && cmpMin !== 0) return false;
    }

    if (maxVer && maxOp) {
      const cmpMax = compareVersions(installedVersion, maxVer);
      if (maxOp === 'lt' && !(cmpMax < 0)) return false;
      if (maxOp === 'lte' && !(cmpMax <= 0)) return false;
      if (maxOp === 'eq' && cmpMax !== 0) return false;
    }

    // Falls weder min noch max definiert ist, gilt die Lücke als ungepatcht
    return Boolean((minVer && minOp) || (maxVer && maxOp) || operatorObj.unfixed === '1' || operatorObj.unfixed === 1);
  }

  function classifySeverity(cvssScore) {
    const score = Number(cvssScore);
    if (!Number.isFinite(score) || score <= 0) return 'medium';
    if (score >= 9.0) return 'critical';
    if (score >= 7.0) return 'high';
    if (score >= 4.0) return 'medium';
    return 'low';
  }

  async function fetchApiEndpoint(path, cacheMap, forceRefresh = false) {
    const now = Date.now();
    const cached = cacheMap[path];
    if (!forceRefresh && cached && now - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      const res = await fetch(`${API_BASE}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        // 404 bedeutet in WPVulnerability oft: kein Eintrag bekannt -> leeres Ergebnis cachen
        if (res.status === 404) {
          cacheMap[path] = { ts: now, data: null };
        }
        return null;
      }

      const json = await res.json();
      const payload = json && json.data ? json.data : json;
      cacheMap[path] = { ts: now, data: payload };
      return payload;
    } catch (_) {
      return cached ? cached.data : null;
    }
  }

  function extractVulnerabilities(apiData, componentType, componentName, componentSlug, installedVersion) {
    if (!apiData || !Array.isArray(apiData.vulnerability)) {
      return [];
    }

    const findings = [];
    for (const vuln of apiData.vulnerability) {
      const operator = vuln.operator || {};
      if (!isVersionAffected(installedVersion, operator)) {
        continue;
      }

      // CVSS extrahieren
      let cvssScore = null;
      if (vuln.impact && vuln.impact.cvss && vuln.impact.cvss.score) {
        cvssScore = Number(vuln.impact.cvss.score);
      }

      // CVE IDs & Advisory URL extrahieren
      const cves = [];
      let advisoryUrl = '';
      if (Array.isArray(vuln.source)) {
        for (const src of vuln.source) {
          if (src.id && String(src.id).toUpperCase().startsWith('CVE-')) {
            cves.push(String(src.id).toUpperCase());
          }
          if (!advisoryUrl && src.link) {
            advisoryUrl = src.link;
          }
        }
      }

      const fixedVersion =
        operator.max_operator === 'lt' && operator.max_version
          ? operator.max_version
          : operator.unfixed === '1' || operator.unfixed === 1
          ? ''
          : operator.max_version || '';

      findings.push({
        uuid: vuln.uuid || `${componentType}-${componentSlug}-${cves[0] || findings.length}`,
        type: componentType, // 'core' | 'plugin' | 'theme'
        slug: componentSlug,
        componentName: componentName || componentSlug,
        installedVersion: installedVersion,
        fixedVersion: fixedVersion,
        unfixed: Boolean(operator.unfixed === '1' || operator.unfixed === 1 || !fixedVersion),
        title: vuln.name || `${componentName} Vulnerability`,
        description: vuln.description || '',
        cvss: Number.isFinite(cvssScore) ? cvssScore : null,
        severity: classifySeverity(cvssScore),
        cves: [...new Set(cves)],
        advisoryUrl: advisoryUrl || `https://www.wpvulnerability.com/${componentType}/${encodeURIComponent(componentSlug)}/`,
      });
    }

    return findings;
  }

  /**
   * Führt den kompletten Security-Scan für eine WordPress-Instanz aus.
   */
  async function scanSite(site, options = {}) {
    const { forceRefresh = false } = options;

    if (!site || !site.companionActive || !site.wpVersion) {
      return null;
    }

    const store = await storageGet([CACHE_KEY]);
    const cacheMap = store[CACHE_KEY] && typeof store[CACHE_KEY] === 'object' ? { ...store[CACHE_KEY] } : {};

    const allFindings = [];

    // 1. WordPress Core prüfen
    const coreData = await fetchApiEndpoint(`/core/${encodeURIComponent(site.wpVersion)}/`, cacheMap, forceRefresh);
    if (coreData) {
      allFindings.push(
        ...extractVulnerabilities(coreData, 'core', 'WordPress Core', 'wordpress', site.wpVersion)
      );
    }

    // 2. Plugins prüfen (Fallback auf pluginsUpdates, falls Companion noch < 0.6.2-beta)
    const pluginsToCheck =
      Array.isArray(site.installedPlugins) && site.installedPlugins.length > 0
        ? site.installedPlugins
        : Array.isArray(site.pluginsUpdates)
        ? site.pluginsUpdates.filter((p) => p.slug)
        : [];

    const pluginPromises = pluginsToCheck
      .filter((p) => p.slug && p.version)
      .map(async (plugin) => {
        const pData = await fetchApiEndpoint(`/plugin/${encodeURIComponent(plugin.slug)}/`, cacheMap, forceRefresh);
        if (!pData) return [];
        return extractVulnerabilities(pData, 'plugin', plugin.name || plugin.slug, plugin.slug, plugin.version);
      });

    // 3. Themes prüfen
    const themesToCheck =
      Array.isArray(site.installedThemes) && site.installedThemes.length > 0
        ? site.installedThemes
        : Array.isArray(site.themesUpdates)
        ? site.themesUpdates.filter((t) => t.slug)
        : [];

    const themePromises = themesToCheck
      .filter((th) => th.slug && th.version)
      .map(async (theme) => {
        const tData = await fetchApiEndpoint(`/theme/${encodeURIComponent(theme.slug)}/`, cacheMap, forceRefresh);
        if (!tData) return [];
        return extractVulnerabilities(tData, 'theme', theme.name || theme.slug, theme.slug, theme.version);
      });

    const nestedResults = await Promise.all([...pluginPromises, ...themePromises]);
    for (const list of nestedResults) {
      allFindings.push(...list);
    }

    // Abgelaufene Cache-Einträge bereinigen & speichern
    const now = Date.now();
    for (const key of Object.keys(cacheMap)) {
      if (now - (cacheMap[key]?.ts || 0) > CACHE_TTL_MS * 2) {
        delete cacheMap[key];
      }
    }
    await storageSet({ [CACHE_KEY]: cacheMap });

    // Nach Schweregrad & CVSS sortieren
    const severityOrder = { critical: 4, high: 3, medium: 2, low: 1 };
    allFindings.sort((a, b) => {
      const diff = (severityOrder[b.severity] || 0) - (severityOrder[a.severity] || 0);
      if (diff !== 0) return diff;
      return (b.cvss || 0) - (a.cvss || 0);
    });

    const counts = {
      total: allFindings.length,
      critical: allFindings.filter((f) => f.severity === 'critical').length,
      high: allFindings.filter((f) => f.severity === 'high').length,
      medium: allFindings.filter((f) => f.severity === 'medium').length,
      low: allFindings.filter((f) => f.severity === 'low').length,
      core: allFindings.filter((f) => f.type === 'core').length,
      plugins: allFindings.filter((f) => f.type === 'plugin').length,
      themes: allFindings.filter((f) => f.type === 'theme').length,
    };

    const maxCvss = allFindings.reduce((max, f) => (f.cvss && f.cvss > max ? f.cvss : max), 0);

    return {
      scannedAt: Date.now(),
      pluginsScanned: pluginsToCheck.length,
      themesScanned: themesToCheck.length,
      counts,
      maxCvss: maxCvss > 0 ? maxCvss : null,
      items: allFindings,
    };
  }

  global.OWPDSecurity = {
    scanSite,
    compareVersions,
  };
})(typeof self !== 'undefined' ? self : window);
