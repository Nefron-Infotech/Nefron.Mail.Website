// Company Mail Admin Console for Nefron Infotech
import { api } from './api.js?v=2';
import { icons } from './icons.js?v=2';
import {
  copyText,
  escapeHtml,
  formatBytes,
  formatTimeFull,
  generatePassword,
  initials,
  openModal,
  toast,
} from './ui.js?v=2';

const sections = [
  { id: 'overview', label: 'Overview', icon: 'barChart' },
  { id: 'mailboxes', label: 'Mailboxes', icon: 'users' },
  { id: 'aliases', label: 'Aliases', icon: 'gitBranch' },
  { id: 'domain', label: 'Domain & DNS', icon: 'globe' },
  { id: 'smtp', label: 'SMTP', icon: 'server' },
];

export class AdminConsole {
  constructor(app) {
    this.app = app;
    this.section = 'mailboxes';
    this.overview = null;
    this.mailboxes = [];
    this.aliases = [];
    this.settings = null;
    this.dnsRecords = [];
    this.search = '';
    this.root = null;
  }

  async loadAll() {
    const [ov, mbs, als, st] = await Promise.all([
      api.adminOverview(),
      api.adminMailboxes(),
      api.adminAliases(),
      api.adminSettings(),
    ]);
    this.overview = ov;
    this.mailboxes = mbs.mailboxes;
    this.aliases = als.aliases;
    this.settings = st.settings;
    this.dnsRecords = st.dns_records;
  }

