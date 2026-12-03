/**
 * OWPD File Manager & Code Editor Controller (Pro / Ultimate)
 *
 * Project: Olpo's WordPressDock (OWPD)
 * Author:  Ole Poetter
 * Version: 0.6.4-beta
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

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }

  function buildAuthHeaders(site, extra = {}) {
    const token = btoa(`${site.username}:${site.appPassword}`);
    return {
      Authorization: `Basic ${token}`,
      'X-OWPD-Authorization': `Basic ${token}`,
      ...extra,
    };
  }

  async function apiRequest(site, endpoint, options = {}) {
    const baseUrl = site.url.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/wp-json/owpd/v1/${endpoint}`, {
      ...options,
      headers: buildAuthHeaders(site, options.headers || {}),
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || (data && data.ok === false)) {
      const err = new Error(data?.message || `HTTP ${res.status}`);
      err.code = data?.code || `http_${res.status}`;
      err.status = res.status;
      throw err;
    }

    return data || { ok: true };
  }

  function renderSection(site, helpers = {}) {
    const { isPro = false, accentColor = '#e8501f', promptUpgrade, showToast } = helpers;

    const backupEl = document.getElementById('modal-backup-section');
    const secEl = document.getElementById('modal-security-section');
    const detailsEl = document.getElementById('modal-live-details');
    const siteForm = document.getElementById('site-form');
    const anchorEl = backupEl || secEl || detailsEl || siteForm;
    if (!anchorEl) return;

    let wrapper = document.getElementById('modal-filemanager-section');
    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.id = 'modal-filemanager-section';
      if (backupEl) {
        backupEl.insertAdjacentElement('afterend', wrapper);
      } else if (secEl) {
        secEl.insertAdjacentElement('afterend', wrapper);
      } else if (detailsEl) {
        detailsEl.insertAdjacentElement('afterend', wrapper);
      } else {
        siteForm.insertAdjacentElement('beforebegin', wrapper);
      }
    }

    if (!site || !site.id) {
      wrapper.innerHTML = '';
      wrapper.hidden = true;
      return;
    }

    wrapper.hidden = false;
    const hasAuth = Boolean(site.username && site.appPassword);

    if (!isPro) {
      wrapper.innerHTML = `
        <div style="margin-bottom: 1.8rem; padding: 1.2rem; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface-alt);">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.7rem; gap: 0.8rem;">
            <strong style="font-size: 1.35rem;">${escapeHtml(t('fmTitle', 'File Manager & Code Editor'))}</strong>
            <span class="owpd-badge" style="background: color-mix(in srgb, var(--accent, ${accentColor}) 16%, transparent); color: var(--accent, ${accentColor}); border: 1px solid color-mix(in srgb, var(--accent, ${accentColor}) 45%, transparent); font-weight: 600;">Pro Feature</span>
          </div>
          <p style="margin: 0 0 1rem; font-size: 1.25rem; color: var(--text-muted);">
            ${escapeHtml(t('fmProTeaserDesc', 'Browse WordPress files and edit PHP, JS, CSS, or JSON directly with automatic PHP syntax checks and auto-rollback protection.'))}
          </p>
          <button type="button" id="modal-btn-unlock-fm" class="owpd-btn owpd-btn--sm owpd-btn--primary">
            ${escapeHtml(t('fmUnlockBtn', 'Unlock File Manager'))}
          </button>
        </div>
      `;

      document.getElementById('modal-btn-unlock-fm')?.addEventListener('click', () => {
        if (typeof promptUpgrade === 'function') {
          promptUpgrade(t('fmTitle', 'File Manager & Code Editor'), 'Pro');
        }
      });
      return;
    }

    const fmState = {
      currentPath: 'wp-content',
      items: [],
      openFile: null,
      confirmedCriticalPaths: new Set(),
      isExpanded: false,
    };

    wrapper.innerHTML = `
      <div style="margin-bottom: 1.8rem; padding: 1.2rem; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-surface-alt);">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.8rem;">
          <div style="display: flex; align-items: center; gap: 0.8rem;">
            <strong style="font-size: 1.35rem;">${escapeHtml(t('fmTitle', 'File Manager & Code Editor'))}</strong>
            <span class="owpd-badge owpd-badge--neutral">Auto-Rollback</span>
          </div>
          <button
            type="button"
            id="fm-toggle-btn"
            class="owpd-btn owpd-btn--sm"
            ${!hasAuth ? 'disabled' : ''}
          >
            ${escapeHtml(t('fmOpenBtn', 'Open File Manager'))}
          </button>
        </div>

        ${
          !hasAuth
            ? `<div style="margin-top: 0.7rem; font-size: 1.2rem; color: var(--text-muted);">
                 ${escapeHtml(t('fmAuthHint', 'Enter WP Username & Application Password to browse and edit files.'))}
               </div>`
            : ''
        }

        <div id="fm-workspace" hidden style="margin-top: 1.2rem; border-top: 1px solid var(--border-color); padding-top: 1.2rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.8rem; margin-bottom: 1rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
              <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="">/</button>
              <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content">wp-content</button>
              <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content/themes">themes</button>
              <button type="button" class="owpd-btn owpd-btn--sm" data-fm-root="wp-content/plugins">plugins</button>
              <span id="fm-breadcrumb" style="font-family: var(--font-mono); font-size: 1.2rem; color: var(--text-muted); margin-left: 0.4rem;">/wp-content</span>
            </div>
            <button type="button" id="fm-refresh-dir" class="owpd-btn owpd-btn--sm">↻</button>
          </div>

          <div class="owpd-fm-split">
            <div class="owpd-fm-tree" id="fm-tree-list"></div>

            <div class="owpd-fm-editor-pane">
              <div class="owpd-fm-editor-bar">
                <div style="display: flex; align-items: center; gap: 0.6rem; min-width: 0;">
                  <span id="fm-active-file" style="font-family: var(--font-mono); font-size: 1.2rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    ${escapeHtml(t('fmNoFileSelected', 'Select a file from the left tree…'))}
                  </span>
                  <span id="fm-critical-badge" class="owpd-badge owpd-badge--danger" style="display: none;">
                    ${escapeHtml(t('fmCriticalBadge', 'Critical File'))}
                  </span>
                  <span id="fm-dirty-dot" style="display: none; color: var(--accent, ${accentColor}); font-weight: 700;">●</span>
                </div>

                <div style="display: flex; align-items: center; gap: 0.6rem;">
                  <button type="button" id="fm-rollback-btn" class="owpd-btn owpd-btn--sm" style="display: none;">
                    ↺ ${escapeHtml(t('fmRollbackBtn', 'Rollback'))}
                  </button>
                  <button type="button" id="fm-save-btn" class="owpd-btn owpd-btn--sm owpd-btn--primary" disabled>
                    ${escapeHtml(t('fmSaveBtn', 'Save File'))}
                  </button>
                </div>
              </div>

              <div class="owpd-fm-code-wrap">
                <pre id="fm-gutter" class="owpd-fm-gutter" aria-hidden="true">1</pre>
                <textarea
                  id="fm-textarea"
                  class="owpd-fm-textarea"
                  spellcheck="false"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  disabled
                  placeholder="${escapeHtml(t('fmEditorPlaceholder', 'Select an editable file (.php, .js, .css, .json, .html, .log, .htaccess) to view or edit…'))}"
                ></textarea>
              </div>

              <div id="fm-status-bar" style="padding: 0.6rem 1rem; border-top: 1px solid var(--border-color); font-size: 1.15rem; font-family: var(--font-mono); color: var(--text-muted); display: flex; justify-content: space-between; gap: 0.8rem;">
                <span id="fm-status-msg">${escapeHtml(t('fmReadyStatus', 'PHP syntax check & auto-rollback active.'))}</span>
                <span id="fm-file-meta">–</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const toggleBtn = document.getElementById('fm-toggle-btn');
    const workspace = document.getElementById('fm-workspace');
    const treeList = document.getElementById('fm-tree-list');
    const breadcrumb = document.getElementById('fm-breadcrumb');
    const refreshDirBtn = document.getElementById('fm-refresh-dir');
    const activeFileEl = document.getElementById('fm-active-file');
    const criticalBadge = document.getElementById('fm-critical-badge');
    const dirtyDot = document.getElementById('fm-dirty-dot');
    const rollbackBtn = document.getElementById('fm-rollback-btn');
    const saveBtn = document.getElementById('fm-save-btn');
    const textarea = document.getElementById('fm-textarea');
    const gutter = document.getElementById('fm-gutter');
    const statusMsg = document.getElementById('fm-status-msg');
    const fileMeta = document.getElementById('fm-file-meta');

    function updateGutter() {
      const lineCount = Math.max(1, (textarea.value.match(/\n/g) || []).length + 1);
      const lines = [];
      for (let i = 1; i <= lineCount; i++) {
        lines.push(i);
      }
      gutter.textContent = lines.join('\n');
    }

    function updateDirtyState() {
      if (!fmState.openFile) {
        dirtyDot.style.display = 'none';
        saveBtn.disabled = true;
        return;
      }
      const isDirty = textarea.value !== fmState.openFile.originalContent;
      dirtyDot.style.display = isDirty ? 'inline' : 'none';
      saveBtn.disabled = !isDirty || !fmState.openFile.writable;
    }

    function setStatus(text, tone = 'muted') {
      statusMsg.textContent = text;
      statusMsg.style.color =
        tone === 'error'
          ? 'var(--danger)'
          : tone === 'success'
          ? 'var(--success)'
          : 'var(--text-muted)';
    }

    function confirmDiscardChanges() {
      if (!fmState.openFile) return true;
      if (textarea.value === fmState.openFile.originalContent) return true;
      return confirm(
        t('fmDiscardChangesConfirm', 'You have unsaved changes. Discard changes and switch file?')
      );
    }

    async function loadDirectory(dirPath) {
      fmState.currentPath = dirPath;
      breadcrumb.textContent = `/${dirPath}`;
      treeList.innerHTML = `<div style="padding: 1rem; font-size: 1.2rem; color: var(--text-muted);">${escapeHtml(t('fmLoadingDir', 'Loading directory…'))}</div>`;

      try {
        const res = await apiRequest(site, `files/list?path=${encodeURIComponent(dirPath)}`);
        fmState.items = Array.isArray(res.items) ? res.items : [];
        fmState.currentPath = res.path ?? dirPath;
        breadcrumb.textContent = `/${fmState.currentPath}`;
        renderTree();
      } catch (err) {
        treeList.innerHTML = `<div style="padding: 1rem; font-size: 1.2rem; color: var(--danger);">${escapeHtml(err.message)}</div>`;
      }
    }

    function renderTree() {
      const parts = fmState.currentPath ? fmState.currentPath.split('/') : [];
      const upHtml =
        parts.length > 0
          ? `<button type="button" class="owpd-fm-item owpd-fm-item--dir" data-fm-up="1">
               <span>↰ ..</span>
               <span class="owpd-fm-item__meta">UP</span>
             </button>`
          : '';

      if (fmState.items.length === 0) {
        treeList.innerHTML = `${upHtml}<div style="padding: 1rem; font-size: 1.2rem; color: var(--text-muted);">${escapeHtml(t('fmEmptyDir', 'Directory is empty.'))}</div>`;
        return;
      }

      const rows = fmState.items
        .map((item) => {
          const isSelected = fmState.openFile && fmState.openFile.path === item.path;
          if (item.type === 'dir') {
            return `
              <button type="button" class="owpd-fm-item owpd-fm-item--dir" data-fm-dir="${escapeHtml(item.path)}">
                <span>▸ ${escapeHtml(item.name)}</span>
                <span class="owpd-fm-item__meta">DIR</span>
              </button>
            `;
          }

          const warnIcon = item.critical ? '⚠ ' : '';
          const disabledAttr = item.editable ? '' : 'disabled';
          return `
            <button
              type="button"
              class="owpd-fm-item ${isSelected ? 'is-active' : ''}"
              data-fm-file="${escapeHtml(item.path)}"
              ${disabledAttr}
              title="${escapeHtml(item.path)}"
            >
              <span>${warnIcon}${escapeHtml(item.name)}</span>
              <span class="owpd-fm-item__meta">${escapeHtml(formatBytes(item.size))}</span>
            </button>
          `;
        })
        .join('');

      treeList.innerHTML = upHtml + rows;
    }

    async function openFile(filePath) {
      if (!confirmDiscardChanges()) return;

      setStatus(t('fmLoadingFile', 'Loading file…'));
      try {
        const res = await apiRequest(site, `files/read?path=${encodeURIComponent(filePath)}`);
        const isCritical = Boolean(res.critical);

        fmState.openFile = {
          path: res.path,
          name: res.name,
          content: res.content,
          originalContent: res.content,
          critical: isCritical,
          writable: Boolean(res.writable),
          hasBackup: false,
        };

        activeFileEl.textContent = res.path;
        criticalBadge.style.display = isCritical ? 'inline-flex' : 'none';
        rollbackBtn.style.display = 'none';
        textarea.disabled = !res.writable;
        textarea.value = res.content;
        updateGutter();
        updateDirtyState();
        renderTree();

        fileMeta.textContent = `${formatBytes(res.size)}${res.writable ? '' : ' · Read-only'}`;
        setStatus(
          isCritical
            ? t('fmCriticalLoadedHint', 'Critical file: confirmation required before saving.')
            : t('fmReadyStatus', 'PHP syntax check & auto-rollback active.')
        );
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      }
    }

    async function verifySiteHealthAfterPhpSave(filePath) {
      try {
        // Prüft über den leichtgewichtigen Health-Endpunkt, ob PHP noch fehlerfrei lädt
        await apiRequest(site, 'files/health');
        return true;
      } catch {
        setStatus(
          t('fmFatalDetectedRollback', 'PHP error detected! Triggering automatic rollback…'),
          'error'
        );
        try {
          const rb = await apiRequest(site, 'files/rollback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: filePath }),
          });
          if (fmState.openFile && fmState.openFile.path === filePath) {
            fmState.openFile.originalContent = rb.content;
            textarea.value = rb.content;
            updateGutter();
            updateDirtyState();
          }
          setStatus(
            t('fmAutoRollbackDone', 'Auto-rollback restored previous working version.'),
            'error'
          );
          if (typeof showToast === 'function') {
            showToast(
              t('fmAutoRollbackDone', 'Auto-rollback restored previous working version.'),
              'error'
            );
          }
        } catch {
          setStatus(
            t('fmAutoRollbackServerHandled', 'Server shutdown handler triggered rollback.'),
            'error'
          );
        }
        return false;
      }
    }

    async function saveCurrentFile() {
      if (!fmState.openFile || saveBtn.disabled) return;

      const targetPath = fmState.openFile.path;
      const isCritical = fmState.openFile.critical;

      if (isCritical && !fmState.confirmedCriticalPaths.has(targetPath)) {
        const warningText = t(
          'fmCriticalConfirmDialog',
          'SECURITY WARNING: "$1" is a critical WordPress system file. Incorrect changes can break your entire site. Do you really want to unlock and save changes to this file?',
          [targetPath]
        );
        if (!confirm(warningText)) {
          return;
        }
        fmState.confirmedCriticalPaths.add(targetPath);
      }

      saveBtn.disabled = true;
      const origLabel = saveBtn.textContent;
      saveBtn.textContent = t('fmSavingBtn', 'Saving…');
      setStatus(t('fmSavingStatus', 'Checking syntax & saving file…'));

      try {
        const res = await apiRequest(site, 'files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: targetPath,
            content: textarea.value,
            confirmCritical: true,
          }),
        });

        fmState.openFile.originalContent = textarea.value;
        fmState.openFile.hasBackup = Boolean(res.hasBackup);
        rollbackBtn.style.display = res.hasBackup ? 'inline-flex' : 'none';
        fileMeta.textContent = formatBytes(res.size);
        updateDirtyState();

        if (targetPath.toLowerCase().endsWith('.php')) {
          setStatus(t('fmVerifyingPhpStatus', 'Verifying WordPress health after PHP save…'));
          const healthy = await verifySiteHealthAfterPhpSave(targetPath);
          if (!healthy) {
            return;
          }
        }

        const savedMsg = res.lintChecked
          ? t('fmSavedWithLint', '✓ Saved (PHP syntax verified & backup created).')
          : t('fmSavedSuccess', '✓ File saved & safety backup created.');
        setStatus(savedMsg, 'success');
        if (typeof showToast === 'function') {
          showToast(savedMsg, 'success');
        }
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      } finally {
        saveBtn.textContent = origLabel;
        updateDirtyState();
      }
    }

    async function rollbackCurrentFile() {
      if (!fmState.openFile) return;
      if (!confirm(t('fmRollbackConfirm', 'Restore previous version of this file?'))) {
        return;
      }

      rollbackBtn.disabled = true;
      try {
        const res = await apiRequest(site, 'files/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: fmState.openFile.path }),
        });

        fmState.openFile.originalContent = res.content;
        fmState.openFile.hasBackup = false;
        textarea.value = res.content;
        rollbackBtn.style.display = 'none';
        updateGutter();
        updateDirtyState();

        const msg = t('fmRollbackSuccess', '✓ Previous version restored.');
        setStatus(msg, 'success');
        if (typeof showToast === 'function') {
          showToast(msg, 'success');
        }
      } catch (err) {
        setStatus(err.message, 'error');
        if (typeof showToast === 'function') {
          showToast(err.message, 'error');
        }
      } finally {
        rollbackBtn.disabled = false;
      }
    }

    toggleBtn?.addEventListener('click', () => {
      fmState.isExpanded = !fmState.isExpanded;
      workspace.hidden = !fmState.isExpanded;
      toggleBtn.textContent = fmState.isExpanded
        ? t('fmCloseBtn', 'Close File Manager')
        : t('fmOpenBtn', 'Open File Manager');

      if (fmState.isExpanded && fmState.items.length === 0) {
        loadDirectory(fmState.currentPath);
      }
    });

    wrapper.querySelectorAll('[data-fm-root]').forEach((btn) => {
      btn.addEventListener('click', () => {
        loadDirectory(btn.dataset.fmRoot || '');
      });
    });

    refreshDirBtn?.addEventListener('click', () => {
      loadDirectory(fmState.currentPath);
    });

    treeList?.addEventListener('click', (e) => {
      const upBtn = e.target.closest('[data-fm-up]');
      if (upBtn) {
        const parts = fmState.currentPath.split('/');
        parts.pop();
        loadDirectory(parts.join('/'));
        return;
      }

      const dirBtn = e.target.closest('[data-fm-dir]');
      if (dirBtn) {
        loadDirectory(dirBtn.dataset.fmDir);
        return;
      }

      const fileBtn = e.target.closest('[data-fm-file]');
      if (fileBtn && !fileBtn.disabled) {
        openFile(fileBtn.dataset.fmFile);
      }
    });

    textarea?.addEventListener('input', () => {
      updateGutter();
      updateDirtyState();
    });

    textarea?.addEventListener('scroll', () => {
      gutter.scrollTop = textarea.scrollTop;
    });

    textarea?.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.value = `${textarea.value.substring(0, start)}  ${textarea.value.substring(end)}`;
        textarea.selectionStart = textarea.selectionEnd = start + 2;
        updateGutter();
        updateDirtyState();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveCurrentFile();
      }
    });

    saveBtn?.addEventListener('click', saveCurrentFile);
    rollbackBtn?.addEventListener('click', rollbackCurrentFile);
  }

  window.OWPDFileManager = {
    renderSection,
  };
})();
