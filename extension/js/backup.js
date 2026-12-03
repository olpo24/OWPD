/**
 * OWPD Backup Module (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.2-beta
 */
(function (global) {
  'use strict';

  const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB pro HTTP Range Request
  const MAX_CHUNK_RETRIES = 3;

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
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchRangeChunkWithRetry(dlUrl, baseHeaders, start, end) {
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
      try {
        const res = await fetch(dlUrl, {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Range: `bytes=${start}-${end}`
          },
          cache: 'no-store'
        });

        if (!res.ok && res.status !== 206) {
          let detail = '';
          try {
            const errJson = await res.json();
            if (errJson && errJson.message) detail = ` – ${errJson.message}`;
          } catch (_) {
            // ignorieren
          }
          throw new Error(`Download failed (HTTP ${res.status}${detail})`);
        }

        const buf = await res.arrayBuffer();
        return {
          buffer: buf,
          contentType: res.headers.get('Content-Type') || 'application/octet-stream'
        };
      } catch (err) {
        lastError = err;
        if (attempt < MAX_CHUNK_RETRIES) {
          await sleep(600 * attempt);
        }
      }
    }
    throw lastError || new Error('Chunk download failed');
  }

  async function cleanupRemoteBackup(site, filename) {
    try {
      const cleanUrl = site.url.replace(/\/$/, '');
      await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/cleanup`, {
        method: 'POST',
        headers: buildAuthHeaders(site, true),
        body: JSON.stringify({ file: filename })
      });
    } catch (_) {
      // Fallback: Server löscht Datei spätestens nach 30 Min. per GC
    }
  }

  async function downloadBackupFile(site, filename, expectedSize, onProgress) {
    const totalBytes = Number(expectedSize) || 0;

    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'downloading',
        percent: 90,
        loadedBytes: 0,
        totalBytes
      });
    }

    const cleanUrl = site.url.replace(/\/$/, '');
    const dlUrl = `${cleanUrl}/wp-json/owpd/v1/backup/download?file=${encodeURIComponent(filename)}`;
    const baseHeaders = buildAuthHeaders(site, false);

    // Wenn die Dateigröße bekannt ist: stabiler 4-MB-Range-Download mit Retry
    if (totalBytes > 0) {
      const parts = [];
      let offset = 0;
      let mimeType = filename.endsWith('.zip') ? 'application/zip' : 'application/gzip';

      while (offset < totalBytes) {
        const end = Math.min(offset + DOWNLOAD_CHUNK_BYTES - 1, totalBytes - 1);
        const { buffer, contentType } = await fetchRangeChunkWithRetry(dlUrl, baseHeaders, offset, end);
        parts.push(buffer);
        if (contentType) mimeType = contentType;

        offset += buffer.byteLength;

        if (typeof onProgress === 'function') {
          const dlRatio = Math.min(1, offset / totalBytes);
          const overallPct = Math.min(99, Math.round(90 + dlRatio * 9));
          onProgress({
            phase: 'downloading',
            percent: overallPct,
            loadedBytes: offset,
            totalBytes
          });
        }

        if (buffer.byteLength === 0) {
          break;
        }
      }

      const blob = new Blob(parts, { type: mimeType });
      triggerBrowserDownload(blob, filename);
      await cleanupRemoteBackup(site, filename);

      if (typeof onProgress === 'function') {
        onProgress({
          phase: 'done',
          percent: 100,
          loadedBytes: blob.size,
          totalBytes: blob.size
        });
      }
      return;
    }

    // Fallback falls totalBytes unbekannt (0)
    const res = await fetch(dlUrl, {
      method: 'GET',
      headers: baseHeaders,
      cache: 'no-store'
    });

    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status})`);
    }

    const blob = await res.blob();
    triggerBrowserDownload(blob, filename);
    await cleanupRemoteBackup(site, filename);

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

      // Schritt 3: Resumable 4-MB-Range-Download mit Retry & Cleanup auf Server
      await downloadBackupFile(site, finalFile, finalSize, onProgress);
      return { file: finalFile, size: finalSize, total };
    }
  };

  global.OWPDBackup = OWPDBackup;
})(window);