  async mount(container) {
    this.root = container;
    container.innerHTML = `<div class="admin-shell"><div class="admin-nav"></div><div class="admin-content"><div class="admin-inner"><p class="muted">Loading Mail Admin Console…</p></div></div></div>`;
    try {
      await this.loadAll();
      this.render();
    } catch (err) {
      container.innerHTML = `<div class="empty-state"><h3>Unable to load Admin Console</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  setSection(id) {
    this.section = id;
    this.render();
  }

  render() {
    if (!this.root) return;
    const navHtml = `
      <div class="admin-nav-eyebrow">Admin</div>
      ${sections
        .map(
          (s) => `
        <button class="nav-item ${this.section === s.id ? 'active' : ''}" data-admin-sec="${s.id}">
          ${icons[s.icon]()}
          <span class="nav-label">${escapeHtml(s.label)}</span>
          ${s.id === 'mailboxes' ? `<span class="nav-count">${this.mailboxes.length}</span>` : ''}
          ${s.id === 'aliases' ? `<span class="nav-count">${this.aliases.length}</span>` : ''}
        </button>`
        )
        .join('')}
    `;

    let body = '';
    if (this.section === 'overview') body = this.renderOverview();
    else if (this.section === 'mailboxes') body = this.renderMailboxes();
    else if (this.section === 'aliases') body = this.renderAliases();
    else if (this.section === 'domain') body = this.renderDomain();
    else if (this.section === 'smtp') body = this.renderSmtp();
    else if (this.section === 'audit') body = this.renderAudit();

    this.root.innerHTML = `
      <div class="admin-shell">
        <aside class="admin-nav">${navHtml}</aside>
        <main class="admin-content"><div class="admin-inner">${body}</div></main>
      </div>
    `;
    this.bindEvents();
  }

  renderOverview() {
    const st = this.overview?.stats || {};
    const domain = this.settings?.company_domain || 'nefmail';
    const quotaBytes = (st.total_quota_mb || 1) * 1024 * 1024;
    const pct = Math.min(100, ((st.used_bytes || 0) / quotaBytes) * 100);

    return `
      <div class="admin-header">
        <div>
          <h1>Overview</h1>
          <p class="mono">name@&lt;emp-no&gt;.${escapeHtml(domain)}</p>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-primary" data-create-mailbox>${icons.plus()} Add Person</button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Active Mailboxes</div>
          <div class="kpi-value">${st.active_mailboxes || 0}</div>
          <div class="kpi-sub">${st.suspended_mailboxes || 0} suspended · ${st.total_mailboxes || 0} total</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Messages Today</div>
          <div class="kpi-value">${st.messages_today || 0}</div>
          <div class="kpi-sub">${st.total_messages || 0} total messages stored</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Company Aliases</div>
          <div class="kpi-value">${st.total_aliases || 0}</div>
          <div class="kpi-sub">Shared desks &amp; groups</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Storage Allocated</div>
          <div class="kpi-value">${formatBytes(st.used_bytes || 0)}</div>
          <div class="kpi-sub">of ${((st.total_quota_mb || 0) / 1024).toFixed(0)} GB pool (${pct.toFixed(2)}%)</div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-head">
          <h3>Company Mailboxes Snapshot</h3>
          <button class="btn btn-ghost btn-sm" data-admin-sec="mailboxes">Manage all</button>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Mailbox</th><th>Role</th><th>Department</th><th>Messages</th><th>Storage Used</th><th>Status</th></tr></thead>
            <tbody>
              ${this.mailboxes
                .map((m) => {
                  const p = Math.min(100, (m.used_bytes / Math.max(1, m.quota_bytes)) * 100);
                  return `<tr>
                    <td>
                      <div class="flex items-center gap-2">
                        <div class="avatar sm" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(initials(m.full_name))}</div>
                        <div>
                          <div style="font-weight:600;color:var(--ink)">${escapeHtml(m.full_name)}</div>
                          <div class="mono muted" style="font-size:11.5px">${escapeHtml(m.email)}</div>
                        </div>
                      </div>
                    </td>
                    <td><span class="badge ${m.role === 'admin' ? 'badge-navy' : 'badge-neutral'}">${m.role}</span></td>
                    <td>${escapeHtml(m.department)}</td>
                    <td class="mono">${m.message_count ?? 0}</td>
                    <td>
                      <div class="mini-quota">
                        <div style="font-size:11.5px" class="muted">${formatBytes(m.used_bytes)} / ${(m.quota_mb / 1024).toFixed(0)} GB</div>
                        <div class="quota-bar"><div class="quota-fill" style="width:${Math.max(2, p)}%"></div></div>
                      </div>
                    </td>
                    <td><span class="badge ${m.status === 'active' ? 'badge-success' : 'badge-danger'}">${m.status}</span></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-head">
          <h3>Recent Activity</h3>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Time</th><th>Admin</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
            <tbody>
              ${(this.overview?.audit_logs || []).length
                ? (this.overview?.audit_logs || [])
                    .slice(0, 6)
                    .map(
                      (l) => `<tr>
                        <td class="muted" style="white-space:nowrap;font-size:12px">${escapeHtml(formatTimeFull(l.created_at))}</td>
                        <td class="mono" style="font-size:12px">${escapeHtml(l.actor_email)}</td>
                        <td><span class="badge badge-neutral mono">${escapeHtml(l.action)}</span></td>
                        <td class="mono" style="font-size:12px">${escapeHtml(l.target)}</td>
                        <td class="muted">${escapeHtml(l.details)}</td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="5" class="muted" style="text-align:center;padding:24px">No activity yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  renderMailboxes() {
    const q = this.search.trim().toLowerCase();
    const list = this.mailboxes.filter(
      (m) =>
        !q ||
        m.email.toLowerCase().includes(q) ||
        m.full_name.toLowerCase().includes(q) ||
        m.department.toLowerCase().includes(q)
    );
    const domain = this.settings?.company_domain || 'nefmail';

    return `
      <div class="admin-header">
        <div>
          <h1>Mailboxes</h1>
          <p>Format: <span class="mono">name@&lt;emp-no&gt;.${escapeHtml(domain)}</span></p>
        </div>
        <button class="btn btn-primary" data-create-mailbox>${icons.plus()} Add Person</button>
      </div>

      <div class="panel-card">
        <div class="panel-card-head">
          <div class="flex items-center gap-3" style="flex:1;max-width:340px">
            <input type="search" class="input" style="height:34px" placeholder="Filter mailboxes by name, email, department…" value="${escapeHtml(this.search)}" data-admin-search />
          </div>
          <span class="muted" style="font-size:12.5px">${list.length} of ${this.mailboxes.length} mailboxes</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Email Account</th>
                <th>Emp #</th>
                <th>Role &amp; Dept</th>
                <th>Storage Quota</th>
                <th>Features</th>
                <th>Status</th>
                <th style="text-align:right">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${list
                .map((m) => {
                  const pct = Math.min(100, (m.used_bytes / Math.max(1, m.quota_bytes)) * 100);
                  const isSelf = m.id === this.app.user.id;
                  return `<tr>
                    <td>
                      <div class="flex items-center gap-2">
                        <div class="avatar sm" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(initials(m.full_name))}</div>
                        <div>
                          <div style="font-weight:600;color:var(--ink)">${escapeHtml(m.full_name)} ${isSelf ? '<span class="muted" style="font-weight:400;font-size:11.5px">(You)</span>' : ''}</div>
                          <div class="flex items-center gap-1">
                            <span class="mono muted" style="font-size:11.5px">${escapeHtml(m.email)}</span>
                            <button class="icon-btn sm" style="width:20px;height:20px" title="Copy email" data-copy="${escapeHtml(m.email)}">${icons.copy()}</button>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td><span class="badge badge-neutral mono">#${escapeHtml(m.employee_no || '—')}</span></td>
                    <td>
                      <span class="badge ${m.role === 'admin' ? 'badge-navy' : 'badge-neutral'}">${m.role}</span>
                      <div class="muted" style="font-size:11.5px;margin-top:3px">${escapeHtml(m.department)}</div>
                    </td>
                    <td>
                      <div class="mini-quota">
                        <div style="font-size:12px;color:var(--ink)">${formatBytes(m.used_bytes)} <span class="muted">/ ${(m.quota_mb / 1024).toFixed(0)} GB</span></div>
                        <div class="quota-bar"><div class="quota-fill" style="width:${Math.max(2, pct)}%"></div></div>
                      </div>
                    </td>
                    <td>
                      <div class="flex gap-1" style="flex-wrap:wrap">
                        ${m.forward_to ? `<span class="badge badge-neutral" title="Forwards to ${escapeHtml(m.forward_to)}">Fwd</span>` : ''}
                        ${m.auto_reply_enabled ? `<span class="badge badge-warning">Auto-reply</span>` : ''}
                        ${!m.forward_to && !m.auto_reply_enabled ? `<span class="subtle" style="font-size:12px">Standard</span>` : ''}
                      </div>
                    </td>
                    <td><span class="badge ${m.status === 'active' ? 'badge-success' : 'badge-danger'}">${m.status}</span></td>
                    <td style="text-align:right;white-space:nowrap">
                      <button class="icon-btn sm" title="Edit mailbox / quota / password" data-edit-mailbox="${m.id}">${icons.edit()}</button>
                      ${
                        !isSelf
                          ? `<button class="icon-btn sm" title="${m.status === 'active' ? 'Suspend' : 'Activate'} mailbox" data-toggle-mailbox="${m.id}">${m.status === 'active' ? icons.pause() : icons.play()}</button>
                             <button class="icon-btn sm" title="Delete mailbox" style="color:var(--danger)" data-delete-mailbox="${m.id}">${icons.trash()}</button>`
                          : ''
                      }
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  renderAliases() {
    const domain = this.settings?.company_domain || 'nefmail';
    return `
      <div class="admin-header">
        <div>
          <h1>Aliases</h1>
          <p>Shared <span class="mono">name@000.${escapeHtml(domain)}</span> addresses.</p>
        </div>
        <button class="btn btn-primary" data-create-alias>${icons.plus()} Add Alias</button>
      </div>

      <div class="panel-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr><th>Alias Address</th><th>Delivers To</th><th>Description</th><th>Status</th><th style="text-align:right">Actions</th></tr>
            </thead>
            <tbody>
              ${this.aliases.length
                ? this.aliases
                    .map(
                      (a) => `<tr>
                        <td class="mono" style="font-weight:600;color:var(--ink)">${escapeHtml(a.address)}</td>
                        <td>
                          <div class="flex gap-1" style="flex-wrap:wrap">
                            ${a.targets.map((t) => `<span class="badge mono">${escapeHtml(t)}</span>`).join('')}
                          </div>
                        </td>
                        <td class="muted">${escapeHtml(a.description || '—')}</td>
                        <td><span class="badge ${a.enabled ? 'badge-success' : 'badge-neutral'}">${a.enabled ? 'Active' : 'Paused'}</span></td>
                        <td style="text-align:right">
                          <button class="icon-btn sm" title="Delete alias" style="color:var(--danger)" data-delete-alias="${a.id}">${icons.trash()}</button>
                        </td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="5" style="text-align:center;padding:36px 20px">
                    <div class="muted" style="margin-bottom:12px">No aliases added yet.</div>
                    <button class="btn btn-secondary btn-sm" data-create-alias>${icons.plus()} Add Alias</button>
                  </td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  renderDomain() {
    const s = this.settings || {};
    return `
      <div class="admin-header">
        <div>
          <h1>Domain &amp; DNS</h1>
          <p>Locked to your company domain.</p>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-head">
          <h3>Company Identity &amp; Domain Lock</h3>
          <span class="badge badge-success">${icons.lock()} Company-Only Mode</span>
        </div>
        <form class="panel-card-body" id="admin-domain-form">
          <div class="form-grid-2">
            <div class="field">
              <label>Company Name</label>
              <input class="input" name="company_name" value="${escapeHtml(s.company_name || 'Nefron Infotech')}" />
            </div>
            <div class="field">
              <label>Mail Service Name</label>
              <input class="input" name="service_name" value="${escapeHtml(s.service_name || 'Nef-mail')}" />
            </div>
            <div class="field">
              <label>Locked Company Domain</label>
              <input class="input mono" name="company_domain" value="${escapeHtml(s.company_domain || 'nefmail')}" />
              <span class="field-hint">Accounts use the format name@&lt;emp-no&gt;.${escapeHtml(s.company_domain || 'nefmail')}.</span>
            </div>
            <div class="field">
              <label>Mail Server Hostname</label>
              <input class="input mono" name="mail_host" value="${escapeHtml(s.mail_host || 'mail.nefmail')}" />
            </div>
            <div class="field">
              <label>Default Mailbox Quota (GB)</label>
              <input class="input" type="number" min="1" max="500" name="default_quota_gb" value="${Math.round((s.default_quota_mb || 10240) / 1024)}" />
            </div>
            <div class="field">
              <label>Max Attachment Size (MB)</label>
              <input class="input" type="number" min="1" max="100" name="max_attachment_mb" value="${s.max_attachment_mb || 25}" />
            </div>
          </div>
          <div class="flex justify-between items-center" style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border-soft)">
            <span class="muted" style="font-size:12.5px">Changing the domain updates DNS templates &amp; new mailbox suffixes.</span>
            <button type="submit" class="btn btn-primary">Save Domain Settings</button>
          </div>
        </form>
      </div>

      <div class="panel-card">
        <div class="panel-card-head">
          <h3>DNS Records</h3>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Type</th><th>Host / Name</th><th>Priority</th><th>Value</th><th>Purpose</th><th></th></tr></thead>
            <tbody>
              ${this.dnsRecords
                .map(
                  (r) => `<tr>
                    <td><span class="badge badge-navy mono">${escapeHtml(r.type)}</span></td>
                    <td class="mono" style="font-size:12px">${escapeHtml(r.host)}</td>
                    <td class="mono muted">${escapeHtml(r.priority)}</td>
                    <td><span class="dns-code">${escapeHtml(r.value)}</span></td>
                    <td class="muted" style="font-size:12px;max-width:220px">${escapeHtml(r.purpose)}</td>
                    <td style="text-align:right">
                      <button class="btn btn-secondary btn-sm" data-copy="${escapeHtml(r.value)}">${icons.copy()} Copy</button>
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  renderSmtp() {
    const s = this.settings || {};
    return `
      <div class="admin-header">
        <div>
          <h1>SMTP</h1>
          <p>Outbound relay settings.</p>
        </div>
        <span class="badge ${s.smtp_relay_enabled ? 'badge-success' : 'badge-neutral'}">
          ${s.smtp_relay_enabled ? 'Relay Active' : 'Internal Only'}
        </span>
      </div>

      <div class="panel-card">
        <form class="panel-card-body" id="admin-smtp-form">
          <label class="flex items-center gap-2" style="margin-bottom:18px;font-weight:600;color:var(--ink);cursor:pointer">
            <input type="checkbox" class="checkbox" name="smtp_relay_enabled" ${s.smtp_relay_enabled ? 'checked' : ''} />
            Enable External SMTP Relay for outside recipients
          </label>
          <div class="form-grid-2">
            <div class="field">
              <label>SMTP Host</label>
              <input class="input mono" name="smtp_host" placeholder="smtp.example.com" value="${escapeHtml(s.smtp_host || '')}" />
            </div>
            <div class="field">
              <label>SMTP Port</label>
              <input class="input mono" type="number" name="smtp_port" value="${s.smtp_port || 587}" />
            </div>
            <div class="field">
              <label>SMTP Username</label>
              <input class="input mono" name="smtp_username" placeholder="SMTP username or API key" value="${escapeHtml(s.smtp_username || '')}" />
            </div>
            <div class="field">
              <label>SMTP Password ${s.smtp_password_set ? '<span class="badge badge-success" style="margin-left:6px">Saved</span>' : ''}</label>
              <input class="input mono" type="password" name="smtp_password" placeholder="${s.smtp_password_set ? 'Leave blank to keep existing password' : 'Enter SMTP password / API key'}" />
            </div>
          </div>
          <label class="flex items-center gap-2" style="margin-top:14px;font-size:13px;color:var(--ink-body);cursor:pointer">
            <input type="checkbox" class="checkbox" name="smtp_use_tls" ${s.smtp_use_tls !== false ? 'checked' : ''} />
            Use STARTTLS encryption (recommended for port 587)
          </label>
          <div class="flex justify-between items-center" style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border-soft)">
            <span class="muted" style="font-size:12.5px">Internal company emails always deliver instantaneously without SMTP overhead.</span>
            <button type="submit" class="btn btn-primary">Save Delivery Settings</button>
          </div>
        </form>
      </div>

      <div class="panel-card">
        <div class="panel-card-head"><h3>Client Setup (IMAP / SMTP / POP3)</h3></div>
        <div class="panel-card-body">
          <div class="config-kv"><span class="muted">Incoming IMAP Server</span><span class="mono">${escapeHtml(s.mail_host || 'mail.nefmail')} · Port 993 (SSL/TLS)</span><button class="btn btn-secondary btn-sm" data-copy="${escapeHtml(s.mail_host || 'mail.nefmail')}">Copy</button></div>
          <div class="config-kv"><span class="muted">Outgoing SMTP Server</span><span class="mono">${escapeHtml(s.mail_host || 'mail.nefmail')} · Port 465 (SSL) / 587 (STARTTLS)</span><button class="btn btn-secondary btn-sm" data-copy="${escapeHtml(s.mail_host || 'mail.nefmail')}">Copy</button></div>
          <div class="config-kv"><span class="muted">Incoming POP3 Server</span><span class="mono">${escapeHtml(s.mail_host || 'mail.nefmail')} · Port 995 (SSL/TLS)</span><button class="btn btn-secondary btn-sm" data-copy="${escapeHtml(s.mail_host || 'mail.nefmail')}">Copy</button></div>
          <div class="config-kv"><span class="muted">Username Format</span><span class="mono">name@&lt;emp-no&gt;.${escapeHtml(s.company_domain || 'nefmail')}</span><span></span></div>
        </div>
      </div>
    `;
  }

  renderAudit() {
    const logs = this.overview?.audit_logs || [];
    return `
      <div class="admin-header">
        <div>
          <h1>Admin Audit Logs</h1>
          <p>Traceable history of mailbox provisioning, permission updates, aliases, and domain changes.</p>
        </div>
        <button class="btn btn-secondary" data-refresh-admin>${icons.refresh()} Refresh</button>
      </div>
      <div class="panel-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
            <tbody>
              ${logs
                .map(
                  (l) => `<tr>
                    <td class="muted" style="white-space:nowrap;font-size:12px">${escapeHtml(formatTimeFull(l.created_at))}</td>
                    <td class="mono" style="font-size:12px">${escapeHtml(l.actor_email)}</td>
                    <td><span class="badge badge-neutral mono">${escapeHtml(l.action)}</span></td>
                    <td class="mono" style="font-size:12px">${escapeHtml(l.target)}</td>
                    <td class="muted">${escapeHtml(l.details)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  bindEvents() {
    const r = this.root;
    r.querySelectorAll('[data-admin-sec]').forEach((el) => {
      el.addEventListener('click', () => this.setSection(el.dataset.adminSec));
    });
    r.querySelectorAll('[data-copy]').forEach((el) => {
      el.addEventListener('click', () => copyText(el.dataset.copy));
    });
    const searchInput = r.querySelector('[data-admin-search]');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.search = e.target.value;
        const pos = e.target.selectionStart;
        this.render();
        const fresh = this.root.querySelector('[data-admin-search]');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      });
    }
    r.querySelector('[data-refresh-admin]')?.addEventListener('click', async () => {
      await this.loadAll();
      this.render();
      toast('Admin data refreshed');
    });
    r.querySelectorAll('[data-create-mailbox]').forEach((b) =>
      b.addEventListener('click', () => this.openCreateMailboxModal())
    );
    r.querySelectorAll('[data-edit-mailbox]').forEach((b) =>
      b.addEventListener('click', () => this.openEditMailboxModal(Number(b.dataset.editMailbox)))
    );
    r.querySelectorAll('[data-toggle-mailbox]').forEach((b) =>
      b.addEventListener('click', () => this.toggleMailboxStatus(Number(b.dataset.toggleMailbox)))
    );
    r.querySelectorAll('[data-delete-mailbox]').forEach((b) =>
      b.addEventListener('click', () => this.deleteMailbox(Number(b.dataset.deleteMailbox)))
    );
    r.querySelectorAll('[data-create-alias]').forEach((b) =>
      b.addEventListener('click', () => this.openCreateAliasModal())
    );
    r.querySelectorAll('[data-delete-alias]').forEach((b) =>
      b.addEventListener('click', () => this.deleteAlias(Number(b.dataset.deleteAlias)))
    );

    r.querySelector('#admin-domain-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api.adminUpdateSettings({
          company_name: fd.get('company_name'),
          service_name: fd.get('service_name'),
          company_domain: fd.get('company_domain'),
          mail_host: fd.get('mail_host'),
          default_quota_mb: Number(fd.get('default_quota_gb')) * 1024,
          max_attachment_mb: Number(fd.get('max_attachment_mb')),
        });
        this.settings = res.settings;
        this.dnsRecords = res.dns_records;
        this.app.branding.company_name = res.settings.company_name;
        this.app.branding.service_name = res.settings.service_name;
        this.app.branding.company_domain = res.settings.company_domain;
        this.app.branding.mail_host = res.settings.mail_host;
        toast('Domain settings updated');
        this.render();
      } catch (err) {
        toast(err.message);
      }
    });

    r.querySelector('#admin-smtp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api.adminUpdateSettings({
          smtp_relay_enabled: fd.get('smtp_relay_enabled') === 'on',
          smtp_host: fd.get('smtp_host'),
          smtp_port: Number(fd.get('smtp_port') || 587),
          smtp_username: fd.get('smtp_username'),
          smtp_password: fd.get('smtp_password') || undefined,
          smtp_use_tls: fd.get('smtp_use_tls') === 'on',
        });
        this.settings = res.settings;
        this.app.branding.smtp_relay_enabled = res.settings.smtp_relay_enabled;
        toast('SMTP delivery settings saved');
        this.render();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  openCreateMailboxModal() {
    const domain = this.settings?.company_domain || 'nefmail';
    const defQuota = Math.round((this.settings?.default_quota_mb || 10240) / 1024);
    const existingCount = this.mailboxes.length || this.app.directory.filter((d) => d.kind === 'mailbox').length || 1;
    const nextNum = String(existingCount + 1).padStart(3, '0');
    openModal({
      title: 'Add Person',
      bodyHtml: `
        <form id="new-mb-form" class="auth-form">
          <div class="field">
            <label>Full Name</label>
            <input class="input" name="full_name" required placeholder="e.g. Nikhil S." />
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label>Username</label>
              <input class="input mono" name="username" id="new-mb-user" required placeholder="nikhil" autocomplete="off" />
            </div>
            <div class="field">
              <label>Employee Number</label>
              <input class="input mono" name="employee_no" id="new-mb-emp" required value="${nextNum}" placeholder="007" autocomplete="off" />
            </div>
          </div>
          <div class="field">
            <span class="field-hint">Address preview: <strong class="mono" id="new-mb-preview" style="color:var(--accent)">name@${nextNum}.${escapeHtml(domain)}</strong></span>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label>Department</label>
              <input class="input" name="department" placeholder="Engineering" value="Engineering" />
            </div>
            <div class="field">
              <label>Role</label>
              <select class="select" name="role">
                <option value="member">Team Member</option>
                <option value="admin">Mail Admin</option>
              </select>
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label>Storage Quota (GB)</label>
              <input class="input" type="number" min="1" max="200" name="quota_gb" value="${defQuota}" />
            </div>
            <div class="field">
              <label>Initial Password</label>
              <div class="flex gap-1">
                <input class="input mono" name="password" id="new-mb-pw" required value="${generatePassword(12)}" />
                <button type="button" class="btn btn-secondary btn-sm" style="height:38px" id="gen-pw-btn" title="Generate password">${icons.key()}</button>
              </div>
            </div>
          </div>
          <div id="new-mb-err" class="auth-error"></div>
        </form>
      `,
      footerHtml: `
        <button class="btn btn-secondary" data-close-modal>Cancel</button>
        <button class="btn btn-primary" id="new-mb-submit">Add Person</button>
      `,
      onMount: (el, close) => {
        const uInp = el.querySelector('#new-mb-user');
        const eInp = el.querySelector('#new-mb-emp');
        const prev = el.querySelector('#new-mb-preview');
        const syncPrev = () => {
          const u = (uInp.value || 'name').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'name';
          const emp = (eInp.value || '000').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || '000';
          prev.textContent = `${u}@${emp}.${domain}`;
        };
        uInp?.addEventListener('input', syncPrev);
        eInp?.addEventListener('input', syncPrev);

        el.querySelector('#gen-pw-btn')?.addEventListener('click', () => {
          const pw = generatePassword(14);
          el.querySelector('#new-mb-pw').value = pw;
          copyText(pw, 'Generated password copied');
        });
        el.querySelector('#new-mb-submit')?.addEventListener('click', async () => {
          const form = el.querySelector('#new-mb-form');
          const fd = new FormData(form);
          const errBox = el.querySelector('#new-mb-err');
          errBox.classList.remove('show');
          try {
            const res = await api.adminCreateMailbox({
              full_name: fd.get('full_name'),
              username: fd.get('username'),
              employee_no: fd.get('employee_no'),
              department: fd.get('department'),
              role: fd.get('role'),
              quota_mb: Number(fd.get('quota_gb') || 10) * 1024,
              password: fd.get('password'),
            });
            await this.loadAll();
            await this.app.refreshDirectory();
            close();
            if (this.app.mode === 'admin') this.render();
            toast(`Added ${res.mailbox.email}`);
          } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.add('show');
          }
        });
      },
    });
  }

  openEditMailboxModal(id) {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return;
    openModal({
      title: `Manage ${m.email}`,
      bodyHtml: `
        <form id="edit-mb-form" class="auth-form">
          <div class="form-grid-2">
            <div class="field">
              <label>Full Name</label>
              <input class="input" name="full_name" value="${escapeHtml(m.full_name)}" required />
            </div>
            <div class="field">
              <label>Department</label>
              <input class="input" name="department" value="${escapeHtml(m.department)}" />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label>Role</label>
              <select class="select" name="role">
                <option value="member" ${m.role === 'member' ? 'selected' : ''}>Team Member</option>
                <option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Mail Admin</option>
              </select>
            </div>
            <div class="field">
              <label>Storage Quota (GB)</label>
              <input class="input" type="number" min="1" max="500" name="quota_gb" value="${Math.round(m.quota_mb / 1024)}" />
            </div>
          </div>
          <div class="field">
            <label>Forward Incoming Mail To (optional)</label>
            <input class="input mono" name="forward_to" placeholder="name@002.nefmail" value="${escapeHtml(m.forward_to || '')}" />
          </div>
          <div class="field">
            <label>Reset Password (leave blank to keep current)</label>
            <div class="flex gap-1">
              <input class="input mono" name="new_password" id="edit-mb-pw" placeholder="Minimum 6 characters" />
              <button type="button" class="btn btn-secondary btn-sm" style="height:38px" id="edit-gen-pw">${icons.key()}</button>
            </div>
          </div>
        </form>
      `,
      footerHtml: `
        <button class="btn btn-secondary" data-close-modal>Cancel</button>
        <button class="btn btn-primary" id="edit-mb-save">Save Changes</button>
      `,
      onMount: (el, close) => {
        el.querySelector('#edit-gen-pw')?.addEventListener('click', () => {
          const pw = generatePassword(14);
          el.querySelector('#edit-mb-pw').value = pw;
          copyText(pw, 'New password copied');
        });
        el.querySelector('#edit-mb-save')?.addEventListener('click', async () => {
          const fd = new FormData(el.querySelector('#edit-mb-form'));
          try {
            await api.adminUpdateMailbox(m.id, {
              full_name: fd.get('full_name'),
              department: fd.get('department'),
              role: fd.get('role'),
              quota_mb: Number(fd.get('quota_gb')) * 1024,
              forward_to: fd.get('forward_to'),
              new_password: fd.get('new_password') || undefined,
            });
            await this.loadAll();
            close();
            this.render();
            toast(`Updated ${m.email}`);
          } catch (err) {
            toast(err.message);
          }
        });
      },
    });
  }

  async toggleMailboxStatus(id) {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return;
    const next = m.status === 'active' ? 'suspended' : 'active';
    try {
      await api.adminUpdateMailbox(id, { status: next });
      await this.loadAll();
      this.render();
      toast(`${m.email} is now ${next}`);
    } catch (err) {
      toast(err.message);
    }
  }

  async deleteMailbox(id) {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return;
    openModal({
      title: 'Delete Mailbox Permanently?',
      bodyHtml: `<p class="muted">This will permanently remove <strong class="mono">${escapeHtml(m.email)}</strong> and sign out all active sessions. This action cannot be undone.</p>`,
      footerHtml: `
        <button class="btn btn-secondary" data-close-modal>Cancel</button>
        <button class="btn btn-danger" id="confirm-del-mb">Delete Mailbox</button>
      `,
      onMount: (el, close) => {
        el.querySelector('#confirm-del-mb')?.addEventListener('click', async () => {
          try {
            await api.adminDeleteMailbox(id);
            await this.loadAll();
            await this.app.refreshDirectory();
            close();
            this.render();
            toast(`Deleted ${m.email}`);
          } catch (err) {
            toast(err.message);
          }
        });
      },
    });
  }

  openCreateAliasModal() {
    const domain = this.settings?.company_domain || 'nefmail';
    openModal({
      title: 'Create Alias',
      bodyHtml: `
        <form id="new-alias-form" class="auth-form">
          <div class="form-grid-2">
            <div class="field">
              <label>Alias Name</label>
              <input class="input mono" name="local_part" required placeholder="press" />
            </div>
            <div class="field">
              <label>Code / Group #</label>
              <input class="input mono" name="group_code" required value="000" placeholder="000" />
            </div>
          </div>
          <div class="field">
            <label>Deliver To (comma-separated emails)</label>
            <input class="input mono" name="targets" required placeholder="admin@001.${escapeHtml(domain)}, hello@004.${escapeHtml(domain)}" />
          </div>
          <div class="field">
            <label>Description</label>
            <input class="input" name="description" placeholder="e.g. Media & PR inquiries" />
          </div>
        </form>
      `,
      footerHtml: `
        <button class="btn btn-secondary" data-close-modal>Cancel</button>
        <button class="btn btn-primary" id="new-alias-save">Create Alias</button>
      `,
      onMount: (el, close) => {
        el.querySelector('#new-alias-save')?.addEventListener('click', async () => {
          const fd = new FormData(el.querySelector('#new-alias-form'));
          const targets = String(fd.get('targets') || '')
            .split(/[,;\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          try {
            await api.adminCreateAlias({
              local_part: fd.get('local_part'),
              group_code: fd.get('group_code') || '000',
              targets,
              description: fd.get('description'),
            });
            await this.loadAll();
            await this.app.refreshDirectory();
            close();
            this.render();
            toast('Alias created');
          } catch (err) {
            toast(err.message);
          }
        });
      },
    });
  }

  async deleteAlias(id) {
    try {
      await api.adminDeleteAlias(id);
      await this.loadAll();
      await this.app.refreshDirectory();
      this.render();
      toast('Alias removed');
    } catch (err) {
      toast(err.message);
    }
  }
}
