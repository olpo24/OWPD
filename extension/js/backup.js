/**
 * OWPD Backup Module (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.2-beta
 */
(function (global) {
  'use strict';

  function buildAuthHeaders(site, isJson = true) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    const headers = {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`
    };
    if (isJson) {
      headers.Accept = 'application/json';
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  async function parseJsonResponse(res, contextLabel) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (_) {
      const snippet = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      throw new Error(`${contextLabel} (HTTP ${res.status}): Server lieferte kein JSON${snippet ? ` – ${snippet}` : ''}`);
    }
  }

  function triggerBrowserDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function downloadBackupFile(site, filename, expectedSize, onProgress) {
    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'downloading',
        percent: 90,
        loadedBytes: 0,
        totalBytes: expectedSize || 0
      });
    }

    const cleanUrl = site.url.replace(/\/$/, '');
    const dlUrl = `${cleanUrl}/wp-json/owpd/v1/backup/download?file=${encodeURIComponent(filename)}`;

    const res = await fetch(dlUrl, {
      method: 'GET',
      headers: buildAuthHeaders(site, false),
      cache: 'no-store'
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = await res.json();
        if (errJson && errJson.message) detail = ` – ${errJson.message}`;
      } catch (_) {
        // Ignorieren falls kein JSON
      }
      throw new Error(`Download failed (HTTP ${res.status}${detail})`);
    }

    const contentLengthHeader = res.headers.get('Content-Length') || res.headers.get('X-OWPD-File-Size');
    const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : (expectedSize || 0);

    let blob;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let loadedBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loadedBytes += value.byteLength;

          if (typeof onProgress === 'function') {
            const dlRatio = totalBytes > 0 ? Math.min(1, loadedBytes / totalBytes) : 0.5;
            const overallPct = Math.min(99, Math.round(90 + dlRatio * 9));
            onProgress({
              phase: 'downloading',
              percent: overallPct,
              loadedBytes,
              totalBytes
            });
          }
        }
      }

      const mimeType = res.headers.get('Content-Type') || 'application/octet-stream';
      blob = new Blob(chunks, { type: mimeType });
    } else {
      blob = await res.blob();
    }

    triggerBrowserDownload(blob, filename);

    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'done',
        percent: 100,
        loadedBytes: blob.size,
        totalBytes: blob.size
      });
    }
  }

  const OWPDBackup = {
    /**
     * Erstellt ein Database-Backup (.sql.gz) und lädt es herunter.
     */
    async runDatabaseBackup(site, onProgress) {
      if (!global.OWPDLicense || !global.OWPDLicense.hasPro()) {
        throw new Error('PRO_REQUIRED');
      }
      if (!site || !site.username || !site.appPassword) {
        throw new Error('MISSING_CREDENTIALS');
      }

      if (typeof onProgress === 'function') {
        onProgress({ phase: 'dumping', percent: 35 });
      }

      const cleanUrl = site.url.replace(/\/$/, '');
      const res = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/db`, {
        method: 'POST',
        headers: buildAuthHeaders(site, true)
      });

      const data = await parseJsonResponse(res, 'DB Backup failed');
      if (!res.ok || !data.ok || !data.file) {
        throw new Error(data.message || `DB Backup failed (HTTP ${res.status})`);
      }

      await downloadBackupFile(site, data.file, data.size || 0, onProgress);
      return data;
    },

    /**
     * Erstellt ein Chunked-Files-Backup (.zip) von wp-content + wp-config.php.
     */
    async runFilesBackup(site, onProgress) {
      if (!global.OWPDLicense || !global.OWPDLicense.hasPro()) {
        throw new Error('PRO_REQUIRED');
      }
      if (!site || !site.username || !site.appPassword) {
        throw new Error('MISSING_CREDENTIALS');
      }

      const cleanUrl = site.url.replace(/\/$/, '');
      const headers = buildAuthHeaders(site, true);

      if (typeof onProgress === 'function') {
        onProgress({ phase: 'scanning', percent: 5 });
      }

      // Schritt 1: Dateiliste inventarisieren
      const initRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/init`, {
        method: 'POST',
        headers
      });
      const initData = await parseJsonResponse(initRes, 'Files init failed');
      if (!initRes.ok || !initData.ok || !initData.jobId) {
        throw new Error(initData.message || `Files init failed (HTTP ${initRes.status})`);
      }

      const jobId = initData.jobId;
      const total = Math.max(1, initData.total || 1);

      // Schritt 2: In performanten Batches zippen
      let done = false;
      let finalFile = null;
      let finalSize = 0;

      while (!done) {
        const stepRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/step`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jobId })
        });
        const stepData = await parseJsonResponse(stepRes, 'Files step failed');
        if (!stepRes.ok || !stepData.ok) {
          throw new Error(stepData.message || `Files step failed (HTTP ${stepRes.status})`);
        }

        const processed = stepData.processed || 0;
        const pct = Math.min(89, Math.max(10, Math.round((processed / total) * 80) + 9));

        if (typeof onProgress === 'function') {
          onProgress({
            phase: 'archiving',
            percent: pct,
            processed,
            total
          });
        }

        if (stepData.done) {
          done = true;
          finalFile = stepData.file;
          finalSize = stepData.size || 0;
        }
      }

      // Schritt 3: Stream-Download mit Fortschritt & Cleanup auf Server
      await downloadBackupFile(site, finalFile, finalSize, onProgress);
      return { file: finalFile, size: finalSize, total };
    }
  };

  global.OWPDBackup = OWPDBackup;
})(window);
