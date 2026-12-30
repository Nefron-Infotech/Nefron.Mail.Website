// Shared UI helpers: escaping, HTML sanitizer, formatting, logo markup, toasts, modals

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeEmailHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html || '';
  const blocked = tpl.content.querySelectorAll('script, iframe, object, embed, form, style, link, meta');
  blocked.forEach((el) => el.remove());
  tpl.content.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || (name === 'href' && /^\s*javascript:/i.test(attr.value))) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
  return tpl.innerHTML;
}

export function logoHtml(extraClass = '') {
  return `
    <span class="brand-logo-wrap ${extraClass}">
      <img src="/static/assets/logo-light.png?v=2" alt="Nef-Mail" class="brand-logo brand-logo-light" />
      <img src="/static/assets/logo-dark.png?v=2" alt="Nef-Mail" class="brand-logo brand-logo-dark" />
    </span>
  `;
}

export function markHtml() {
  return `
    <span class="brand-logo-wrap">
      <img src="/static/assets/mark-light.png?v=2" alt="Nef-Mail" class="brand-mark brand-mark-light" />
      <img src="/static/assets/mark-dark.png?v=2" alt="Nef-Mail" class="brand-mark brand-mark-dark" />
    </span>
  `;
}

export function initials(nameOrEmail) {
  const s = String(nameOrEmail || '?').trim();
  const base = s.includes('@') ? s.split('@')[0].replace(/[._-]+/g, ' ') : s;
  const parts = base.split(/\s+/).filter((p) => /[a-z0-9]/i.test(p));
  if (parts.length >= 2) {
    const a = parts[0].match(/[a-z0-9]/i)?.[0] || '';
    const b = parts[1].match(/[a-z0-9]/i)?.[0] || '';
    return (a + b).toUpperCase() || '?';
  }
  return base.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '?';
}

export function colorForEmail(email) {
  const colors = ['#10253d', '#245a81', '#1c4664', '#294d69', '#398bb8', '#173149', '#2e5f7c', '#1b6b4d'];
  let h = 0;
  const s = String(email || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return colors[h % colors.length];
}

export function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTimeShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: '2-digit' });
}

export function formatTimeFull(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function toast(message, { actionLabel, onAction, duration = 3400 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return () => {};
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = actionLabel;
    btn.onclick = () => {
      onAction();
      dismiss();
    };
    el.appendChild(btn);
  }
  root.appendChild(el);
  const timer = setTimeout(dismiss, duration);
  function dismiss() {
    clearTimeout(timer);
    if (el.parentNode) el.parentNode.removeChild(el);
  }
  return dismiss;
}

export function copyText(text, label = 'Copied to clipboard') {
  navigator.clipboard?.writeText(text).then(
    () => toast(label),
    () => toast('Unable to copy automatically')
  );
}

export function generatePassword(length = 14) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  return Array.from(arr, (n) => chars[n % chars.length]).join('');
}

export function openModal({ title, bodyHtml, footerHtml = '', wide = false, onMount }) {
  const root = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3>${escapeHtml(title)}</h3>
        <button class="icon-btn sm" data-close-modal title="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
    </div>
  `;
  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', close));
  document.addEventListener('keydown', onKey);
  root.appendChild(backdrop);
  if (typeof onMount === 'function') onMount(backdrop, close);
  return close;
}
