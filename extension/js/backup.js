/**
 * OWPD Backup Module (Pro & Ultimate)
 * Handles 1-Click Database (.sql.gz) and Chunked Files (.zip) Backups.
 */
(function (global) {
  'use strict';

  function buildAuthHeaders(site) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    return {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    };
  }

  function triggerBrowserDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  async function downloadBackupFile(site, filename, onProgress) {
    if (typeof onProgress === 'function') {
      onProgress({ phase: 'downloading', percent: 95 });
    }

    const cleanUrl = site.url.replace(/\/$/, '');
    const dlUrl = `${cleanUrl}/wp-json/owpd/v1/backup/download?file=${encodeURIComponent(filename)}`;

    const res = await fetch(dlUrl, {
      method: 'GET',
      headers: buildAuthHeaders(site)
    });

    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status})`);
    }

    const blob = await res.blob();
    triggerBrowserDownload(blob, filename);

    if (typeof onProgress === 'function') {
      onProgress({ phase: 'done', percent: 100 });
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
        headers: buildAuthHeaders(site)
      });

      const data = await res.json();
      if (!res.ok || !data.ok || !data.file) {
        throw new Error(data.message || `DB Backup failed (HTTP ${res.status})`);
      }

      await downloadBackupFile(site, data.file, onProgress);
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
      const headers = buildAuthHeaders(site);

      if (typeof onProgress === 'function') {
        onProgress({ phase: 'scanning', percent: 5 });
      }

      // Schritt 1: Dateiliste inventarisieren
      const initRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/init`, {
        method: 'POST',
        headers
      });
      const initData = await initRes.json();
      if (!initRes.ok || !initData.ok || !initData.jobId) {
        throw new Error(initData.message || `Files init failed (HTTP ${initRes.status})`);
      }

      const jobId = initData.jobId;
      const total = Math.max(1, initData.total || 1);

      // Schritt 2: In 4-Sekunden-Häppchen zippen
      let done = false;
      let finalFile = null;
      let finalSize = 0;

      while (!done) {
        const stepRes = await fetch(`${cleanUrl}/wp-json/owpd/v1/backup/files/step`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jobId })
        });
        const stepData = await stepRes.json();
        if (!stepRes.ok || !stepData.ok) {
          throw new Error(stepData.message || `Files step failed (HTTP ${stepRes.status})`);
        }

        const processed = stepData.processed || 0;
        const pct = Math.min(90, Math.max(10, Math.round((processed / total) * 85) + 5));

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

      // Schritt 3: Herunterladen & auf Server löschen
      await downloadBackupFile(site, finalFile, onProgress);
      return { file: finalFile, size: finalSize, total };
    }
  };

  global.OWPDBackup = OWPDBackup;
})(window);
