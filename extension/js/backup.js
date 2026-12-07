/**
 * OWPD Backup Module (Pro & Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.4-beta
 * Copyright (c) 2026 Ole Poetter (https://olpo.de)
 * License: MIT (see LICENSE file)
 */
(function (global) {
  'use strict';

  const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB pro HTTP Range Request
  const MAX_CHUNK_RETRIES = 3;

  const activeJobs = new Map();
  const listeners = new Set();
  let unloadGuardAttached = false;

  function handleBeforeUnload(e) {
    if (OWPDBackup.hasActiveJobs()) {
      e.preventDefault();
      e.returnValue = '';
      return '';
    }
  }

  function syncUnloadGuard() {
    const running = OWPDBackup.hasActiveJobs();
    if (running && !unloadGuardAttached) {
      window.addEventListener('beforeunload', handleBeforeUnload);
      unloadGuardAttached = true;
    } else if (!running && unloadGuardAttached) {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unloadGuardAttached = false;
    }
  }

  function notifyListeners(job) {
    syncUnloadGuard();
    const snapshot = OWPDBackup.getActiveJobs();
    listeners.forEach((fn) => {
      try {
        fn(job ? { ...job } : null, snapshot);
      } catch (err) {
        console.error('[OWPDBackup] Listener error:', err);
      }
    });
  }

  function upsertJob(site, type, patch) {
    const existing = activeJobs.get(site.id) || {
      siteId: site.id,
      siteName: site.name || site.url || site.id,
      type,
      status: 'running', // 'running' | 'done' | 'error'
      phase: 'starting',
      percent: 0,
      processed: 0,
      total: 0,
      loadedBytes: 0,
      totalBytes: 0,
      file: '',
      error: '',
      updatedAt: Date.now()
    };

    const updated = {
      ...existing,
      ...patch,
      siteId: site.id,
      siteName: site.name || existing.siteName,
      type: type || existing.type,
      updatedAt: Date.now()
    };

    activeJobs.set(site.id, updated);
    notifyListeners(updated);
    return updated;
  }

  function scheduleJobRemoval(siteId, delayMs = 6000) {
    setTimeout(() => {
      const current = activeJobs.get(siteId);
      if (current && current.status !== 'running') {
        activeJobs.delete(siteId);
        notifyListeners(null);
      }
    }, delayMs);
  }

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

  async function downloadBackupFile(site, type, filename, expectedSize, onProgress) {
    const totalBytes = Number(expectedSize) || 0;

    const emitProgress = (payload) => {
      upsertJob(site, type, { status: 'running', ...payload });
      if (typeof onProgress === 'function') {
        onProgress(payload);
      }
    };

    emitProgress({
      phase: 'downloading',
      percent: 90,
      loadedBytes: 0,
      totalBytes,
      file: filename
    });

    const cleanUrl = site.url.replace(/\/$/, '');
    const dlUrl = `${cleanUrl}/wp-json/owpd/v1/backup/download?file=${encodeURIComponent(filename)}`;
    const baseHeaders = buildAuthHeaders(site, false);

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

        const dlRatio = Math.min(1, offset / totalBytes);
        const overallPct = Math.min(99, Math.round(90 + dlRatio * 9));
        emitProgress({
          phase: 'downloading',
          percent: overallPct,
          loadedBytes: offset,
          totalBytes,
          file: filename
        });

        if (buffer.byteLength === 0) {
          break;
        }
      }

      const blob = new Blob(parts, { type: mimeType });
      triggerBrowserDownload(blob, filename);
      await cleanupRemoteBackup(site, filename);

      const donePayload = {
        phase: 'done',
        percent: 100,
        loadedBytes: blob.size,
        totalBytes: blob.size,
        file: filename
      };
      upsertJob(site, type, { status: 'done', ...donePayload });
      if (typeof onProgress === 'function') {
        onProgress(donePayload);
      }
      scheduleJobRemoval(site.id, 6000);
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

    const donePayload = {
      phase: 'done',
      percent: 100,
      loadedBytes: blob.size,
      totalBytes: blob.size,
      file: filename
    };
    upsertJob(site, type, { status: 'done', ...donePayload });
    if (typeof onProgress === 'function') {
      onProgress(donePayload);
    }
    scheduleJobRemoval(site.id, 6000);
  }

  const OWPDBackup = {
    activeJobs,

    getJob(siteId) {
      if (!siteId) return null;
      const job = activeJobs.get(siteId);
      return job ? { ...job } : null;
    },

    getActiveJobs() {
      return Array.from(activeJobs.values()).map((j) => ({ ...j }));
    },

    hasActiveJobs() {
      for (const job of activeJobs.values()) {
        if (job.status === 'running') return true;
      }
      return false;
    },

    isSiteRunning(siteId) {
      const job = activeJobs.get(siteId);
      return Boolean(job && job.status === 'running');
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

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
      if (this.isSiteRunning(site.id)) {
        throw new Error('BACKUP_ALREADY_RUNNING');
      }

      const emit = (payload) => {
        upsertJob(site, 'db', { status: 'running', ...payload });
        if (typeof onProgress === 'function') onProgress(payload);
      };

      try {
        emit({ phase: 'dumping', percent: 35, error: '' });

        const cleanUrl = site.url.replace(/\/$/, '');
        const res = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/db`, {
          method: 'POST',
          headers: buildAuthHeaders(site, true)
        });

        const data = await parseJsonResponse(res, 'DB Backup failed');
        if (!res.ok || !data.ok || !data.file) {
          throw new Error(data.message || `DB Backup failed (HTTP ${res.status})`);
        }

        await downloadBackupFile(site, 'db', data.file, data.size || 0, onProgress);
        return data;
      } catch (err) {
        upsertJob(site, 'db', {
          status: 'error',
          phase: 'error',
          error: err.message || 'Unknown error'
        });
        scheduleJobRemoval(site.id, 8000);
        throw err;
      }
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
      if (this.isSiteRunning(site.id)) {
        throw new Error('BACKUP_ALREADY_RUNNING');
      }

      const emit = (payload) => {
        upsertJob(site, 'files', { status: 'running', ...payload });
        if (typeof onProgress === 'function') onProgress(payload);
      };

      try {
        const cleanUrl = site.url.replace(/\/$/, '');
        const headers = buildAuthHeaders(site, true);

        emit({ phase: 'scanning', percent: 5, error: '' });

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

        emit({ phase: 'archiving', percent: 10, processed: 0, total });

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

          emit({
            phase: 'archiving',
            percent: pct,
            processed,
            total
          });

          if (stepData.done) {
            done = true;
            finalFile = stepData.file;
            finalSize = stepData.size || 0;
          }
        }

        // Schritt 3: Resumable 4-MB-Range-Download mit Retry & Cleanup auf Server
        await downloadBackupFile(site, 'files', finalFile, finalSize, onProgress);
        return { file: finalFile, size: finalSize, total };
      } catch (err) {
        upsertJob(site, 'files', {
          status: 'error',
          phase: 'error',
          error: err.message || 'Unknown error'
        });
        scheduleJobRemoval(site.id, 8000);
        throw err;
      }
    }
  };

  global.OWPDBackup = OWPDBackup;
})(window);
