// Clean REST API wrapper for Nef-mail
const TOKEN_KEY = 'nefmail-token';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {}
}

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let body = options.body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body,
  });

  if (res.status === 401) {
    setToken('');
    window.dispatchEvent(new CustomEvent('nefmail:unauthorized'));
    let msg = 'Session expired';
    try {
      const d = await res.json();
      msg = d.detail || msg;
    } catch {}
    throw new Error(msg);
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = (data && data.detail) || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

export const api = {
  branding: () => request('/api/branding'),
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: () => request('/api/auth/me'),
  updatePrefs: (prefs) => request('/api/auth/preferences', { method: 'PATCH', body: prefs }),
  changePassword: (current_password, new_password) =>
    request('/api/auth/password', { method: 'POST', body: { current_password, new_password } }),
  directory: () => request('/api/directory'),

  counts: () => request('/api/counts'),
  createLabel: (name, color) => request('/api/labels', { method: 'POST', body: { name, color } }),
  deleteLabel: (id) => request(`/api/labels/${id}`, { method: 'DELETE' }),

  messages: (params = {}) => {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '' && v !== false) sp.set(k, String(v));
    });
    return request(`/api/messages?${sp.toString()}`);
  },
  thread: (id) => request(`/api/messages/${id}`),
  saveDraft: (payload) => request('/api/messages/draft', { method: 'POST', body: payload }),
  sendMail: (payload) => request('/api/messages/send', { method: 'POST', body: payload }),
  bulk: (message_ids, action, extra = {}) =>
    request('/api/messages/bulk', { method: 'POST', body: { message_ids, action, ...extra } }),
  emptyTrash: () => request('/api/messages/empty-trash', { method: 'POST' }),

  uploadAttachment: (file) => {
    const fd = new FormData();
    fd.append('file', file);
    return request('/api/attachments', { method: 'POST', body: fd });
  },
  attachmentUrl: (id) => `/api/attachments/${id}?token=${encodeURIComponent(getToken())}`,
  emlUrl: (id) => `/api/messages/${id}/eml?token=${encodeURIComponent(getToken())}`,

  // Admin Console
  adminOverview: () => request('/api/admin/overview'),
  adminMailboxes: () => request('/api/admin/mailboxes'),
  adminCreateMailbox: (payload) => request('/api/admin/mailboxes', { method: 'POST', body: payload }),
  adminUpdateMailbox: (id, payload) => request(`/api/admin/mailboxes/${id}`, { method: 'PATCH', body: payload }),
  adminDeleteMailbox: (id) => request(`/api/admin/mailboxes/${id}`, { method: 'DELETE' }),
  adminAliases: () => request('/api/admin/aliases'),
  adminCreateAlias: (payload) => request('/api/admin/aliases', { method: 'POST', body: payload }),
  adminDeleteAlias: (id) => request(`/api/admin/aliases/${id}`, { method: 'DELETE' }),
  adminSettings: () => request('/api/admin/settings'),
  adminUpdateSettings: (payload) => request('/api/admin/settings', { method: 'PATCH', body: payload }),
};
