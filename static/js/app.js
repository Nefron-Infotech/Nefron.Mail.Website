// Nef-mail Main Application Controller
import { AdminConsole } from './admin.js?v=2';
import { api, getToken, setToken } from './api.js?v=2';
import { icons } from './icons.js?v=2';
import {
  colorForEmail,
  copyText,
  escapeHtml,
  formatBytes,
  formatTimeFull,
  formatTimeShort,
  initials,
  logoHtml,
  markHtml,
  openModal,
  sanitizeEmailHtml,
  toast,
} from './ui.js?v=2';

const FOLDERS = [
  { id: 'inbox', label: 'Inbox', icon: 'inbox', countKey: 'inbox' },
  { id: 'starred', label: 'Starred', icon: 'star' },
  { id: 'sent', label: 'Sent', icon: 'send' },
  { id: 'drafts', label: 'Drafts', icon: 'fileText', countKey: 'drafts' },
  { id: 'archive', label: 'Archive', icon: 'archive' },
  { id: 'trash', label: 'Trash', icon: 'trash' },
];

const LABEL_COLORS = ['#10253d', '#245a81', '#398bb8', '#1b6b4d', '#9a5b08', '#8a324d', '#4b6584'];

class NefMailApp {
  constructor() {
    this.root = document.getElementById('app');
    this.composeDock = document.getElementById('compose-dock');
    this.branding = {
      company_name: 'Nefron Infotech',
      service_name: 'Nef-mail',
      company_domain: 'nefmail',
      mail_host: 'mail.nefmail',
      smtp_relay_enabled: false,
    };
    this.user = null;
    this.mode = 'mail'; // 'mail' | 'admin'
    this.folder = 'inbox';
    this.category = null; // unified calm Inbox
    this.activeLabelId = null;
    this.search = '';
    this.filters = { unread_only: false, starred_only: false, has_attachment: false };
    this.counts = { tabs: {} };
    this.labels = [];
    this.directory = [];
    this.messages = [];
    this.selectedIds = new Set();
    this.activeThread = null;
    this.activeMessageId = null;
    this.sidebarCollapsed = false;
    this.splitPane = true;
    this.density = 'comfortable';
    this.composers = [];
    this.composerSeq = 1;
    this.filterPopOpen = false;
    this.accountMenuOpen = false;
    this.admin = new AdminConsole(this);
    this.themePref = this.loadThemePref();
    this.applyTheme(this.themePref);

    window.addEventListener('nefmail:unauthorized', () => {
      this.user = null;
      this.composers = [];
      this.renderComposeDock();
      this.renderAuth();
    });
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (this.themePref === 'system') this.applyTheme('system');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-shell') && this.filterPopOpen) {
        this.filterPopOpen = false;
        this.root.querySelector('.search-filter-pop')?.classList.remove('open');
      }
      if (!e.target.closest('.account-dropdown-wrap') && this.accountMenuOpen) {
        this.accountMenuOpen = false;
        this.root.querySelector('.account-menu')?.remove();
      }
    });
    document.addEventListener('keydown', (e) => this.handleShortcut(e));
  }

  loadThemePref() {
    try {
      return localStorage.getItem('nefmail-theme') || 'light';
    } catch {
      return 'light';
    }
  }

  applyTheme(pref) {
    this.themePref = pref;
    try {
      localStorage.setItem('nefmail-theme', pref);
    } catch {}
    const sysDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark = pref === 'dark' || (pref === 'system' && sysDark);
    document.documentElement.classList.toggle('dark', isDark);
    const meta = document.getElementById('theme-color-meta');
    if (meta) meta.setAttribute('content', isDark ? '#000000' : '#10253d');
  }

  isDarkNow() {
    return document.documentElement.classList.contains('dark');
  }

  async toggleThemeQuick() {
    const next = this.isDarkNow() ? 'light' : 'dark';
    this.applyTheme(next);
    if (this.user) {
      api.updatePrefs({ theme_pref: next }).catch(() => {});
    }
    this.updateThemeIcons();
  }

  updateThemeIcons() {
    const dark = this.isDarkNow();
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.innerHTML = dark ? icons.sun() : icons.moon();
      btn.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
    });
  }

  async init() {
    try {
      this.branding = await api.branding();
    } catch {}
    if (getToken()) {
      try {
        const res = await api.me();
        this.user = res.user;
        this.branding = res.branding || this.branding;
        this.splitPane = this.user.split_pane !== false;
        this.density = this.user.density_pref || 'comfortable';
        await this.bootstrapMail();
        return;
      } catch {
        setToken('');
      }
    }
    this.renderAuth();
  }

  async bootstrapMail() {
    this.mode = 'mail';
    await Promise.all([this.refreshCounts(), this.refreshDirectory(), this.loadMessages()]);
    this.renderShell();
  }

  async refreshCounts() {
    const res = await api.counts();
    this.counts = res.counts || { tabs: {} };
    this.labels = res.labels || [];
  }

  async refreshDirectory() {
    const res = await api.directory();
    this.directory = res.contacts || [];
  }

  async loadMessages() {
    const params = {
      folder: this.activeLabelId ? undefined : this.folder,
      label_id: this.activeLabelId || undefined,
      category: !this.activeLabelId && this.folder === 'inbox' && !this.search && this.category ? this.category : undefined,
      q: this.search.trim() || undefined,
      unread_only: this.filters.unread_only || undefined,
      starred_only: this.filters.starred_only || undefined,
      has_attachment: this.filters.has_attachment || undefined,
    };
    const res = await api.messages(params);
    this.messages = res.messages || [];
    // Clear selection for messages no longer in view
    const valid = new Set(this.messages.map((m) => m.id));
    for (const id of [...this.selectedIds]) {
      if (!valid.has(id)) this.selectedIds.delete(id);
    }
  }

  // -------------------------------------------------------------------------
  // Ultra-Minimal Sign-In View
  // -------------------------------------------------------------------------

  renderAuth() {
    const domain = this.branding.company_domain || 'nefmail';
    const dark = this.isDarkNow();
    this.root.innerHTML = `
      <div class="auth-screen">
        <div class="auth-top-controls">
          <button class="icon-btn" data-theme-toggle title="${dark ? 'Light theme' : 'Dark theme'}">
            ${dark ? icons.sun() : icons.moon()}
          </button>
        </div>

        <div class="auth-card">
          <div class="auth-brand">
            ${logoHtml()}
          </div>

          <div class="auth-card-head">
            <h2>Sign in</h2>
          </div>

          <form class="auth-form" id="login-form">
            <div class="field">
              <label>Email</label>
              <input class="input mono" type="text" id="login-email" name="email" placeholder="Email address" autocomplete="username" required autofocus />
            </div>

            <div class="field">
              <label>Password</label>
              <input class="input" type="password" id="login-password" name="password" placeholder="Password" autocomplete="current-password" required />
            </div>

            <div id="login-error" class="auth-error"></div>

            <button type="submit" class="btn btn-navy w-full" style="height:42px;margin-top:4px">
              Sign in
            </button>
          </form>
        </div>

        <div class="auth-footer">© 2026 ${escapeHtml(this.branding.company_name || 'Nefron Infotech')}</div>
      </div>
    `;

    this.root.querySelector('[data-theme-toggle]')?.addEventListener('click', () => this.toggleThemeQuick());
    this.root.querySelector('#login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.performLogin(
        this.root.querySelector('#login-email').value,
        this.root.querySelector('#login-password').value
      );
    });
  }

  async performLogin(email, password) {
    const errBox = this.root.querySelector('#login-error');
    if (errBox) errBox.classList.remove('show');
    try {
      const res = await api.login(email, password);
      setToken(res.token);
      this.user = res.user;
      if (this.user.theme_pref && this.user.theme_pref !== 'system') {
        this.applyTheme(this.user.theme_pref);
      }
      this.splitPane = this.user.split_pane !== false;
      this.density = this.user.density_pref || 'comfortable';
      this.activeThread = null;
      this.activeMessageId = null;
      this.selectedIds.clear();
      await this.bootstrapMail();
      toast(`Signed in as ${this.user.email}`);
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message;
        errBox.classList.add('show');
      }
    }
  }

  // -------------------------------------------------------------------------
  // Authenticated Shell
  // -------------------------------------------------------------------------

  renderShell() {
    const dark = this.isDarkNow();
    const isAdmin = this.user?.role === 'admin';
    const hasFilter = this.filters.unread_only || this.filters.starred_only || this.filters.has_attachment;

    this.root.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div class="topbar-left">
            <button class="icon-btn" id="btn-toggle-sidebar" title="Toggle sidebar">${icons.menu()}</button>
            <button class="topbar-brand" id="btn-brand-home" title="Go to Inbox">
              ${logoHtml()}
            </button>
          </div>

          <div class="search-shell">
            <div class="search-box">
              ${icons.search()}
              <input id="global-search" type="search" placeholder="Search mail by sender, subject, or content…" value="${escapeHtml(this.search)}" autocomplete="off" />
              ${this.search ? `<button class="icon-btn sm" id="btn-clear-search" title="Clear search">${icons.x()}</button>` : `<span class="search-kbd">/</span>`}
              <button class="icon-btn sm ${hasFilter ? 'active' : ''}" id="btn-search-filters" title="Filters">${icons.sliders()}</button>
            </div>
            <div class="search-filter-pop ${this.filterPopOpen ? 'open' : ''}">
              <div style="font-size:11.5px;font-weight:700;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.08em;margin-bottom:10px">Quick Filters</div>
              <div class="filter-chip-row">
                <button class="filter-chip ${this.filters.unread_only ? 'active' : ''}" data-filter-key="unread_only">${icons.mail()} Unread only</button>
                <button class="filter-chip ${this.filters.starred_only ? 'active' : ''}" data-filter-key="starred_only">${icons.star(true)} Starred</button>
                <button class="filter-chip ${this.filters.has_attachment ? 'active' : ''}" data-filter-key="has_attachment">${icons.paperclip()} Has attachment</button>
              </div>
              <div class="flex justify-between items-center" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-soft)">
                <span class="muted" style="font-size:12px">Press <span class="kbd">Enter</span> to search</span>
                <button class="btn btn-ghost btn-sm" id="btn-reset-filters">Reset</button>
              </div>
            </div>
          </div>

          <div class="topbar-right">
            ${
              isAdmin
                ? `<button class="btn btn-primary btn-sm" id="btn-quick-add-person" title="Add person">${icons.plus()}<span>Add Person</span></button>
                   <div class="mode-switch" role="tablist">
                     <button class="mode-btn ${this.mode === 'mail' ? 'active' : ''}" data-mode="mail"><span>Mail</span></button>
                     <button class="mode-btn ${this.mode === 'admin' ? 'active' : ''}" data-mode="admin"><span>Admin</span></button>
                   </div>`
                : ''
            }
            <button class="icon-btn" data-theme-toggle title="${dark ? 'Light theme' : 'Dark theme'}">${dark ? icons.sun() : icons.moon()}</button>
            <button class="icon-btn" id="btn-settings" title="Settings">${icons.settings()}</button>

            <div class="dropdown-wrap account-dropdown-wrap">
              <button class="account-trigger" id="btn-account-menu" title="${escapeHtml(this.user.email)}">
                <div class="avatar sm" style="background:${escapeHtml(this.user.avatar_color || '#245a81')}">${escapeHtml(initials(this.user.full_name))}</div>
              </button>
            </div>
          </div>
        </header>

        <div id="main-stage" style="display:contents"></div>
      </div>
    `;

    this.bindHeaderEvents();
    this.renderStage();
  }

  renderStage() {
    const stage = this.root.querySelector('#main-stage');
    if (!stage) return;
    if (this.mode === 'admin' && this.user?.role === 'admin') {
      this.admin.mount(stage);
      return;
    }

    stage.innerHTML = `
      <div class="workspace ${this.sidebarCollapsed ? 'collapsed' : ''}" id="workspace">
        <aside class="sidebar">
          <button class="compose-btn" id="btn-compose" title="Compose (c)">
            ${icons.pen()}<span>Compose</span>
          </button>

          <nav class="nav-section">
            ${FOLDERS.map((f) => {
              const cnt = f.countKey ? this.counts[f.countKey] || 0 : 0;
              const active = !this.activeLabelId && this.folder === f.id;
              return `
                <button class="nav-item ${active ? 'active' : ''}" data-folder="${f.id}" title="${escapeHtml(f.label)}">
                  ${icons[f.icon]()}
                  <span class="nav-label">${escapeHtml(f.label)}</span>
                  ${cnt > 0 ? `<span class="nav-count">${cnt}</span>` : ''}
                </button>`;
            }).join('')}
          </nav>

          <div class="nav-section-head">
            <span>Labels</span>
            <button class="icon-btn sm" style="width:22px;height:22px" id="btn-new-label" title="Create label">${icons.plus()}</button>
          </div>
          <nav class="nav-section">
            ${this.labels
              .map(
                (l) => `
              <button class="nav-item nav-label-item ${this.activeLabelId === l.id ? 'active' : ''}" data-label-id="${l.id}">
                <span class="label-dot" style="background:${escapeHtml(l.color)}"></span>
                <span class="nav-label">${escapeHtml(l.name)}</span>
                ${l.unread_count > 0 ? `<span class="nav-count">${l.unread_count}</span>` : ''}
                <span class="label-del" data-del-label="${l.id}" title="Delete label">${icons.x()}</span>
              </button>`
              )
              .join('')}
          </nav>
        </aside>

        <main class="mail-main" id="mail-main"></main>
      </div>
    `;

    this.bindSidebarEvents();
    this.renderMailMain();
  }

  renderMailMain() {
    const main = this.root.querySelector('#mail-main');
    if (!main) return;

    const selCount = this.selectedIds.size;
    const allSelected = this.messages.length > 0 && selCount === this.messages.length;
    const currentLabel = this.activeLabelId ? this.labels.find((l) => l.id === this.activeLabelId) : null;
    const currentFolderMeta = FOLDERS.find((f) => f.id === this.folder);
    const titleText = currentLabel ? currentLabel.name : currentFolderMeta?.label || 'Inbox';
    const hasFilter = this.search.trim() || this.filters.unread_only || this.filters.starred_only || this.filters.has_attachment;

    const toolbar =
      selCount > 0
        ? `
        <div class="toolbar-group">
          <input type="checkbox" class="checkbox" id="chk-select-all" ${allSelected ? 'checked' : ''} title="Select all" />
          <span class="badge badge-navy" style="margin:0 8px">${selCount} selected</span>
          <button class="icon-btn sm" data-bulk="archive" title="Archive (e)">${icons.archive()}</button>
          <button class="icon-btn sm" data-bulk="read" title="Mark as read">${icons.mailOpen()}</button>
          <button class="icon-btn sm" data-bulk="unread" title="Mark as unread (u)">${icons.mail()}</button>
          <button class="icon-btn sm" data-bulk="star" title="Add star">${icons.star(true)}</button>
          <button class="icon-btn sm" data-bulk="spam" title="Report spam">${icons.alertOctagon()}</button>
          ${
            this.folder === 'trash'
              ? `<button class="btn btn-secondary btn-sm" data-bulk="restore">${icons.restore()} Restore</button>
                 <button class="btn btn-danger btn-sm" data-bulk="delete_forever">${icons.trash()} Delete Forever</button>`
              : `<button class="icon-btn sm" data-bulk="trash" title="Delete (#)">${icons.trash()}</button>`
          }
          <div class="dropdown-wrap">
            <button class="icon-btn sm" id="btn-bulk-label" title="Apply label">${icons.tag()}</button>
          </div>
        </div>`
        : `
        <div class="toolbar-group">
          <input type="checkbox" class="checkbox" id="chk-select-all" ${allSelected ? 'checked' : ''} title="Select all" />
          <button class="icon-btn sm" id="btn-refresh" title="Refresh">${icons.refresh()}</button>
          <span class="toolbar-title">${escapeHtml(titleText)}</span>
          ${this.messages.length ? `<span class="muted mono" style="font-size:11.5px;margin-left:6px">${this.messages.length}</span>` : ''}
        </div>`;

    const tabsHtml = '';

    const filterBanner = hasFilter
      ? `
      <div class="filter-banner">
        <span>Showing <strong>${this.messages.length}</strong> result${this.messages.length === 1 ? '' : 's'}${this.search ? ` for "<strong>${escapeHtml(this.search)}</strong>"` : ''}${this.filters.unread_only ? ' · Unread' : ''}${this.filters.starred_only ? ' · Starred' : ''}${this.filters.has_attachment ? ' · Has attachment' : ''}</span>
        <button class="btn btn-ghost btn-sm" id="btn-clear-all-filters">Clear filters</button>
      </div>`
      : '';

    const trashBanner =
      this.folder === 'trash' && this.messages.length > 0 && !this.activeLabelId
        ? `
      <div class="filter-banner">
        <span>Messages in Trash can be restored or permanently emptied.</span>
        <button class="btn btn-danger btn-sm" id="btn-empty-trash">Empty Trash</button>
      </div>`
        : '';

    const showReader = Boolean(this.activeThread);
    const listHtml = this.messages.length
      ? this.messages
          .map((m) => {
            const isSel = this.selectedIds.has(m.id);
            const isAct = this.activeMessageId === m.id;
            const senderDisplay =
              this.folder === 'sent' || this.folder === 'drafts'
                ? `To: ${(m.to || []).join(', ') || '(No recipient)'}`
                : m.from_name || m.from_email;
            return `
            <div class="msg-row ${m.is_read ? '' : 'unread'} ${isSel ? 'selected' : ''} ${isAct ? 'active' : ''} ${this.density === 'compact' ? 'compact' : ''}" data-msg-id="${m.id}">
              <input type="checkbox" class="checkbox" data-chk-id="${m.id}" ${isSel ? 'checked' : ''} />
              <button class="icon-btn sm ${m.is_starred ? 'starred' : ''}" data-star-id="${m.id}" title="Star (s)">${icons.star(m.is_starred)}</button>
              <div class="msg-row-main">
                <div class="msg-row-top">
                  <span class="msg-sender">${escapeHtml(senderDisplay)}</span>
                  ${m.thread_count > 1 ? `<span class="thread-badge">${m.thread_count}</span>` : ''}
                  ${m.attachments?.length ? `<span class="subtle" title="${m.attachments.length} attachment(s)" style="display:inline-flex">${icons.paperclip()}</span>` : ''}
                </div>
                <div class="msg-row-mid">
                  <span class="msg-subject">${escapeHtml(m.subject)}</span>
                  <span class="msg-snippet">${this.splitPane ? '' : '— '}${escapeHtml(m.snippet)}</span>
                </div>
                ${
                  m.labels?.length
                    ? `<div class="msg-row-tags">${m.labels
                        .map((l) => `<span class="label-pill"><span class="label-dot" style="background:${escapeHtml(l.color)}"></span>${escapeHtml(l.name)}</span>`)
                        .join('')}</div>`
                    : ''
                }
              </div>
              <div class="msg-row-right">
                <span class="msg-time hide-hover">${escapeHtml(formatTimeShort(m.created_at))}</span>
                <div class="msg-hover-actions">
                  <button class="icon-btn sm" data-row-archive="${m.id}" title="Archive (e)">${icons.archive()}</button>
                  <button class="icon-btn sm" data-row-read="${m.id}" title="${m.is_read ? 'Mark unread' : 'Mark read'}">${m.is_read ? icons.mail() : icons.mailOpen()}</button>
                  <button class="icon-btn sm" data-row-trash="${m.id}" title="Delete (#)">${icons.trash()}</button>
                </div>
              </div>
            </div>`;
          })
          .join('')
      : `<div class="empty-state">
           <div class="empty-icon">${icons.inbox()}</div>
           <h3>No messages in ${escapeHtml(titleText)}</h3>
           <p>You're all caught up.</p>
           <button class="btn btn-primary btn-sm" style="margin-top:16px" id="btn-empty-compose">${icons.pen()} Compose</button>
         </div>`;

    const readerHtml = this.activeThread
      ? this.renderReaderPane()
      : this.splitPane
      ? `<div class="empty-state">
           <div class="empty-icon">${icons.mailOpen()}</div>
           <h3>Select a conversation</h3>
           <p>Choose any message on the left to read, reply, snooze, or manage labels.</p>
         </div>`
      : '';

    const fullReaderOnly = !this.splitPane && showReader;

    main.innerHTML = `
      <div class="mail-toolbar">
        ${toolbar}
        <div class="toolbar-group">
          <button class="icon-btn sm ${this.splitPane ? 'active' : ''}" id="btn-toggle-split" title="Toggle split reading pane">${icons.split()}</button>
          <button class="icon-btn sm ${this.density === 'compact' ? 'active' : ''}" id="btn-toggle-density" title="Toggle list density">${icons.list()}</button>
        </div>
      </div>
      ${tabsHtml}
      ${filterBanner}
      ${trashBanner}
      <div class="mail-panes ${this.splitPane ? 'split' : ''}">
        ${fullReaderOnly ? '' : `<div class="mail-list-wrap ${showReader ? 'has-reader' : ''}">${listHtml}</div>`}
        ${this.splitPane || showReader ? `<div class="reader-pane">${readerHtml}</div>` : ''}
      </div>
    `;

    this.bindMailEvents();
  }

  renderReaderPane() {
    const msgs = this.activeThread || [];
    if (!msgs.length) return '';
    const last = msgs[msgs.length - 1];
    const head = msgs[0];

    return `
      <div class="reader-toolbar">
        <div class="toolbar-group">
          <button class="icon-btn sm" id="btn-reader-back" title="Back to list">${icons.arrowLeft()}</button>
          <button class="icon-btn sm" id="btn-reader-archive" title="Archive (e)">${icons.archive()}</button>
          <button class="icon-btn sm" id="btn-reader-spam" title="Report spam">${icons.alertOctagon()}</button>
          <button class="icon-btn sm" id="btn-reader-trash" title="Delete (#)">${icons.trash()}</button>
          <button class="icon-btn sm" id="btn-reader-unread" title="Mark unread (u)">${icons.mail()}</button>
          <div class="dropdown-wrap">
            <button class="icon-btn sm" id="btn-reader-snooze" title="Snooze">${icons.clock()}</button>
          </div>
          <div class="dropdown-wrap">
            <button class="icon-btn sm" id="btn-reader-label" title="Labels">${icons.tag()}</button>
          </div>
        </div>
        <div class="toolbar-group">
          <a class="icon-btn sm" href="${api.emlUrl(last.id)}" title="Download .eml">${icons.download()}</a>
          <button class="icon-btn sm" id="btn-reader-print" title="Print conversation">${icons.printer()}</button>
        </div>
      </div>

      <div class="reader-body">
        <div class="reader-subject-row">
          <div>
            <h2 class="reader-subject">${escapeHtml(head.subject)}</h2>
            ${
              (last.labels || []).length
                ? `<div class="flex items-center gap-2" style="margin-top:8px;flex-wrap:wrap">
                    ${(last.labels || [])
                      .map(
                        (l) => `<span class="label-pill"><span class="label-dot" style="background:${escapeHtml(l.color)}"></span>${escapeHtml(l.name)}</span>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </div>
          <button class="icon-btn ${last.is_starred ? 'starred' : ''}" id="btn-reader-star" title="Star">${icons.star(last.is_starred)}</button>
        </div>

        ${msgs
          .map(
            (m) => `
          <article class="thread-card">
            <div class="thread-card-head">
              <div class="thread-sender-block">
                <div class="avatar" style="background:${colorForEmail(m.from_email)}">${escapeHtml(initials(m.from_name || m.from_email))}</div>
                <div style="min-width:0">
                  <div>
                    <span class="thread-sender-name">${escapeHtml(m.from_name || m.from_email)}</span>
                    <span class="thread-sender-email">&lt;${escapeHtml(m.from_email)}&gt;</span>
                  </div>
                  <div class="thread-rcpts truncate">
                    To: ${escapeHtml((m.to || []).join(', '))}${m.cc?.length ? ` · Cc: ${escapeHtml(m.cc.join(', '))}` : ''}
                  </div>
                </div>
              </div>
              <div class="muted" style="font-size:12px;white-space:nowrap">${escapeHtml(formatTimeFull(m.created_at))}</div>
            </div>
            <div class="thread-content">${sanitizeEmailHtml(m.body_html)}</div>
            ${
              m.attachments?.length
                ? `<div class="attachments-grid">
                    ${m.attachments
                      .map(
                        (a) => `
                      <a class="att-chip" href="${api.attachmentUrl(a.id)}" download="${escapeHtml(a.filename)}">
                        ${icons.paperclip()}
                        <span>${escapeHtml(a.filename)}</span>
                        <span class="att-size mono">${formatBytes(a.size_bytes)}</span>
                      </a>`
                      )
                      .join('')}
                   </div>`
                : ''
            }
          </article>`
          )
          .join('')}

        <div class="quick-reply">
          <div class="quick-reply-actions">
            <button class="btn btn-primary btn-sm" id="btn-reply">${icons.reply()} Reply</button>
            <button class="btn btn-secondary btn-sm" id="btn-reply-all">${icons.replyAll()} Reply All</button>
            <button class="btn btn-secondary btn-sm" id="btn-forward">${icons.forward()} Forward</button>
          </div>
          <div id="qr-box" class="hidden">
            <div class="quick-reply-editor" id="qr-editor" contenteditable="true" data-placeholder="Reply to ${escapeHtml(last.from_name || last.from_email)}…"></div>
            <div class="quick-reply-foot">
              <span class="muted" style="font-size:12px">Sending from <span class="mono">${escapeHtml(this.user.email)}</span></span>
              <div class="flex gap-2">
                <button class="btn btn-ghost btn-sm" id="qr-cancel">Cancel</button>
                <button class="btn btn-primary btn-sm" id="qr-send">${icons.send()} Send Reply</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // -------------------------------------------------------------------------
  // Event Binding
  // -------------------------------------------------------------------------

  bindHeaderEvents() {
    this.root.querySelector('#btn-toggle-sidebar')?.addEventListener('click', () => {
      if (window.innerWidth <= 820) {
        this.root.querySelector('#workspace')?.classList.toggle('mobile-menu-open');
      } else {
        this.sidebarCollapsed = !this.sidebarCollapsed;
        this.root.querySelector('#workspace')?.classList.toggle('collapsed', this.sidebarCollapsed);
      }
    });

    this.root.querySelector('#btn-quick-add-person')?.addEventListener('click', () => {
      this.admin.openCreateMailboxModal();
    });
    this.root.querySelector('#btn-brand-home')?.addEventListener('click', async () => {
      this.mode = 'mail';
      this.folder = 'inbox';
      this.activeLabelId = null;
      this.search = '';
      this.activeThread = null;
      this.activeMessageId = null;
      await this.loadMessages();
      this.renderShell();
    });

    this.root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mode = btn.dataset.mode;
        this.renderShell();
      });
    });

    this.root.querySelector('[data-theme-toggle]')?.addEventListener('click', () => this.toggleThemeQuick());
    this.root.querySelector('#btn-shortcuts')?.addEventListener('click', () => this.openShortcutsModal());
    this.root.querySelector('#btn-settings')?.addEventListener('click', () => this.openSettingsModal());

    const searchInput = this.root.querySelector('#global-search');
    let searchTimer = null;
    searchInput?.addEventListener('input', (e) => {
      this.search = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        if (this.mode !== 'mail') this.mode = 'mail';
        await this.loadMessages();
        this.renderMailMain();
      }, 220);
    });
    searchInput?.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        await this.loadMessages();
        this.renderMailMain();
      }
    });

    this.root.querySelector('#btn-clear-search')?.addEventListener('click', async () => {
      this.search = '';
      await this.loadMessages();
      this.renderShell();
    });

    this.root.querySelector('#btn-search-filters')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.filterPopOpen = !this.filterPopOpen;
      this.root.querySelector('.search-filter-pop')?.classList.toggle('open', this.filterPopOpen);
    });

    this.root.querySelectorAll('[data-filter-key]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const k = btn.dataset.filterKey;
        this.filters[k] = !this.filters[k];
        btn.classList.toggle('active', this.filters[k]);
        await this.loadMessages();
        this.renderMailMain();
      });
    });

    this.root.querySelector('#btn-reset-filters')?.addEventListener('click', async () => {
      this.filters = { unread_only: false, starred_only: false, has_attachment: false };
      this.search = '';
      this.filterPopOpen = false;
      await this.loadMessages();
      this.renderShell();
    });

    this.root.querySelector('#btn-account-menu')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleAccountMenu();
    });
  }

  toggleAccountMenu() {
    const existing = this.root.querySelector('.account-menu');
    if (existing) {
      existing.remove();
      this.accountMenuOpen = false;
      return;
    }
    this.accountMenuOpen = true;
    const wrap = this.root.querySelector('.account-dropdown-wrap');
    const menu = document.createElement('div');
    menu.className = 'dropdown-menu account-menu';
    menu.innerHTML = `
      <div class="dropdown-header">
        <strong>${escapeHtml(this.user.full_name)}</strong>
        <span>${escapeHtml(this.user.email)}</span>
        <div class="flex gap-1" style="margin-top:6px">
          <span class="badge ${this.user.role === 'admin' ? 'badge-navy' : 'badge-neutral'}">${this.user.role}</span>
          <span class="badge badge-neutral">${escapeHtml(this.user.department)}</span>
        </div>
      </div>
      <button class="dropdown-item" data-menu-settings>${icons.settings()} Settings</button>
      ${this.user.role === 'admin' ? `<button class="dropdown-item" data-menu-admin>${icons.shield()} Admin</button>` : ''}
      <button class="dropdown-item" data-menu-copy>${icons.copy()} Copy email address</button>
      <div class="dropdown-sep"></div>
      <button class="dropdown-item danger" data-menu-logout>${icons.logOut()} Sign out</button>
    `;
    wrap.appendChild(menu);

    menu.querySelector('[data-menu-settings]')?.addEventListener('click', () => {
      menu.remove();
      this.openSettingsModal();
    });
    menu.querySelector('[data-menu-admin]')?.addEventListener('click', () => {
      menu.remove();
      this.mode = 'admin';
      this.renderShell();
    });
    menu.querySelector('[data-menu-copy]')?.addEventListener('click', () => {
      copyText(this.user.email, 'Company email copied');
      menu.remove();
    });
    menu.querySelector('[data-menu-logout]')?.addEventListener('click', async () => {
      try {
        await api.logout();
      } catch {}
      setToken('');
      this.user = null;
      this.composers = [];
      this.renderComposeDock();
      this.renderAuth();
    });
  }

  bindSidebarEvents() {
    this.root.querySelector('#btn-compose')?.addEventListener('click', () => this.openComposer());
    this.root.querySelectorAll('[data-folder]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        this.folder = btn.dataset.folder;
        this.activeLabelId = null;
        this.activeThread = null;
        this.activeMessageId = null;
        this.selectedIds.clear();
        this.root.querySelector('#workspace')?.classList.remove('mobile-menu-open');
        await Promise.all([this.refreshCounts(), this.loadMessages()]);
        this.renderStage();
      });
    });

    this.root.querySelectorAll('[data-label-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const del = e.target.closest('[data-del-label]');
        if (del) {
          e.stopPropagation();
          const lid = Number(del.dataset.delLabel);
          await api.deleteLabel(lid);
          if (this.activeLabelId === lid) this.activeLabelId = null;
          await Promise.all([this.refreshCounts(), this.loadMessages()]);
          this.renderStage();
          toast('Label deleted');
          return;
        }
        this.activeLabelId = Number(btn.dataset.labelId);
        this.activeThread = null;
        this.activeMessageId = null;
        this.selectedIds.clear();
        await this.loadMessages();
        this.renderStage();
      });
    });

    this.root.querySelector('#btn-new-label')?.addEventListener('click', () => this.openNewLabelModal());
  }

  bindMailEvents() {
    const m = this.root.querySelector('#mail-main');
    if (!m) return;

    m.querySelector('#btn-empty-compose')?.addEventListener('click', () => this.openComposer());
    m.querySelector('#chk-select-all')?.addEventListener('change', (e) => {
      if (e.target.checked) this.messages.forEach((x) => this.selectedIds.add(x.id));
      else this.selectedIds.clear();
      this.renderMailMain();
    });

    m.querySelector('#btn-refresh')?.addEventListener('click', async () => {
      await Promise.all([this.refreshCounts(), this.loadMessages()]);
      this.renderStage();
      toast('Inbox synced');
    });

    m.querySelectorAll('[data-category]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        this.category = btn.dataset.category;
        this.activeThread = null;
        this.activeMessageId = null;
        await this.loadMessages();
        this.renderMailMain();
      });
    });

    m.querySelector('#btn-clear-all-filters')?.addEventListener('click', async () => {
      this.search = '';
      this.filters = { unread_only: false, starred_only: false, has_attachment: false };
      await this.loadMessages();
      this.renderShell();
    });

    m.querySelector('#btn-empty-trash')?.addEventListener('click', async () => {
      await api.emptyTrash();
      this.activeThread = null;
      this.activeMessageId = null;
      await Promise.all([this.refreshCounts(), this.loadMessages()]);
      this.renderStage();
      toast('Trash emptied');
    });

    m.querySelector('#btn-toggle-split')?.addEventListener('click', () => {
      this.splitPane = !this.splitPane;
      api.updatePrefs({ split_pane: this.splitPane }).catch(() => {});
      this.renderMailMain();
    });

    m.querySelector('#btn-toggle-density')?.addEventListener('click', () => {
      this.density = this.density === 'comfortable' ? 'compact' : 'comfortable';
      api.updatePrefs({ density_pref: this.density }).catch(() => {});
      this.renderMailMain();
    });

    m.querySelectorAll('[data-bulk]').forEach((btn) => {
      btn.addEventListener('click', () => this.runBulkAction([...this.selectedIds], btn.dataset.bulk));
    });

    m.querySelector('#btn-bulk-label')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openLabelPicker(e.currentTarget, [...this.selectedIds]);
    });

    // Row events
    m.querySelectorAll('.msg-row').forEach((row) => {
      const id = Number(row.dataset.msgId);
      row.addEventListener('click', async (e) => {
        if (e.target.closest('input[type="checkbox"], button')) return;
        const msg = this.messages.find((x) => x.id === id);
        if (msg && msg.folder === 'drafts') {
          this.openComposer({ draft: msg });
          return;
        }
        await this.openMessage(id);
      });
    });

    m.querySelectorAll('[data-chk-id]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const id = Number(chk.dataset.chkId);
        if (e.target.checked) this.selectedIds.add(id);
        else this.selectedIds.delete(id);
        this.renderMailMain();
      });
    });

    m.querySelectorAll('[data-star-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.starId);
        const msg = this.messages.find((x) => x.id === id);
        if (!msg) return;
        await this.runBulkAction([id], msg.is_starred ? 'unstar' : 'star', { silent: true });
      });
    });

    m.querySelectorAll('[data-row-archive]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.runBulkAction([Number(btn.dataset.rowArchive)], 'archive');
      });
    });
    m.querySelectorAll('[data-row-read]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.rowRead);
        const msg = this.messages.find((x) => x.id === id);
        this.runBulkAction([id], msg?.is_read ? 'unread' : 'read');
      });
    });
    m.querySelectorAll('[data-row-trash]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.runBulkAction([Number(btn.dataset.rowTrash)], 'trash');
      });
    });

    // Reader pane actions
    if (this.activeThread?.length) {
      const ids = this.activeThread.map((x) => x.id);
      const last = this.activeThread[this.activeThread.length - 1];
      m.querySelector('#btn-reader-back')?.addEventListener('click', () => {
        this.activeThread = null;
        this.activeMessageId = null;
        this.renderMailMain();
      });
      m.querySelector('#btn-reader-archive')?.addEventListener('click', () => this.runBulkAction(ids, 'archive'));
      m.querySelector('#btn-reader-spam')?.addEventListener('click', () => this.runBulkAction(ids, 'spam'));
      m.querySelector('#btn-reader-trash')?.addEventListener('click', () => this.runBulkAction(ids, 'trash'));
      m.querySelector('#btn-reader-unread')?.addEventListener('click', () => this.runBulkAction([last.id], 'unread'));
      m.querySelector('#btn-reader-star')?.addEventListener('click', () =>
        this.runBulkAction([last.id], last.is_starred ? 'unstar' : 'star', { silent: true })
      );
      m.querySelector('#btn-reader-print')?.addEventListener('click', () => window.print());
      m.querySelector('#btn-reader-snooze')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openSnoozePicker(e.currentTarget, ids);
      });
      m.querySelector('#btn-reader-label')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openLabelPicker(e.currentTarget, ids);
      });

      const qrBox = m.querySelector('#qr-box');
      const qrEditor = m.querySelector('#qr-editor');
      m.querySelector('#btn-reply')?.addEventListener('click', () => {
        qrBox.classList.remove('hidden');
        qrEditor.focus();
      });
      m.querySelector('#qr-cancel')?.addEventListener('click', () => {
        qrBox.classList.add('hidden');
        qrEditor.innerHTML = '';
      });
      m.querySelector('#qr-send')?.addEventListener('click', async () => {
        const html = qrEditor.innerHTML.trim();
        if (!html) return toast('Write a reply message first');
        const sig = this.user.signature_html ? `<br>${this.user.signature_html}` : '';
        try {
          await api.sendMail({
            to: [last.from_email],
            subject: last.subject.startsWith('Re:') ? last.subject : `Re: ${last.subject}`,
            body_html: `${html}${sig}`,
            thread_id: last.thread_id,
          });
          qrBox.classList.add('hidden');
          qrEditor.innerHTML = '';
          toast('Reply sent');
          await this.openMessage(last.id);
          await this.refreshCounts();
          await this.loadMessages();
          this.renderStage();
        } catch (err) {
          toast(err.message);
        }
      });

      m.querySelector('#btn-reply-all')?.addEventListener('click', () => {
        const allRcpts = [...new Set([last.from_email, ...(last.to || []), ...(last.cc || [])])].filter(
          (a) => a.toLowerCase() !== this.user.email.toLowerCase()
        );
        this.openComposer({
          to: allRcpts,
          subject: last.subject.startsWith('Re:') ? last.subject : `Re: ${last.subject}`,
          thread_id: last.thread_id,
          quoted: `<br><blockquote><strong>${escapeHtml(last.from_name)}</strong> wrote:<br>${last.body_html}</blockquote>`,
        });
      });

      m.querySelector('#btn-forward')?.addEventListener('click', () => {
        this.openComposer({
          subject: last.subject.startsWith('Fwd:') ? last.subject : `Fwd: ${last.subject}`,
          quoted: `<br><blockquote><strong>---------- Forwarded message ----------</strong><br>From: ${escapeHtml(last.from_name)} &lt;${escapeHtml(last.from_email)}&gt;<br>Subject: ${escapeHtml(last.subject)}<br><br>${last.body_html}</blockquote>`,
        });
      });
    }
  }

  async openMessage(id) {
    try {
      const res = await api.thread(id);
      this.activeThread = res.messages;
      this.activeMessageId = id;
      const local = this.messages.find((x) => x.id === id);
      if (local) local.is_read = true;
      await this.refreshCounts();
      this.renderMailMain();
      // Update unread badge count in sidebar smoothly
      const inboxCount = this.counts.inbox || 0;
      const inboxBadge = this.root.querySelector('[data-folder="inbox"] .nav-count');
      if (inboxBadge) inboxBadge.textContent = inboxCount > 0 ? String(inboxCount) : '';
    } catch (err) {
      toast(err.message);
    }
  }

  async runBulkAction(ids, action, { silent = false, snoozed_until, label_id } = {}) {
    if (!ids.length) return;
    try {
      await api.bulk(ids, action, { snoozed_until, label_id });
      if (['archive', 'trash', 'spam', 'restore', 'delete_forever', 'snooze'].includes(action)) {
        if (ids.includes(this.activeMessageId)) {
          this.activeThread = null;
          this.activeMessageId = null;
        }
        this.selectedIds.clear();
      }
      await Promise.all([this.refreshCounts(), this.loadMessages()]);
      if (this.activeMessageId && action === 'label') {
        const res = await api.thread(this.activeMessageId);
        this.activeThread = res.messages;
      }
      this.renderStage();

      if (!silent) {
        const labels = {
          archive: 'Conversation archived',
          trash: 'Moved to Trash',
          spam: 'Marked as Spam',
          read: 'Marked as read',
          unread: 'Marked as unread',
          restore: 'Restored to Inbox',
          delete_forever: 'Deleted permanently',
          snooze: 'Snoozed',
          label: 'Label applied',
        };
        const undoMap = { archive: 'restore', trash: 'restore', spam: 'restore', read: 'unread', unread: 'read' };
        toast(labels[action] || 'Done', undoMap[action]
          ? {
              actionLabel: 'Undo',
              onAction: () => this.runBulkAction(ids, undoMap[action], { silent: true }),
            }
          : {});
      }
    } catch (err) {
      toast(err.message);
    }
  }

  openSnoozePicker(anchor, ids) {
    document.querySelectorAll('.floating-pop').forEach((x) => x.remove());
    const pop = document.createElement('div');
    pop.className = 'dropdown-menu floating-pop';
    const now = new Date();
    const laterToday = new Date(now.getTime() + 4 * 3600 * 1000);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0);
    const nextWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 9, 0);
    pop.innerHTML = `
      <div class="dropdown-header"><strong>Snooze until…</strong></div>
      <button class="dropdown-item" data-snz="${laterToday.toISOString()}">${icons.clock()} Later today (+4h)</button>
      <button class="dropdown-item" data-snz="${tomorrow.toISOString()}">${icons.clock()} Tomorrow, 9:00 AM</button>
      <button class="dropdown-item" data-snz="${nextWeek.toISOString()}">${icons.clock()} Next week, 9:00 AM</button>
    `;
    anchor.parentElement.appendChild(pop);
    pop.querySelectorAll('[data-snz]').forEach((b) =>
      b.addEventListener('click', () => {
        pop.remove();
        this.runBulkAction(ids, 'snooze', { snoozed_until: b.dataset.snz });
      })
    );
    setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
  }

  openLabelPicker(anchor, ids) {
    document.querySelectorAll('.floating-pop').forEach((x) => x.remove());
    const pop = document.createElement('div');
    pop.className = 'dropdown-menu floating-pop';
    pop.innerHTML = `
      <div class="dropdown-header"><strong>Apply label</strong></div>
      ${this.labels
        .map(
          (l) => `<button class="dropdown-item" data-pick-lbl="${l.id}">
            <span class="label-dot" style="background:${escapeHtml(l.color)}"></span> ${escapeHtml(l.name)}
          </button>`
        )
        .join('')}
      ${!this.labels.length ? `<div class="muted" style="padding:8px 10px;font-size:12px">No labels yet</div>` : ''}
    `;
    anchor.parentElement.appendChild(pop);
    pop.querySelectorAll('[data-pick-lbl]').forEach((b) =>
      b.addEventListener('click', () => {
        pop.remove();
        this.runBulkAction(ids, 'label', { label_id: Number(b.dataset.pickLbl) });
      })
    );
    setTimeout(() => document.addEventListener('click', () => pop.remove(), { once: true }), 0);
  }

  // -------------------------------------------------------------------------
  // Docked Compose Window
  // -------------------------------------------------------------------------

  openComposer({ to = [], cc = [], bcc = [], subject = '', quoted = '', thread_id = null, draft = null } = {}) {
    const id = this.composerSeq++;
    const sig = this.user?.signature_html ? `<br><br>${this.user.signature_html}` : '';
    const c = {
      id,
      to: draft ? [...(draft.to || [])] : [...to],
      cc: draft ? [...(draft.cc || [])] : [...cc],
      bcc: draft ? [...(draft.bcc || [])] : [...bcc],
      showCc: Boolean((draft?.cc?.length) || cc.length),
      showBcc: Boolean((draft?.bcc?.length) || bcc.length),
      subject: draft ? (draft.subject === '(No subject)' ? '' : draft.subject) : subject,
      body_html: draft ? draft.body_html : quoted ? `${sig}${quoted}` : sig,
      thread_id: draft ? draft.thread_id : thread_id,
      draft_message_id: draft ? draft.id : null,
      attachments: draft ? [...(draft.attachments || [])] : [],
      minimized: false,
      expanded: false,
      status: '',
      autosaveTimer: null,
    };
    this.composers.push(c);
    this.renderComposeDock();
  }

  closeComposer(id) {
    const idx = this.composers.findIndex((c) => c.id === id);
    if (idx === -1) return;
    clearTimeout(this.composers[idx].autosaveTimer);
    this.composers.splice(idx, 1);
    this.renderComposeDock();
  }

  renderComposeDock() {
    this.composeDock.innerHTML = this.composers
      .map(
        (c) => `
      <div class="compose-win ${c.minimized ? 'minimized' : ''} ${c.expanded ? 'expanded' : ''}" data-cid="${c.id}">
        <div class="compose-head" data-c-head="${c.id}">
          <span class="compose-head-title">${escapeHtml(c.subject || 'New Message')}</span>
          <div class="flex gap-1">
            <button class="icon-btn" data-c-min="${c.id}" title="Minimize">${icons.minimize()}</button>
            <button class="icon-btn" data-c-exp="${c.id}" title="Expand">${icons.maximize()}</button>
            <button class="icon-btn" data-c-close="${c.id}" title="Close &amp; save draft">${icons.x()}</button>
          </div>
        </div>
        ${
          c.minimized
            ? ''
            : `
        <div class="compose-fields">
          <div class="compose-row">
            <span class="compose-row-label">To</span>
            <div class="chip-input-wrap" data-chips="${c.id}-to">
              ${c.to.map((e, i) => `<span class="rcpt-chip">${escapeHtml(e)}<button data-rm-rcpt="${c.id}:to:${i}">×</button></span>`).join('')}
              <input data-rcpt-input="${c.id}:to" placeholder="name@001.${escapeHtml(this.branding.company_domain)}" autocomplete="off" />
            </div>
            <div class="flex gap-1">
              <button class="btn btn-ghost btn-sm" style="height:24px;padding:0 6px;font-size:11.5px" data-toggle-cc="${c.id}">Cc</button>
              <button class="btn btn-ghost btn-sm" style="height:24px;padding:0 6px;font-size:11.5px" data-toggle-bcc="${c.id}">Bcc</button>
            </div>
          </div>
          ${
            c.showCc
              ? `<div class="compose-row">
                  <span class="compose-row-label">Cc</span>
                  <div class="chip-input-wrap">
                    ${c.cc.map((e, i) => `<span class="rcpt-chip">${escapeHtml(e)}<button data-rm-rcpt="${c.id}:cc:${i}">×</button></span>`).join('')}
                    <input data-rcpt-input="${c.id}:cc" placeholder="Add Cc" autocomplete="off" />
                  </div>
                </div>`
              : ''
          }
          ${
            c.showBcc
              ? `<div class="compose-row">
                  <span class="compose-row-label">Bcc</span>
                  <div class="chip-input-wrap">
                    ${c.bcc.map((e, i) => `<span class="rcpt-chip">${escapeHtml(e)}<button data-rm-rcpt="${c.id}:bcc:${i}">×</button></span>`).join('')}
                    <input data-rcpt-input="${c.id}:bcc" placeholder="Add Bcc" autocomplete="off" />
                  </div>
                </div>`
              : ''
          }
          <div class="compose-row">
            <span class="compose-row-label">Subject</span>
            <input data-c-subj="${c.id}" value="${escapeHtml(c.subject)}" placeholder="Subject" />
          </div>
          <div class="autocomplete-list hidden" data-ac="${c.id}"></div>
        </div>

        <div class="compose-format-bar">
          <button class="icon-btn sm" data-fmt="${c.id}:bold" title="Bold">${icons.bold()}</button>
          <button class="icon-btn sm" data-fmt="${c.id}:italic" title="Italic">${icons.italic()}</button>
          <button class="icon-btn sm" data-fmt="${c.id}:underline" title="Underline">${icons.underline()}</button>
          <button class="icon-btn sm" data-fmt="${c.id}:insertUnorderedList" title="Bullet list">${icons.list()}</button>
          <button class="icon-btn sm" data-fmt="${c.id}:formatBlock:blockquote" title="Quote">${icons.quote()}</button>
          <button class="icon-btn sm" data-fmt-link="${c.id}" title="Insert link">${icons.link()}</button>
        </div>

        <div class="compose-editor" contenteditable="true" data-c-body="${c.id}" data-placeholder="Write your message…">${c.body_html}</div>

        ${
          c.attachments.length
            ? `<div class="compose-atts">
                ${c.attachments
                  .map(
                    (a, i) => `<span class="rcpt-chip">${icons.paperclip()} ${escapeHtml(a.filename)} <span class="muted">(${formatBytes(a.size_bytes)})</span><button data-rm-att="${c.id}:${i}">×</button></span>`
                  )
                  .join('')}
               </div>`
            : ''
        }

        <div class="compose-foot">
          <div class="flex items-center gap-2">
            <button class="btn btn-primary btn-sm" style="height:34px;padding:0 16px" data-c-send="${c.id}">${icons.send()} Send</button>
            <label class="icon-btn sm" title="Attach file" style="cursor:pointer">
              ${icons.paperclip()}
              <input type="file" class="hidden" data-c-file="${c.id}" multiple />
            </label>
          </div>
          <div class="flex items-center gap-2">
            <span class="compose-draft-status" data-c-status="${c.id}">${escapeHtml(c.status)}</span>
            <button class="icon-btn sm" data-c-discard="${c.id}" title="Discard draft">${icons.trash()}</button>
          </div>
        </div>`
        }
      </div>`
      )
      .join('');

    this.bindComposerEvents();
  }

  bindComposerEvents() {
    for (const c of this.composers) {
      const win = this.composeDock.querySelector(`[data-cid="${c.id}"]`);
      if (!win) continue;

      win.querySelector(`[data-c-head="${c.id}"]`)?.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        c.minimized = !c.minimized;
        this.renderComposeDock();
      });
      win.querySelector(`[data-c-min="${c.id}"]`)?.addEventListener('click', () => {
        c.minimized = !c.minimized;
        c.expanded = false;
        this.renderComposeDock();
      });
      win.querySelector(`[data-c-exp="${c.id}"]`)?.addEventListener('click', () => {
        c.expanded = !c.expanded;
        c.minimized = false;
        this.renderComposeDock();
      });
      win.querySelector(`[data-c-close="${c.id}"]`)?.addEventListener('click', async () => {
        if (c.subject || c.to.length) {
          await this.saveDraftFor(c).catch(() => {});
          await this.refreshCounts();
          if (this.folder === 'drafts') {
            await this.loadMessages();
            this.renderStage();
          }
        }
        this.closeComposer(c.id);
      });
      win.querySelector(`[data-c-discard="${c.id}"]`)?.addEventListener('click', async () => {
        if (c.draft_message_id) {
          await api.bulk([c.draft_message_id], 'delete_forever').catch(() => {});
          await this.refreshCounts();
          if (this.folder === 'drafts') {
            await this.loadMessages();
            this.renderStage();
          }
        }
        this.closeComposer(c.id);
        toast('Draft discarded');
      });

      win.querySelector(`[data-toggle-cc="${c.id}"]`)?.addEventListener('click', () => {
        c.showCc = !c.showCc;
        this.renderComposeDock();
      });
      win.querySelector(`[data-toggle-bcc="${c.id}"]`)?.addEventListener('click', () => {
        c.showBcc = !c.showBcc;
        this.renderComposeDock();
      });

      // Recipient inputs + company directory autocomplete
      const acBox = win.querySelector(`[data-ac="${c.id}"]`);
      win.querySelectorAll(`[data-rcpt-input^="${c.id}:"]`).forEach((inp) => {
        const field = inp.dataset.rcptInput.split(':')[1];
        inp.addEventListener('input', () => {
          const val = inp.value.trim().toLowerCase();
          if (!val) {
            acBox.classList.add('hidden');
            return;
          }
          const matches = this.directory
            .filter((d) => d.email.toLowerCase().includes(val) || d.name.toLowerCase().includes(val))
            .slice(0, 6);
          if (!matches.length) {
            acBox.classList.add('hidden');
            return;
          }
          acBox.innerHTML = matches
            .map(
              (d) => `<button type="button" class="ac-item" data-pick-email="${escapeHtml(d.email)}">
                <div class="avatar sm" style="background:${escapeHtml(d.avatar_color)}">${escapeHtml(initials(d.name))}</div>
                <div><strong>${escapeHtml(d.name)} ${d.kind === 'alias' ? '<span class="badge">Alias</span>' : ''}</strong><span>${escapeHtml(d.email)}</span></div>
              </button>`
            )
            .join('');
          acBox.classList.remove('hidden');
          acBox.querySelectorAll('[data-pick-email]').forEach((item) => {
            item.addEventListener('mousedown', (e) => {
              e.preventDefault();
              const em = item.dataset.pickEmail;
              if (!c[field].includes(em)) c[field].push(em);
              inp.value = '';
              acBox.classList.add('hidden');
              this.renderComposeDock();
            });
          });
        });

        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
            const val = inp.value.trim().replace(/,$/, '');
            if (val && val.includes('@')) {
              e.preventDefault();
              if (!c[field].includes(val.toLowerCase())) c[field].push(val.toLowerCase());
              inp.value = '';
              acBox.classList.add('hidden');
              this.renderComposeDock();
            }
          }
        });
      });

      win.querySelectorAll(`[data-rm-rcpt^="${c.id}:"]`).forEach((btn) => {
        btn.addEventListener('click', () => {
          const [, field, idx] = btn.dataset.rmRcpt.split(':');
          c[field].splice(Number(idx), 1);
          this.renderComposeDock();
        });
      });

      win.querySelectorAll(`[data-rm-att^="${c.id}:"]`).forEach((btn) => {
        btn.addEventListener('click', () => {
          const [, idx] = btn.dataset.rmAtt.split(':');
          c.attachments.splice(Number(idx), 1);
          this.renderComposeDock();
        });
      });

      const subj = win.querySelector(`[data-c-subj="${c.id}"]`);
      subj?.addEventListener('input', () => {
        c.subject = subj.value;
        win.querySelector('.compose-head-title').textContent = c.subject || 'New Message';
        this.scheduleAutosave(c, win);
      });

      const editor = win.querySelector(`[data-c-body="${c.id}"]`);
      editor?.addEventListener('input', () => {
        c.body_html = editor.innerHTML;
        this.scheduleAutosave(c, win);
      });

      // Rich formatting buttons
      win.querySelectorAll(`[data-fmt^="${c.id}:"]`).forEach((btn) => {
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const [, cmd, val] = btn.dataset.fmt.split(':');
          document.execCommand(cmd, false, val || null);
          editor.focus();
          c.body_html = editor.innerHTML;
        });
      });
      win.querySelector(`[data-fmt-link="${c.id}"]`)?.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const url = prompt('Enter URL (https://…):');
        if (url) {
          document.execCommand('createLink', false, url);
          c.body_html = editor.innerHTML;
        }
      });

      // Attachments upload
      win.querySelector(`[data-c-file="${c.id}"]`)?.addEventListener('change', async (e) => {
        for (const file of e.target.files || []) {
          try {
            const res = await api.uploadAttachment(file);
            c.attachments.push(res.attachment);
            toast(`Attached ${file.name}`);
          } catch (err) {
            toast(err.message);
          }
        }
        this.renderComposeDock();
      });

      // Send with 5-second Undo Send window!
      win.querySelector(`[data-c-send="${c.id}"]`)?.addEventListener('click', () => {
        // Flush any unchipped input text
        win.querySelectorAll(`[data-rcpt-input^="${c.id}:"]`).forEach((inp) => {
          const val = inp.value.trim();
          const field = inp.dataset.rcptInput.split(':')[1];
          if (val && val.includes('@') && !c[field].includes(val.toLowerCase())) {
            c[field].push(val.toLowerCase());
          }
        });
        if (!c.to.length && !c.cc.length && !c.bcc.length) {
          toast('Add at least one recipient before sending');
          return;
        }
        const payload = {
          to: [...c.to],
          cc: [...c.cc],
          bcc: [...c.bcc],
          subject: c.subject,
          body_html: c.body_html,
          thread_id: c.thread_id,
          draft_message_id: c.draft_message_id,
          attachment_ids: c.attachments.map((a) => a.id),
        };
        this.closeComposer(c.id);

        let cancelled = false;
        const timer = setTimeout(async () => {
          if (cancelled) return;
          try {
            const res = await api.sendMail(payload);
            await Promise.all([this.refreshCounts(), this.loadMessages()]);
            if (this.mode === 'mail') this.renderStage();
            if (res.external_recipients?.length && res.smtp_status === 'local_mode') {
              toast(`Saved to Sent (${res.external_recipients.length} external — configure SMTP relay in Mail Admin for live delivery)`);
            } else {
              toast('Message sent');
            }
          } catch (err) {
            toast(`Send failed: ${err.message}`);
            this.openComposer(payload);
          }
        }, 4200);

        toast('Sending message…', {
          duration: 4200,
          actionLabel: 'Undo',
          onAction: () => {
            cancelled = true;
            clearTimeout(timer);
            this.openComposer({
              to: payload.to,
              cc: payload.cc,
              bcc: payload.bcc,
              subject: payload.subject,
              quoted: payload.body_html,
              thread_id: payload.thread_id,
            });
            toast('Send cancelled — draft restored');
          },
        });
      });
    }
  }

  scheduleAutosave(c, win) {
    clearTimeout(c.autosaveTimer);
    c.status = 'Saving…';
    const el = win.querySelector(`[data-c-status="${c.id}"]`);
    if (el) el.textContent = c.status;
    c.autosaveTimer = setTimeout(async () => {
      try {
        await this.saveDraftFor(c);
        const s = this.composeDock.querySelector(`[data-c-status="${c.id}"]`);
        if (s) s.textContent = 'Draft saved';
      } catch {}
    }, 1200);
  }

  async saveDraftFor(c) {
    const res = await api.saveDraft({
      to: c.to,
      cc: c.cc,
      bcc: c.bcc,
      subject: c.subject,
      body_html: c.body_html,
      thread_id: c.thread_id,
      draft_message_id: c.draft_message_id,
      attachment_ids: c.attachments.map((a) => a.id),
    });
    c.draft_message_id = res.draft_message_id;
    c.status = 'Draft saved';
  }

  // -------------------------------------------------------------------------
  // Modals: New Label, Settings, Keyboard Shortcuts
  // -------------------------------------------------------------------------

  openNewLabelModal() {
    let pickedColor = LABEL_COLORS[1];
    openModal({
      title: 'Create Label',
      bodyHtml: `
        <div class="field">
          <label>Label Name</label>
          <input class="input" id="lbl-name" placeholder="e.g. Priority Clients" maxlength="32" />
        </div>
        <div class="field">
          <label>Color</label>
          <div class="flex gap-2" id="lbl-colors">
            ${LABEL_COLORS.map((col, i) => `<button type="button" data-col="${col}" style="width:26px;height:26px;border-radius:6px;background:${col};border:2px solid ${i === 1 ? 'var(--ink)' : 'transparent'}"></button>`).join('')}
          </div>
        </div>
      `,
      footerHtml: `<button class="btn btn-secondary" data-close-modal>Cancel</button><button class="btn btn-primary" id="lbl-create">Create</button>`,
      onMount: (el, close) => {
        el.querySelectorAll('[data-col]').forEach((b) =>
          b.addEventListener('click', () => {
            pickedColor = b.dataset.col;
            el.querySelectorAll('[data-col]').forEach((x) => (x.style.borderColor = x === b ? 'var(--ink)' : 'transparent'));
          })
        );
        el.querySelector('#lbl-create')?.addEventListener('click', async () => {
          const name = el.querySelector('#lbl-name').value.trim();
          if (!name) return;
          try {
            await api.createLabel(name, pickedColor);
            await this.refreshCounts();
            close();
            this.renderStage();
            toast(`Label "${name}" created`);
          } catch (err) {
            toast(err.message);
          }
        });
      },
    });
  }

  openSettingsModal(initialTab = 'general') {
    let tab = initialTab;
    const u = this.user;
    const host = this.branding.mail_host || `mail.${this.branding.company_domain}`;

    const renderBody = () => `
      <div class="modal-tabs">
        ${[
          { id: 'general', label: 'General & Theme' },
          { id: 'signature', label: 'Signature' },
          { id: 'automation', label: 'Auto-Reply & Forwarding' },
          { id: 'security', label: 'Password' },
          { id: 'imap', label: 'IMAP / SMTP' },
        ]
          .map((t) => `<button class="modal-tab ${tab === t.id ? 'active' : ''}" data-stab="${t.id}">${t.label}</button>`)
          .join('')}
      </div>
      <div class="modal-body" id="settings-body">
        ${
          tab === 'general'
            ? `
          <div class="field">
            <label>Display Name</label>
            <input class="input" id="st-name" value="${escapeHtml(u.full_name)}" />
          </div>
          <div class="field">
            <label>Theme (switches transparent Nefron Infotech logo automatically)</label>
            <div class="flex gap-2">
              <button class="filter-chip ${this.themePref === 'light' ? 'active' : ''}" data-st-theme="light">${icons.sun()} Light</button>
              <button class="filter-chip ${this.themePref === 'dark' ? 'active' : ''}" data-st-theme="dark">${icons.moon()} Dark</button>
              <button class="filter-chip ${this.themePref === 'system' ? 'active' : ''}" data-st-theme="system">System</button>
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label>Reading Pane</label>
              <select class="select" id="st-split">
                <option value="1" ${this.splitPane ? 'selected' : ''}>Split View (Side-by-side)</option>
                <option value="0" ${!this.splitPane ? 'selected' : ''}>Full-Width List</option>
              </select>
            </div>
            <div class="field">
              <label>List Density</label>
              <select class="select" id="st-density">
                <option value="comfortable" ${this.density === 'comfortable' ? 'selected' : ''}>Comfortable</option>
                <option value="compact" ${this.density === 'compact' ? 'selected' : ''}>Compact</option>
              </select>
            </div>
          </div>`
            : tab === 'signature'
            ? `
          <div class="field">
            <label>Email Signature (HTML supported)</label>
            <textarea class="textarea mono" style="min-height:140px;font-size:12.5px" id="st-sig">${escapeHtml(u.signature_html || '')}</textarea>
            <span class="field-hint">Appended automatically when composing new emails or replying.</span>
          </div>`
            : tab === 'automation'
            ? `
          <label class="flex items-center gap-2" style="font-weight:600;color:var(--ink);cursor:pointer">
            <input type="checkbox" class="checkbox" id="st-ar-on" ${u.auto_reply_enabled ? 'checked' : ''} />
            Enable Vacation / Auto-Reply Responder
          </label>
          <div class="field">
            <label>Auto-Reply Subject</label>
            <input class="input" id="st-ar-subj" value="${escapeHtml(u.auto_reply_subject || '')}" placeholder="Out of office" />
          </div>
          <div class="field">
            <label>Auto-Reply Message</label>
            <textarea class="textarea" id="st-ar-body" placeholder="Thank you for reaching out. I am currently away and will reply soon.">${escapeHtml(u.auto_reply_body || '')}</textarea>
          </div>
          <div style="border-top:1px solid var(--border-soft);padding-top:12px">
            <div class="field">
              <label>Forward Incoming Mail To</label>
              <input class="input mono" id="st-fwd" value="${escapeHtml(u.forward_to || '')}" placeholder="name@002.${escapeHtml(this.branding.company_domain)}" />
            </div>
            <label class="flex items-center gap-2" style="margin-top:8px;font-size:13px;cursor:pointer">
              <input type="checkbox" class="checkbox" id="st-fwd-keep" ${u.forward_keep_copy ? 'checked' : ''} />
              Keep a copy in my Nef-mail inbox
            </label>
          </div>`
            : tab === 'security'
            ? `
          <div class="field">
            <label>Current Password</label>
            <input class="input" type="password" id="st-cur-pw" />
          </div>
          <div class="field">
            <label>New Password</label>
            <input class="input" type="password" id="st-new-pw" placeholder="Minimum 6 characters" />
          </div>
          <button class="btn btn-primary" id="st-pw-save" style="align-self:flex-start">Update Password</button>`
            : `
          <p class="muted" style="font-size:13px">Connect <strong class="mono">${escapeHtml(u.email)}</strong> to any external mail client:</p>
          <div>
            <div class="config-kv"><span class="muted">IMAP Host</span><span class="mono">${escapeHtml(host)} : 993 (SSL)</span><button class="btn btn-secondary btn-sm" data-copy-imap="${escapeHtml(host)}">Copy</button></div>
            <div class="config-kv"><span class="muted">SMTP Host</span><span class="mono">${escapeHtml(host)} : 465 (SSL) / 587 (TLS)</span><button class="btn btn-secondary btn-sm" data-copy-imap="${escapeHtml(host)}">Copy</button></div>
            <div class="config-kv"><span class="muted">POP3 Host</span><span class="mono">${escapeHtml(host)} : 995 (SSL)</span><button class="btn btn-secondary btn-sm" data-copy-imap="${escapeHtml(host)}">Copy</button></div>
            <div class="config-kv"><span class="muted">Username</span><span class="mono">${escapeHtml(u.email)}</span><button class="btn btn-secondary btn-sm" data-copy-imap="${escapeHtml(u.email)}">Copy</button></div>
          </div>`
        }
      </div>
    `;

    openModal({
      title: 'Mailbox Settings',
      wide: true,
      bodyHtml: `<div id="st-wrap" style="margin:-20px -22px">${renderBody()}</div>`,
      footerHtml: `<button class="btn btn-secondary" data-close-modal>Close</button><button class="btn btn-primary" id="st-save">Save Preferences</button>`,
      onMount: (el, close) => {
        const wire = () => {
          el.querySelectorAll('[data-stab]').forEach((b) =>
            b.addEventListener('click', () => {
              tab = b.dataset.stab;
              el.querySelector('#st-wrap').innerHTML = renderBody();
              wire();
            })
          );
          el.querySelectorAll('[data-st-theme]').forEach((b) =>
            b.addEventListener('click', () => {
              this.applyTheme(b.dataset.stTheme);
              this.updateThemeIcons();
              el.querySelectorAll('[data-st-theme]').forEach((x) => x.classList.toggle('active', x === b));
            })
          );
          el.querySelectorAll('[data-copy-imap]').forEach((b) =>
            b.addEventListener('click', () => copyText(b.dataset.copyImap))
          );
          el.querySelector('#st-pw-save')?.addEventListener('click', async () => {
            const cur = el.querySelector('#st-cur-pw').value;
            const nw = el.querySelector('#st-new-pw').value;
            try {
              await api.changePassword(cur, nw);
              toast('Password updated');
              el.querySelector('#st-cur-pw').value = '';
              el.querySelector('#st-new-pw').value = '';
            } catch (err) {
              toast(err.message);
            }
          });
        };
        wire();

        el.querySelector('#st-save')?.addEventListener('click', async () => {
          const patch = { theme_pref: this.themePref };
          const nameEl = el.querySelector('#st-name');
          if (nameEl) patch.full_name = nameEl.value;
          const splitEl = el.querySelector('#st-split');
          if (splitEl) patch.split_pane = splitEl.value === '1';
          const densEl = el.querySelector('#st-density');
          if (densEl) patch.density_pref = densEl.value;
          const sigEl = el.querySelector('#st-sig');
          if (sigEl) patch.signature_html = sigEl.value;
          const arOn = el.querySelector('#st-ar-on');
          if (arOn) patch.auto_reply_enabled = arOn.checked;
          const arSubj = el.querySelector('#st-ar-subj');
          if (arSubj) patch.auto_reply_subject = arSubj.value;
          const arBody = el.querySelector('#st-ar-body');
          if (arBody) patch.auto_reply_body = arBody.value;
          const fwd = el.querySelector('#st-fwd');
          if (fwd) patch.forward_to = fwd.value;
          const fwdKeep = el.querySelector('#st-fwd-keep');
          if (fwdKeep) patch.forward_keep_copy = fwdKeep.checked;
          try {
            const res = await api.updatePrefs(patch);
            this.user = res.user;
            this.splitPane = this.user.split_pane !== false;
            this.density = this.user.density_pref || 'comfortable';
            close();
            this.renderShell();
            toast('Preferences saved');
          } catch (err) {
            toast(err.message);
          }
        });
      },
    });
  }

  openShortcutsModal() {
    openModal({
      title: 'Keyboard Shortcuts',
      bodyHtml: `
        <div class="kbd-grid">
          <div class="kbd-row"><span>Compose new mail</span><span class="kbd">c</span></div>
          <div class="kbd-row"><span>Focus search</span><span class="kbd">/</span></div>
          <div class="kbd-row"><span>Next message</span><span class="kbd">j</span></div>
          <div class="kbd-row"><span>Previous message</span><span class="kbd">k</span></div>
          <div class="kbd-row"><span>Archive message</span><span class="kbd">e</span></div>
          <div class="kbd-row"><span>Star / unstar</span><span class="kbd">s</span></div>
          <div class="kbd-row"><span>Mark unread</span><span class="kbd">u</span></div>
          <div class="kbd-row"><span>Delete to Trash</span><span class="kbd">#</span></div>
          <div class="kbd-row"><span>Reply</span><span class="kbd">r</span></div>
          <div class="kbd-row"><span>Close / dismiss</span><span class="kbd">Esc</span></div>
        </div>
      `,
    });
  }

  handleShortcut(e) {
    if (!this.user || this.mode !== 'mail') return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === 'c') {
      e.preventDefault();
      this.openComposer();
    } else if (e.key === '/') {
      e.preventDefault();
      this.root.querySelector('#global-search')?.focus();
    } else if (e.key === '?') {
      e.preventDefault();
      this.openShortcutsModal();
    } else if (e.key === 'j' || e.key === 'k') {
      if (!this.messages.length) return;
      const curIdx = this.messages.findIndex((m) => m.id === this.activeMessageId);
      const nextIdx =
        e.key === 'j'
          ? Math.min(this.messages.length - 1, curIdx + 1)
          : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
      this.openMessage(this.messages[nextIdx].id);
    } else if (e.key === 'e' && this.activeMessageId) {
      this.runBulkAction([this.activeMessageId], 'archive');
    } else if (e.key === '#' && this.activeMessageId) {
      this.runBulkAction([this.activeMessageId], 'trash');
    } else if (e.key === 'u' && this.activeMessageId) {
      this.runBulkAction([this.activeMessageId], 'unread');
    } else if (e.key === 's' && this.activeMessageId) {
      const m = this.messages.find((x) => x.id === this.activeMessageId);
      if (m) this.runBulkAction([m.id], m.is_starred ? 'unstar' : 'star', { silent: true });
    } else if (e.key === 'r' && this.activeThread?.length) {
      this.root.querySelector('#btn-reply')?.click();
    }
  }
}

const app = new NefMailApp();
app.init();
