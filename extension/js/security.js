/**
 * OWPD WPVulnerability Security Audit Client (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.4-beta
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */

(function (global) {
  'use strict';

  const API_BASE = 'https://api.wpvulnerability.net';
  const CACHE_KEY = 'vulnCache';
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 Stunden Cache pro Slug
  const ERROR_CACHE_TTL_MS = 15 * 60 * 1000; // 15 Minuten Negativ-Cache bei API-/Netzwerkfehlern
  const REQUEST_TIMEOUT_MS = 10000;
  const MAX_CONCURRENT_REQUESTS = 5;
  const ALLOWED_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte', 'eq']);

  let cacheWriteQueue = Promise.resolve();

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
   * Serialisiert Read-Modify-Write auf vulnCache, damit parallele Site-Scans
   * ihre Cache-Einträge nicht gegenseitig überschreiben.
   */
  function persistCacheUpdates(updates) {
    const entries = Object.entries(updates || {});
    if (entries.length === 0) return Promise.resolve();

    cacheWriteQueue = cacheWriteQueue
      .then(async () => {
        const store = await storageGet([CACHE_KEY]);
        const currentCache =
          store[CACHE_KEY] && typeof store[CACHE_KEY] === 'object' ? { ...store[CACHE_KEY] } : {};

        for (const [key, val] of entries) {
          currentCache[key] = val;
        }

        const now = Date.now();
        for (const key of Object.keys(currentCache)) {
          const entry = currentCache[key];
          const ttl = entry?.isError ? ERROR_CACHE_TTL_MS : CACHE_TTL_MS * 2;
          if (now - (entry?.ts || 0) > ttl) {
            delete currentCache[key];
          }
        }

        await storageSet({ [CACHE_KEY]: currentCache });
      })
      .catch(() => {});

    return cacheWriteQueue;
  }

  /**
   * Führt Aufgaben mit begrenzter Parallelität aus.
   */
  async function mapWithConcurrency(items, limit, workerFn) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const results = new Array(items.length);
    let nextIndex = 0;

    async function worker() {
      while (true) {
        const idx = nextIndex++;
        if (idx >= items.length) break;
        results[idx] = await workerFn(items[idx], idx);
      }
    }

    const workers = [];
    const poolSize = Math.min(limit, items.length);
    for (let i = 0; i < poolSize; i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return results;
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

  function evaluateOperator(installedVersion, targetVersion, operator) {
    if (!ALLOWED_OPERATORS.has(operator)) return false;
    const cmp = compareVersions(installedVersion, targetVersion);
    if (operator === 'gt') return cmp > 0;
    if (operator === 'gte') return cmp >= 0;
    if (operator === 'lt') return cmp < 0;
    if (operator === 'lte') return cmp <= 0;
    if (operator === 'eq') return cmp === 0;
    return false;
  }

  /**
   * Prüft strikt, ob die installierte Version laut WPVulnerability Operator-Regel betroffen ist.
   */
  function isVersionAffected(installedVersion, operatorObj) {
    if (!installedVersion || !operatorObj || typeof operatorObj !== 'object') return false;

    const minVer = String(operatorObj.min_version || '').trim();
    const minOp = String(operatorObj.min_operator || '').trim().toLowerCase();
    const maxVer = String(operatorObj.max_version || '').trim();
    const maxOp = String(operatorObj.max_operator || '').trim().toLowerCase();
    const isUnfixed = operatorObj.unfixed === '1' || operatorObj.unfixed === 1 || operatorObj.unfixed === true;

    let hasValidBound = false;

    if (minVer && minOp) {
      if (!ALLOWED_OPERATORS.has(minOp)) return false;
      if (!evaluateOperator(installedVersion, minVer, minOp)) return false;
      hasValidBound = true;
    }

    if (maxVer && maxOp) {
      if (!ALLOWED_OPERATORS.has(maxOp)) return false;
      if (!evaluateOperator(installedVersion, maxVer, maxOp)) return false;
      hasValidBound = true;
    }

    if (hasValidBound) return true;

    // Nur wenn explizit unfixed ohne widersprüchliche Versionsgrenzen gesetzt ist
    return Boolean(!minVer && !maxVer && isUnfixed);
  }

  function classifySeverity(cvssScore) {
    const score = Number(cvssScore);
    if (!Number.isFinite(score) || score <= 0) return 'medium';
    if (score >= 9.0) return 'critical';
    if (score >= 7.0) return 'high';
    if (score >= 4.0) return 'medium';
    return 'low';
  }

  function sanitizeAdvisoryUrl(rawUrl, fallbackUrl) {
    const candidate = String(rawUrl || '').trim();
    if (!candidate) return fallbackUrl;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      // Fallback verwenden
    }
    return fallbackUrl;
  }

  async function fetchApiEndpoint(path, initialCacheMap, pendingCacheUpdates, forceRefresh = false) {
    const now = Date.now();
    const cached = pendingCacheUpdates[path] || initialCacheMap[path];

    if (!forceRefresh && cached) {
      const ttl = cached.isError ? ERROR_CACHE_TTL_MS : CACHE_TTL_MS;
      if (now - cached.ts < ttl) {
        return cached.data;
      }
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
        if (res.status === 404) {
          // 404 bedeutet in WPVulnerability: kein Eintrag bekannt
          pendingCacheUpdates[path] = { ts: now, data: null, isError: false };
          return null;
        }
        // Fehlerantworten negativ cachen, damit die API bei Störungen nicht geflutet wird
        pendingCacheUpdates[path] = {
          ts: now,
          data: cached && !cached.isError ? cached.data : null,
          isError: true,
        };
        return cached && !cached.isError ? cached.data : null;
      }

      const json = await res.json();
      const payload = json && json.data ? json.data : json;
      pendingCacheUpdates[path] = { ts: now, data: payload, isError: false };
      return payload;
    } catch {
      pendingCacheUpdates[path] = {
        ts: now,
        data: cached && !cached.isError ? cached.data : null,
        isError: true,
      };
      return cached && !cached.isError ? cached.data : null;
    }
  }

  function extractVulnerabilities(apiData, componentType, componentName, componentSlug, installedVersion) {
    if (!apiData || !Array.isArray(apiData.vulnerability)) {
      return [];
    }

    const fallbackAdvisoryUrl = `https://www.wpvulnerability.com/${componentType}/${encodeURIComponent(componentSlug)}/`;
    const findings = [];

    for (const vuln of apiData.vulnerability) {
      const operator = vuln.operator || {};
      if (!isVersionAffected(installedVersion, operator)) {
        continue;
      }

      let cvssScore = null;
      if (vuln.impact && vuln.impact.cvss && vuln.impact.cvss.score) {
        cvssScore = Number(vuln.impact.cvss.score);
      }

      const cves = [];
      let rawAdvisoryUrl = '';
      if (Array.isArray(vuln.source)) {
        for (const src of vuln.source) {
          if (src.id && String(src.id).toUpperCase().startsWith('CVE-')) {
            cves.push(String(src.id).toUpperCase());
          }
          if (!rawAdvisoryUrl && src.link) {
            rawAdvisoryUrl = src.link;
          }
        }
      }

      const isUnfixed = operator.unfixed === '1' || operator.unfixed === 1 || operator.unfixed === true;
      const fixedVersion =
        operator.max_operator === 'lt' && operator.max_version
          ? operator.max_version
          : isUnfixed
          ? ''
          : operator.max_version || '';

      findings.push({
        uuid: vuln.uuid || `${componentType}-${componentSlug}-${cves[0] || findings.length}`,
        type: componentType, // 'core' | 'plugin' | 'theme'
        slug: componentSlug,
        componentName: componentName || componentSlug,
        installedVersion: installedVersion,
        fixedVersion: fixedVersion,
        unfixed: Boolean(isUnfixed || !fixedVersion),
        title: vuln.name || `${componentName} Vulnerability`,
        description: String(vuln.description || '').slice(0, 400),
        cvss: Number.isFinite(cvssScore) ? cvssScore : null,
        severity: classifySeverity(cvssScore),
        cves: [...new Set(cves)],
        advisoryUrl: sanitizeAdvisoryUrl(rawAdvisoryUrl, fallbackAdvisoryUrl),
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
    const initialCacheMap =
      store[CACHE_KEY] && typeof store[CACHE_KEY] === 'object' ? store[CACHE_KEY] : {};
    const pendingCacheUpdates = {};

    const tasks = [
      {
        path: `/core/${encodeURIComponent(site.wpVersion)}/`,
        type: 'core',
        name: 'WordPress Core',
        slug: 'wordpress',
        version: site.wpVersion,
      },
    ];

    const pluginsToCheck =
      Array.isArray(site.installedPlugins) && site.installedPlugins.length > 0
        ? site.installedPlugins
        : Array.isArray(site.pluginsUpdates)
        ? site.pluginsUpdates.filter((p) => p.slug)
        : [];

    for (const plugin of pluginsToCheck) {
      if (!plugin.slug || !plugin.version) continue;
      tasks.push({
        path: `/plugin/${encodeURIComponent(plugin.slug)}/`,
        type: 'plugin',
        name: plugin.name || plugin.slug,
        slug: plugin.slug,
        version: plugin.version,
      });
    }

    const themesToCheck =
      Array.isArray(site.installedThemes) && site.installedThemes.length > 0
        ? site.installedThemes
        : Array.isArray(site.themesUpdates)
        ? site.themesUpdates.filter((t) => t.slug)
        : [];

    for (const theme of themesToCheck) {
      if (!theme.slug || !theme.version) continue;
      tasks.push({
        path: `/theme/${encodeURIComponent(theme.slug)}/`,
        type: 'theme',
        name: theme.name || theme.slug,
        slug: theme.slug,
        version: theme.version,
      });
    }

    const nestedResults = await mapWithConcurrency(tasks, MAX_CONCURRENT_REQUESTS, async (task) => {
      const apiData = await fetchApiEndpoint(
        task.path,
        initialCacheMap,
        pendingCacheUpdates,
        forceRefresh
      );
      if (!apiData) return [];
      return extractVulnerabilities(apiData, task.type, task.name, task.slug, task.version);
    });

    await persistCacheUpdates(pendingCacheUpdates);

    const allFindings = nestedResults.flat();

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
    isVersionAffected,
  };
})(typeof self !== 'undefined' ? self : window);
