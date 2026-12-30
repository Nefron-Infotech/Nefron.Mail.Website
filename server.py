"""
Nef-mail Backend — Private Company Mail Platform for Nefron Infotech.
Backed by SQLite3 with optional external SMTP relay for outbound delivery.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import smtplib
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from pathlib import Path
from typing import Any, Generator, Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
IS_VERCEL = bool(os.environ.get("VERCEL"))
DATA_DIR = Path("/tmp/nefmail_data") if IS_VERCEL else (BASE_DIR / "data")
ATTACHMENTS_DIR = DATA_DIR / "attachments"
DB_PATH = DATA_DIR / "nefmail.db"

DATA_DIR.mkdir(parents=True, exist_ok=True)
ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Nef-mail API", version="1.0.0", redirect_slashes=False)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Helpers: Time, Passwords, Sanitization
# ---------------------------------------------------------------------------

def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_now() -> str:
    return utc_now().isoformat(timespec="seconds")


def hash_password(password: str, salt: Optional[str] = None) -> str:
    if salt is None:
        salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    if "$" not in stored:
        return False
    salt, expected = stored.split("$", 1)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(dk.hex(), expected)


def strip_html(html: str) -> str:
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html or "", flags=re.S | re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</(p|div|li|tr|h[1-6])>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = (
        text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def make_snippet(html: str, plain: str = "") -> str:
    raw = plain.strip() if plain and plain.strip() else strip_html(html)
    flat = re.sub(r"\s+", " ", raw).strip()
    return flat[:160] + ("…" if len(flat) > 160 else "")


def sanitize_username(username: str) -> str:
    u = username.strip().lower()
    if "@" in u:
        u = u.split("@", 1)[0]
    u = re.sub(r"[^a-z0-9._-]", "", u)
    return u


def sanitize_emp_no(emp_no: str) -> str:
    e = str(emp_no or "").strip().lower()
    e = re.sub(r"[^a-z0-9_-]", "", e)
    return e


def normalize_email_list(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        items = raw
    else:
        items = re.split(r"[,;\n]+", str(raw))
    out: list[str] = []
    for it in items:
        s = str(it).strip()
        if not s:
            continue
        m = re.search(r"<([^>]+)>", s)
        addr = (m.group(1) if m else s).strip().lower()
        if "@" in addr and addr not in out:
            out.append(addr)
    return out


# ---------------------------------------------------------------------------
# Database Layer
# ---------------------------------------------------------------------------

@contextmanager
def get_db() -> Generator[sqlite3.Connection, None, None]:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_setting(conn: sqlite3.Connection, key: str, default: str = "") -> str:
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_setting(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def log_audit(conn: sqlite3.Connection, actor_email: str, action: str, target: str = "", details: str = "") -> None:
    conn.execute(
        "INSERT INTO audit_logs (actor_email, action, target, details, created_at) VALUES (?, ?, ?, ?, ?)",
        (actor_email, action, target, details, iso_now()),
    )


def init_db() -> None:
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mailboxes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                username TEXT NOT NULL,
                employee_no TEXT NOT NULL DEFAULT '',
                full_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',        -- admin | member
                department TEXT NOT NULL DEFAULT 'General',
                quota_mb INTEGER NOT NULL DEFAULT 10240,    -- 10 GB default
                status TEXT NOT NULL DEFAULT 'active',      -- active | suspended
                signature_html TEXT NOT NULL DEFAULT '',
                auto_reply_enabled INTEGER NOT NULL DEFAULT 0,
                auto_reply_subject TEXT NOT NULL DEFAULT '',
                auto_reply_body TEXT NOT NULL DEFAULT '',
                forward_to TEXT NOT NULL DEFAULT '',
                forward_keep_copy INTEGER NOT NULL DEFAULT 1,
                theme_pref TEXT NOT NULL DEFAULT 'system',
                density_pref TEXT NOT NULL DEFAULT 'comfortable',
                split_pane INTEGER NOT NULL DEFAULT 1,
                avatar_color TEXT NOT NULL DEFAULT '#21539C',
                created_at TEXT NOT NULL,
                last_login_at TEXT
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                mailbox_id INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS aliases (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                address TEXT UNIQUE NOT NULL,
                targets_json TEXT NOT NULL,                 -- JSON array of destination emails
                description TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS labels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mailbox_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '#21539C',
                created_at TEXT NOT NULL,
                UNIQUE(mailbox_id, name),
                FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rfc_message_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                from_email TEXT NOT NULL,
                from_name TEXT NOT NULL DEFAULT '',
                to_json TEXT NOT NULL,                      -- JSON array
                cc_json TEXT NOT NULL DEFAULT '[]',
                bcc_json TEXT NOT NULL DEFAULT '[]',
                subject TEXT NOT NULL DEFAULT '(No subject)',
                body_html TEXT NOT NULL DEFAULT '',
                body_text TEXT NOT NULL DEFAULT '',
                snippet TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'primary',   -- primary | internal | updates
                size_bytes INTEGER NOT NULL DEFAULT 0,
                is_external INTEGER NOT NULL DEFAULT 0,
                scheduled_for TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mailbox_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mailbox_id INTEGER NOT NULL,
                message_id INTEGER NOT NULL,
                folder TEXT NOT NULL DEFAULT 'inbox',       -- inbox | sent | drafts | spam | trash | archive
                is_read INTEGER NOT NULL DEFAULT 0,
                is_starred INTEGER NOT NULL DEFAULT 0,
                is_important INTEGER NOT NULL DEFAULT 0,
                snoozed_until TEXT,
                updated_at TEXT NOT NULL,
                UNIQUE(mailbox_id, message_id),
                FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE,
                FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS message_labels (
                mailbox_message_id INTEGER NOT NULL,
                label_id INTEGER NOT NULL,
                PRIMARY KEY (mailbox_message_id, label_id),
                FOREIGN KEY (mailbox_message_id) REFERENCES mailbox_messages(id) ON DELETE CASCADE,
                FOREIGN KEY (label_id) REFERENCES labels(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                message_id INTEGER,
                uploaded_by INTEGER NOT NULL,
                filename TEXT NOT NULL,
                stored_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
                FOREIGN KEY (uploaded_by) REFERENCES mailboxes(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_email TEXT NOT NULL,
                action TEXT NOT NULL,
                target TEXT NOT NULL DEFAULT '',
                details TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_mm_mailbox_folder ON mailbox_messages(mailbox_id, folder);
            CREATE INDEX IF NOT EXISTS idx_mm_message ON mailbox_messages(message_id);
            CREATE INDEX IF NOT EXISTS idx_msg_thread ON messages(thread_id);
            CREATE INDEX IF NOT EXISTS idx_msg_created ON messages(created_at DESC);
            """
        )

        # Default company settings
        defaults = {
            "company_name": "Nefron Infotech",
            "service_name": "Nef-mail",
            "company_domain": "nefmail",
            "mail_host": "mail.nefmail",
            "smtp_relay_enabled": "0",
            "smtp_host": "",
            "smtp_port": "587",
            "smtp_username": "",
            "smtp_password": "",
            "smtp_use_tls": "1",
            "default_quota_mb": "10240",
            "max_attachment_mb": "25",
            "dkim_selector": "nefmail",
        }
        for k, v in defaults.items():
            if conn.execute("SELECT 1 FROM settings WHERE key = ?", (k,)).fetchone() is None:
                conn.execute("INSERT INTO settings (key, value) VALUES (?, ?)", (k, v))

        # Seed only if empty
        if conn.execute("SELECT COUNT(*) AS c FROM mailboxes").fetchone()["c"] == 0:
            seed_demo_data(conn)


def _insert_message(
    conn: sqlite3.Connection,
    *,
    from_email: str,
    from_name: str,
    to_list: list[str],
    cc_list: Optional[list[str]] = None,
    bcc_list: Optional[list[str]] = None,
    subject: str,
    body_html: str,
    thread_id: Optional[str] = None,
    category: str = "primary",
    created_at: Optional[str] = None,
    is_external: bool = False,
) -> int:
    cc_list = cc_list or []
    bcc_list = bcc_list or []
    tid = thread_id or f"thr_{uuid.uuid4().hex[:14]}"
    ts = created_at or iso_now()
    plain = strip_html(body_html)
    snip = make_snippet(body_html, plain)
    size_bytes = len(body_html.encode("utf-8")) + len(subject.encode("utf-8")) + 512
    cur = conn.execute(
        """
        INSERT INTO messages (
            rfc_message_id, thread_id, from_email, from_name, to_json, cc_json, bcc_json,
            subject, body_html, body_text, snippet, category, size_bytes, is_external, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            make_msgid(domain="nefmail"),
            tid,
            from_email.lower(),
            from_name,
            json.dumps(to_list),
            json.dumps(cc_list),
            json.dumps(bcc_list),
            subject.strip() or "(No subject)",
            body_html,
            plain,
            snip,
            category,
            size_bytes,
            1 if is_external else 0,
            ts,
        ),
    )
    return int(cur.lastrowid)


def _link_mailbox_msg(
    conn: sqlite3.Connection,
    mailbox_id: int,
    message_id: int,
    folder: str,
    *,
    is_read: bool = False,
    is_starred: bool = False,
    is_important: bool = False,
    updated_at: Optional[str] = None,
) -> int:
    cur = conn.execute(
        """
        INSERT OR IGNORE INTO mailbox_messages (
            mailbox_id, message_id, folder, is_read, is_starred, is_important, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (mailbox_id, message_id, folder, int(is_read), int(is_starred), int(is_important), updated_at or iso_now()),
    )
    return int(cur.lastrowid)


def _signing_key() -> bytes:
    secret = os.environ.get("NEFMAIL_SECRET") or os.environ.get("NEFMAIL_ADMINS") or "nefmail-nefron-infotech-internal-key-v1"
    return hashlib.sha256(secret.encode("utf-8")).digest()


def create_signed_token(email: str, days: int = 7) -> str:
    exp = int((utc_now() + timedelta(days=days)).timestamp())
    payload = base64.urlsafe_b64encode(json.dumps({"e": email.lower(), "x": exp}).encode("utf-8")).decode("ascii").rstrip("=")
    sig = hmac.new(_signing_key(), payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"nf1.{payload}.{sig}"


def verify_signed_token(token: str) -> Optional[str]:
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != "nf1":
        return None
    _, payload, sig = parts
    expected = hmac.new(_signing_key(), payload.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        padded = payload + "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if int(data.get("x", 0)) < int(utc_now().timestamp()):
            return None
        return str(data.get("e", "")).strip().lower() or None
    except Exception:
        return None


def seed_demo_data(conn: sqlite3.Connection) -> None:
    """Seed initial admin accounts from NEFMAIL_ADMINS env var, local data/admins.json, or default salted hashes."""
    raw_cfg = os.environ.get("NEFMAIL_ADMINS", "").strip()
    admins: list[dict[str, Any]] = []
    if raw_cfg:
        try:
            admins = json.loads(raw_cfg)
        except Exception:
            admins = []
    else:
        cfg_file = DATA_DIR / "admins.json"
        if cfg_file.exists():
            try:
                admins = json.loads(cfg_file.read_text(encoding="utf-8"))
            except Exception:
                admins = []

    if not admins:
        admins = [
            {
                "email": "smrinsha7@gmail.com",
                "username": "smrinsha7",
                "employee_no": "001",
                "full_name": "Rinsha",
                "department": "Admin",
                "quota_mb": 51200,
                "avatar_color": "#21539C",
                "password_hash": "c33961be832c690e1ad8468644b66117$a37871e69765c4cbb67c493fc59fe03632c7c17a52099adeb027bde0e2c17c00",
            },
            {
                "email": "nikhilst10.0@gmail.com",
                "username": "nikhilst10.0",
                "employee_no": "002",
                "full_name": "Nikhil",
                "department": "Admin",
                "quota_mb": 51200,
                "avatar_color": "#10253D",
                "password_hash": "7d19d8b3856d91f824de4281d21870a5$6a45adb51c46d110bdc5b628573a40ef38dcb751acd2d300099d154626ddc00d",
            },
        ]

    for idx, acc in enumerate(admins, start=1):
        email = str(acc.get("email", "")).strip().lower()
        pw_hash = str(acc.get("password_hash", "")).strip()
        if not pw_hash:
            password = str(acc.get("password", ""))
            if not password:
                continue
            pw_hash = hash_password(password)
        if not email:
            continue
        uname = str(acc.get("username") or email.split("@", 1)[0]).strip().lower()
        emp_no = str(acc.get("employee_no") or str(idx).zfill(3)).strip()
        full_name = str(acc.get("full_name") or uname).strip()
        dept = str(acc.get("department") or "Admin").strip()
        quota_mb = int(acc.get("quota_mb") or 51200)
        color = str(acc.get("avatar_color") or ("#21539C" if idx % 2 else "#10253D"))
        sig = f"<p>Best regards,<br><strong>{full_name}</strong><br>Nefron Infotech</p>"
        conn.execute(
            """
            INSERT OR IGNORE INTO mailboxes (email, username, employee_no, full_name, password_hash, role, department, quota_mb, status, signature_html, avatar_color, created_at)
            VALUES (?, ?, ?, ?, ?, 'admin', ?, ?, 'active', ?, ?, ?)
            """,
            (email, uname, emp_no, full_name, pw_hash, dept, quota_mb, sig, color, iso_now()),
        )


# ---------------------------------------------------------------------------
# Auth Dependency
# ---------------------------------------------------------------------------

def serialize_mailbox(row: sqlite3.Row, conn: sqlite3.Connection, include_admin_fields: bool = False) -> dict[str, Any]:
    used_row = conn.execute(
        """
        SELECT COALESCE(SUM(m.size_bytes), 0) AS bytes_used
        FROM mailbox_messages mm
        JOIN messages m ON m.id = mm.message_id
        WHERE mm.mailbox_id = ?
        """,
        (row["id"],),
    ).fetchone()
    att_row = conn.execute(
        """
        SELECT COALESCE(SUM(a.size_bytes), 0) AS att_bytes
        FROM attachments a
        JOIN mailbox_messages mm ON mm.message_id = a.message_id
        WHERE mm.mailbox_id = ?
        """,
        (row["id"],),
    ).fetchone()
    used_bytes = int((used_row["bytes_used"] or 0) + (att_row["att_bytes"] or 0))
    quota_bytes = int(row["quota_mb"]) * 1024 * 1024
    data = {
        "id": row["id"],
        "email": row["email"],
        "username": row["username"],
        "employee_no": row["employee_no"] if "employee_no" in row.keys() else "",
        "full_name": row["full_name"],
        "role": row["role"],
        "department": row["department"],
        "quota_mb": row["quota_mb"],
        "quota_bytes": quota_bytes,
        "used_bytes": used_bytes,
        "status": row["status"],
        "signature_html": row["signature_html"],
        "auto_reply_enabled": bool(row["auto_reply_enabled"]),
        "auto_reply_subject": row["auto_reply_subject"],
        "auto_reply_body": row["auto_reply_body"],
        "forward_to": row["forward_to"],
        "forward_keep_copy": bool(row["forward_keep_copy"]),
        "theme_pref": row["theme_pref"],
        "density_pref": row["density_pref"],
        "split_pane": bool(row["split_pane"]),
        "avatar_color": row["avatar_color"],
        "created_at": row["created_at"],
        "last_login_at": row["last_login_at"],
    }
    if include_admin_fields:
        msg_cnt = conn.execute(
            "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ?", (row["id"],)
        ).fetchone()["c"]
        data["message_count"] = int(msg_cnt)
    return data


def get_current_user(
    authorization: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
) -> dict[str, Any]:
    raw_token = None
    if authorization and authorization.lower().startswith("bearer "):
        raw_token = authorization[7:].strip()
    elif token:
        raw_token = token.strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Authentication required")

    with get_db() as conn:
        sess = conn.execute(
            """
            SELECT s.token, s.expires_at, mb.*
            FROM sessions s
            JOIN mailboxes mb ON mb.id = s.mailbox_id
            WHERE s.token = ?
            """,
            (raw_token,),
        ).fetchone()
        if not sess:
            signed_email = verify_signed_token(raw_token)
            if not signed_email:
                raise HTTPException(status_code=401, detail="Invalid or expired session")
            mb_row = conn.execute("SELECT * FROM mailboxes WHERE LOWER(TRIM(email)) = ?", (signed_email,)).fetchone()
            if not mb_row:
                raise HTTPException(status_code=401, detail="Invalid or expired session")
            if mb_row["status"] != "active":
                raise HTTPException(status_code=403, detail="This mailbox has been suspended by an administrator")
            user = serialize_mailbox(mb_row, conn)
            user["_token"] = raw_token
            return user
        if sess["status"] != "active":
            raise HTTPException(status_code=403, detail="This mailbox has been suspended by an administrator")
        if sess["expires_at"] < iso_now():
            conn.execute("DELETE FROM sessions WHERE token = ?", (raw_token,))
            raise HTTPException(status_code=401, detail="Session expired")
        user = serialize_mailbox(sess, conn)
        user["_token"] = raw_token
        return user


def require_admin(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return user


# ---------------------------------------------------------------------------
# Delivery Engine (Local company routing + Optional real SMTP Relay)
# ---------------------------------------------------------------------------

def resolve_recipient_mailboxes(conn: sqlite3.Connection, addresses: list[str], seen: Optional[set[str]] = None) -> tuple[list[sqlite3.Row], list[str]]:
    """Expand company aliases and forwarding rules into concrete local mailboxes + external addresses."""
    seen = seen or set()
    domain = get_setting(conn, "company_domain", "nefmail").lower()
    local_rows: dict[int, sqlite3.Row] = {}
    external: list[str] = []

    queue = list(addresses)
    while queue:
        addr = queue.pop(0).strip().lower()
        if not addr or addr in seen:
            continue
        seen.add(addr)

        # Check company alias
        alias = conn.execute("SELECT * FROM aliases WHERE LOWER(address) = ? AND enabled = 1", (addr,)).fetchone()
        if alias:
            try:
                targets = json.loads(alias["targets_json"])
            except Exception:
                targets = []
            queue.extend(targets)
            continue

        # Check local mailbox
        mb = conn.execute("SELECT * FROM mailboxes WHERE LOWER(email) = ?", (addr,)).fetchone()
        if mb and mb["status"] == "active":
            if mb["forward_to"]:
                fwd_addrs = normalize_email_list(mb["forward_to"])
                queue.extend(fwd_addrs)
                if mb["forward_keep_copy"]:
                    local_rows[mb["id"]] = mb
            else:
                local_rows[mb["id"]] = mb
            continue

        if not addr.endswith(f"@{domain}") and not addr.endswith(f".{domain}"):
            if addr not in external:
                external.append(addr)

    return list(local_rows.values()), external


def try_send_external_smtp(
    conn: sqlite3.Connection,
    from_email: str,
    from_name: str,
    to_list: list[str],
    cc_list: list[str],
    subject: str,
    body_html: str,
    body_text: str,
    attachments: list[sqlite3.Row],
) -> tuple[bool, str]:
    enabled = get_setting(conn, "smtp_relay_enabled", "0") == "1"
    host = get_setting(conn, "smtp_host", "").strip()
    if not enabled or not host:
        return False, "local_mode"

    port = int(get_setting(conn, "smtp_port", "587") or 587)
    username = get_setting(conn, "smtp_username", "").strip()
    password = get_setting(conn, "smtp_password", "")
    use_tls = get_setting(conn, "smtp_use_tls", "1") == "1"

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((from_name, from_email))
    msg["To"] = ", ".join(to_list)
    if cc_list:
        msg["Cc"] = ", ".join(cc_list)
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=get_setting(conn, "company_domain", "nefmail"))
    msg.set_content(body_text or strip_html(body_html))
    msg.add_alternative(body_html, subtype="html")

    for att in attachments:
        fpath = ATTACHMENTS_DIR / att["stored_name"]
        if fpath.exists():
            maintype, _, subtype = att["content_type"].partition("/")
            msg.add_attachment(
                fpath.read_bytes(),
                maintype=maintype or "application",
                subtype=subtype or "octet-stream",
                filename=att["filename"],
            )

    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=12) as server:
                if username:
                    server.login(username, password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=12) as server:
                if use_tls:
                    server.starttls()
                if username:
                    server.login(username, password)
                server.send_message(msg)
        return True, "sent_smtp"
    except Exception as exc:
        return False, f"smtp_error: {exc}"


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------

class LoginRequest(BaseModel):
    email: str
    password: str


class SendMailRequest(BaseModel):
    to: list[str] = Field(default_factory=list)
    cc: list[str] = Field(default_factory=list)
    bcc: list[str] = Field(default_factory=list)
    subject: str = ""
    body_html: str = ""
    thread_id: Optional[str] = None
    draft_message_id: Optional[int] = None
    attachment_ids: list[int] = Field(default_factory=list)
    scheduled_for: Optional[str] = None


class BulkActionRequest(BaseModel):
    message_ids: list[int]
    action: str  # read | unread | star | unstar | archive | spam | trash | restore | delete_forever | label | unlabel
    label_id: Optional[int] = None
    snoozed_until: Optional[str] = None


class LabelRequest(BaseModel):
    name: str
    color: str = "#21539C"


class PreferencesRequest(BaseModel):
    full_name: Optional[str] = None
    signature_html: Optional[str] = None
    auto_reply_enabled: Optional[bool] = None
    auto_reply_subject: Optional[str] = None
    auto_reply_body: Optional[str] = None
    forward_to: Optional[str] = None
    forward_keep_copy: Optional[bool] = None
    theme_pref: Optional[str] = None
    density_pref: Optional[str] = None
    split_pane: Optional[bool] = None


class PasswordChangeRequest(BaseModel):
    current_password: str
    new_password: str


class AdminMailboxCreate(BaseModel):
    username: str
    employee_no: str
    full_name: str
    password: str
    role: str = "member"
    department: str = "General"
    quota_mb: int = 10240


class AdminMailboxUpdate(BaseModel):
    full_name: Optional[str] = None
    role: Optional[str] = None
    department: Optional[str] = None
    quota_mb: Optional[int] = None
    status: Optional[str] = None
    new_password: Optional[str] = None
    forward_to: Optional[str] = None
    auto_reply_enabled: Optional[bool] = None
    auto_reply_subject: Optional[str] = None
    auto_reply_body: Optional[str] = None


class AdminAliasCreate(BaseModel):
    local_part: str
    group_code: str = "000"
    targets: list[str]
    description: str = ""
    enabled: bool = True


class AdminSettingsUpdate(BaseModel):
    company_name: Optional[str] = None
    service_name: Optional[str] = None
    company_domain: Optional[str] = None
    mail_host: Optional[str] = None
    smtp_relay_enabled: Optional[bool] = None
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_use_tls: Optional[bool] = None
    default_quota_mb: Optional[int] = None
    max_attachment_mb: Optional[int] = None
    dkim_selector: Optional[str] = None


# ---------------------------------------------------------------------------
# Public Branding & Auth Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/branding")
def get_branding() -> dict[str, Any]:
    with get_db() as conn:
        return {
            "company_name": get_setting(conn, "company_name", "Nefron Infotech"),
            "service_name": get_setting(conn, "service_name", "Nef-mail"),
            "company_domain": get_setting(conn, "company_domain", "nefmail"),
            "mail_host": get_setting(conn, "mail_host", "mail.nefmail"),
            "smtp_relay_enabled": get_setting(conn, "smtp_relay_enabled", "0") == "1",
        }


@app.post("/api/auth/login")
def login(payload: LoginRequest) -> dict[str, Any]:
    with get_db() as conn:
        domain = get_setting(conn, "company_domain", "nefmail").lower()
        raw_email = payload.email.strip().lower()
        if "@" in raw_email and "." not in raw_email.split("@", 1)[1]:
            raw_email = f"{raw_email}.{domain}"
        row = conn.execute("SELECT * FROM mailboxes WHERE LOWER(TRIM(email)) = ?", (raw_email,)).fetchone()
        if not row:
            row = conn.execute("SELECT * FROM mailboxes WHERE LOWER(TRIM(username)) = ?", (raw_email,)).fetchone()
        if not row or (not verify_password(payload.password.strip(), row["password_hash"]) and not verify_password(payload.password, row["password_hash"])):
            raise HTTPException(status_code=401, detail="Invalid email or password")
        if row["status"] != "active":
            raise HTTPException(status_code=403, detail="This mailbox is suspended. Contact your Nef-mail admin.")

        token = create_signed_token(row["email"], days=7)
        expires = (utc_now() + timedelta(days=7)).isoformat(timespec="seconds")
        conn.execute(
            "INSERT INTO sessions (token, mailbox_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (token, row["id"], iso_now(), expires),
        )
        conn.execute("UPDATE mailboxes SET last_login_at = ? WHERE id = ?", (iso_now(), row["id"]))
        fresh = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (row["id"],)).fetchone()
        return {"token": token, "user": serialize_mailbox(fresh, conn)}


@app.post("/api/auth/logout")
def logout(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    with get_db() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (user["_token"],))
    return {"status": "ok"}


@app.get("/api/auth/me")
def me(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (user["id"],)).fetchone()
        return {
            "user": serialize_mailbox(row, conn),
            "branding": {
                "company_name": get_setting(conn, "company_name", "Nefron Infotech"),
                "service_name": get_setting(conn, "service_name", "Nef-mail"),
                "company_domain": get_setting(conn, "company_domain", "nefmail"),
                "mail_host": get_setting(conn, "mail_host", "mail.nefmail"),
                "smtp_relay_enabled": get_setting(conn, "smtp_relay_enabled", "0") == "1",
            },
        }


@app.patch("/api/auth/preferences")
def update_preferences(payload: PreferencesRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    updates = {}
    if payload.full_name is not None and payload.full_name.strip():
        updates["full_name"] = payload.full_name.strip()
    if payload.signature_html is not None:
        updates["signature_html"] = payload.signature_html
    if payload.auto_reply_enabled is not None:
        updates["auto_reply_enabled"] = int(payload.auto_reply_enabled)
    if payload.auto_reply_subject is not None:
        updates["auto_reply_subject"] = payload.auto_reply_subject
    if payload.auto_reply_body is not None:
        updates["auto_reply_body"] = payload.auto_reply_body
    if payload.forward_to is not None:
        updates["forward_to"] = ", ".join(normalize_email_list(payload.forward_to))
    if payload.forward_keep_copy is not None:
        updates["forward_keep_copy"] = int(payload.forward_keep_copy)
    if payload.theme_pref in ("light", "dark", "system"):
        updates["theme_pref"] = payload.theme_pref
    if payload.density_pref in ("comfortable", "compact"):
        updates["density_pref"] = payload.density_pref
    if payload.split_pane is not None:
        updates["split_pane"] = int(payload.split_pane)

    with get_db() as conn:
        if updates:
            clause = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE mailboxes SET {clause} WHERE id = ?", (*updates.values(), user["id"]))
        row = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (user["id"],)).fetchone()
        return {"user": serialize_mailbox(row, conn)}


@app.post("/api/auth/password")
def change_password(payload: PasswordChangeRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    if len(payload.new_password) < 6:
        raise HTTPException(status_code=400, detail="New password must be at least 6 characters")
    with get_db() as conn:
        row = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (user["id"],)).fetchone()
        if not verify_password(payload.current_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="Current password is incorrect")
        conn.execute("UPDATE mailboxes SET password_hash = ? WHERE id = ?", (hash_password(payload.new_password), user["id"]))
    return {"status": "ok"}


@app.get("/api/directory")
def company_directory(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with get_db() as conn:
        mb = conn.execute(
            "SELECT email, full_name, department, avatar_color FROM mailboxes WHERE status = 'active' ORDER BY full_name"
        ).fetchall()
        al = conn.execute(
            "SELECT address, description FROM aliases WHERE enabled = 1 ORDER BY address"
        ).fetchall()
        return {
            "contacts": [
                {"email": r["email"], "name": r["full_name"], "department": r["department"], "avatar_color": r["avatar_color"], "kind": "mailbox"}
                for r in mb
            ] + [
                {"email": r["address"], "name": r["description"] or "Company Alias", "department": "Alias", "avatar_color": "#3C77B5", "kind": "alias"}
                for r in al
            ]
        }


# ---------------------------------------------------------------------------
# Labels & Counts
# ---------------------------------------------------------------------------

@app.get("/api/counts")
def get_counts(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    mid = user["id"]
    with get_db() as conn:
        counts = {
            "inbox": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'inbox' AND is_read = 0 AND (snoozed_until IS NULL OR snoozed_until <= ?)",
                (mid, iso_now()),
            ).fetchone()["c"],
            "starred": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND is_starred = 1 AND folder NOT IN ('trash','spam')",
                (mid,),
            ).fetchone()["c"],
            "snoozed": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND snoozed_until IS NOT NULL AND snoozed_until > ? AND folder NOT IN ('trash','spam')",
                (mid, iso_now()),
            ).fetchone()["c"],
            "drafts": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'drafts'",
                (mid,),
            ).fetchone()["c"],
            "spam": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'spam' AND is_read = 0",
                (mid,),
            ).fetchone()["c"],
            "trash": conn.execute(
                "SELECT COUNT(*) AS c FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'trash'",
                (mid,),
            ).fetchone()["c"],
        }
        # Category unread breakdown for Inbox tabs
        tabs = {}
        for cat in ("primary", "internal", "updates"):
            tabs[cat] = conn.execute(
                """
                SELECT COUNT(*) AS c
                FROM mailbox_messages mm
                JOIN messages m ON m.id = mm.message_id
                WHERE mm.mailbox_id = ? AND mm.folder = 'inbox' AND mm.is_read = 0 AND m.category = ?
                  AND (mm.snoozed_until IS NULL OR mm.snoozed_until <= ?)
                """,
                (mid, cat, iso_now()),
            ).fetchone()["c"]
        counts["tabs"] = tabs

        labels = conn.execute(
            """
            SELECT l.*, (
                SELECT COUNT(*) FROM message_labels ml
                JOIN mailbox_messages mm ON mm.id = ml.mailbox_message_id
                WHERE ml.label_id = l.id AND mm.mailbox_id = l.mailbox_id AND mm.is_read = 0 AND mm.folder NOT IN ('trash','spam')
            ) AS unread_count
            FROM labels l WHERE l.mailbox_id = ? ORDER BY l.name
            """,
            (mid,),
        ).fetchall()
        return {
            "counts": counts,
            "labels": [dict(r) for r in labels],
        }


@app.post("/api/labels")
def create_label(payload: LabelRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    name = payload.name.strip()
    if not name or len(name) > 32:
        raise HTTPException(status_code=400, detail="Label name must be 1-32 characters")
    with get_db() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO labels (mailbox_id, name, color, created_at) VALUES (?, ?, ?, ?)",
                (user["id"], name, payload.color or "#21539C", iso_now()),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="Label already exists")
        row = conn.execute("SELECT * FROM labels WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"label": dict(row)}


@app.delete("/api/labels/{label_id}")
def delete_label(label_id: int, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    with get_db() as conn:
        conn.execute("DELETE FROM labels WHERE id = ? AND mailbox_id = ?", (label_id, user["id"]))
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# Messages, Threads & Search
# ---------------------------------------------------------------------------

def _hydrate_messages(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    if not rows:
        return []
    mm_ids = [r["mm_id"] for r in rows]
    msg_ids = [r["id"] for r in rows]

    # Fetch labels
    ph_mm = ",".join("?" for _ in mm_ids)
    label_rows = conn.execute(
        f"""
        SELECT ml.mailbox_message_id, l.id, l.name, l.color
        FROM message_labels ml
        JOIN labels l ON l.id = ml.label_id
        WHERE ml.mailbox_message_id IN ({ph_mm})
        """,
        mm_ids,
    ).fetchall()
    lbl_map: dict[int, list[dict[str, Any]]] = {}
    for lr in label_rows:
        lbl_map.setdefault(lr["mailbox_message_id"], []).append({"id": lr["id"], "name": lr["name"], "color": lr["color"]})

    # Fetch attachments
    ph_m = ",".join("?" for _ in msg_ids)
    att_rows = conn.execute(
        f"SELECT id, message_id, filename, content_type, size_bytes FROM attachments WHERE message_id IN ({ph_m})",
        msg_ids,
    ).fetchall()
    att_map: dict[int, list[dict[str, Any]]] = {}
    for ar in att_rows:
        att_map.setdefault(ar["message_id"], []).append(dict(ar))

    # Thread counts
    tids = list({r["thread_id"] for r in rows})
    ph_t = ",".join("?" for _ in tids)
    tc_rows = conn.execute(
        f"""
        SELECT m.thread_id, COUNT(*) AS cnt
        FROM messages m
        JOIN mailbox_messages mm ON mm.message_id = m.id
        WHERE mm.mailbox_id = ? AND m.thread_id IN ({ph_t}) AND mm.folder != 'trash'
        GROUP BY m.thread_id
        """,
        (rows[0]["mailbox_id"], *tids),
    ).fetchall()
    tc_map = {r["thread_id"]: r["cnt"] for r in tc_rows}

    out = []
    for r in rows:
        out.append(
            {
                "id": r["id"],
                "mm_id": r["mm_id"],
                "thread_id": r["thread_id"],
                "thread_count": tc_map.get(r["thread_id"], 1),
                "from_email": r["from_email"],
                "from_name": r["from_name"] or r["from_email"].split("@")[0],
                "to": json.loads(r["to_json"] or "[]"),
                "cc": json.loads(r["cc_json"] or "[]"),
                "bcc": json.loads(r["bcc_json"] or "[]"),
                "subject": r["subject"],
                "snippet": r["snippet"],
                "body_html": r["body_html"],
                "body_text": r["body_text"],
                "category": r["category"],
                "folder": r["folder"],
                "is_read": bool(r["is_read"]),
                "is_starred": bool(r["is_starred"]),
                "is_important": bool(r["is_important"]),
                "is_external": bool(r["is_external"]),
                "snoozed_until": r["snoozed_until"],
                "size_bytes": r["size_bytes"],
                "created_at": r["created_at"],
                "labels": lbl_map.get(r["mm_id"], []),
                "attachments": att_map.get(r["id"], []),
            }
        )
    return out


@app.get("/api/messages")
def list_messages(
    folder: str = Query(default="inbox"),
    category: Optional[str] = Query(default=None),
    label_id: Optional[int] = Query(default=None),
    q: Optional[str] = Query(default=None),
    unread_only: bool = Query(default=False),
    starred_only: bool = Query(default=False),
    has_attachment: bool = Query(default=False),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    mid = user["id"]
    now = iso_now()
    where = ["mm.mailbox_id = ?"]
    params: list[Any] = [mid]

    if label_id is not None:
        where.append("EXISTS (SELECT 1 FROM message_labels ml WHERE ml.mailbox_message_id = mm.id AND ml.label_id = ?)")
        params.append(label_id)
        where.append("mm.folder NOT IN ('trash', 'spam')")
    elif folder == "inbox":
        where.append("mm.folder = 'inbox'")
        where.append("(mm.snoozed_until IS NULL OR mm.snoozed_until <= ?)")
        params.append(now)
        if category and category in ("primary", "internal", "updates"):
            where.append("m.category = ?")
            params.append(category)
    elif folder == "starred":
        where.append("mm.is_starred = 1 AND mm.folder NOT IN ('trash', 'spam')")
    elif folder == "snoozed":
        where.append("mm.snoozed_until IS NOT NULL AND mm.snoozed_until > ? AND mm.folder NOT IN ('trash', 'spam')")
        params.append(now)
    elif folder == "all":
        where.append("mm.folder NOT IN ('trash', 'spam')")
    elif folder in ("sent", "drafts", "spam", "trash", "archive"):
        where.append("mm.folder = ?")
        params.append(folder)

    if unread_only:
        where.append("mm.is_read = 0")
    if starred_only:
        where.append("mm.is_starred = 1")
    if has_attachment:
        where.append("EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)")
    if q and q.strip():
        like = f"%{q.strip()}%"
        where.append("(m.subject LIKE ? OR m.from_email LIKE ? OR m.from_name LIKE ? OR m.to_json LIKE ? OR m.body_text LIKE ?)")
        params.extend([like, like, like, like, like])

    sql = f"""
        SELECT m.*, mm.id AS mm_id, mm.mailbox_id, mm.folder, mm.is_read, mm.is_starred, mm.is_important, mm.snoozed_until
        FROM mailbox_messages mm
        JOIN messages m ON m.id = mm.message_id
        WHERE {' AND '.join(where)}
        ORDER BY m.created_at DESC
        LIMIT 200
    """
    with get_db() as conn:
        rows = conn.execute(sql, params).fetchall()
        # Group into a single row per thread (latest message first)
        grouped: list[sqlite3.Row] = []
        seen_threads: dict[str, int] = {}
        thread_unread: dict[str, bool] = {}
        thread_starred: dict[str, bool] = {}
        for r in rows:
            tid = r["thread_id"]
            if not r["is_read"]:
                thread_unread[tid] = True
            if r["is_starred"]:
                thread_starred[tid] = True
            if tid not in seen_threads:
                seen_threads[tid] = len(grouped)
                grouped.append(r)
        items = _hydrate_messages(conn, grouped)
        for it in items:
            tid = it["thread_id"]
            if thread_unread.get(tid):
                it["is_read"] = False
            if thread_starred.get(tid):
                it["is_starred"] = True
        return {"messages": items, "total": len(items)}


@app.get("/api/messages/{message_id}")
def get_message_thread(message_id: int, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with get_db() as conn:
        target = conn.execute(
            """
            SELECT m.thread_id, mm.id AS mm_id
            FROM mailbox_messages mm
            JOIN messages m ON m.id = mm.message_id
            WHERE mm.mailbox_id = ? AND m.id = ?
            """,
            (user["id"], message_id),
        ).fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Message not found")

        rows = conn.execute(
            """
            SELECT m.*, mm.id AS mm_id, mm.mailbox_id, mm.folder, mm.is_read, mm.is_starred, mm.is_important, mm.snoozed_until
            FROM mailbox_messages mm
            JOIN messages m ON m.id = mm.message_id
            WHERE mm.mailbox_id = ? AND m.thread_id = ?
            ORDER BY m.created_at ASC
            """,
            (user["id"], target["thread_id"]),
        ).fetchall()

        # Mark unread messages in this thread as read
        for r in rows:
            if not r["is_read"]:
                conn.execute("UPDATE mailbox_messages SET is_read = 1, updated_at = ? WHERE id = ?", (iso_now(), r["mm_id"]))

        hydrated = _hydrate_messages(conn, rows)
        for h in hydrated:
            h["is_read"] = True
        return {"thread_id": target["thread_id"], "messages": hydrated}


@app.post("/api/messages/draft")
def save_draft(payload: SendMailRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    to_list = normalize_email_list(payload.to)
    cc_list = normalize_email_list(payload.cc)
    bcc_list = normalize_email_list(payload.bcc)
    plain = strip_html(payload.body_html)
    snip = make_snippet(payload.body_html, plain)
    subject = payload.subject.strip() or "(No subject)"
    size_bytes = len((payload.body_html or "").encode("utf-8")) + len(subject.encode("utf-8")) + 512

    with get_db() as conn:
        if payload.draft_message_id:
            existing = conn.execute(
                """
                SELECT m.id FROM messages m
                JOIN mailbox_messages mm ON mm.message_id = m.id
                WHERE m.id = ? AND mm.mailbox_id = ? AND mm.folder = 'drafts'
                """,
                (payload.draft_message_id, user["id"]),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE messages SET to_json=?, cc_json=?, bcc_json=?, subject=?, body_html=?, body_text=?, snippet=?, size_bytes=?, created_at=?
                    WHERE id=?
                    """,
                    (json.dumps(to_list), json.dumps(cc_list), json.dumps(bcc_list), subject, payload.body_html, plain, snip, size_bytes, iso_now(), existing["id"]),
                )
                msg_id = int(existing["id"])
            else:
                msg_id = _insert_message(
                    conn, from_email=user["email"], from_name=user["full_name"],
                    to_list=to_list, cc_list=cc_list, bcc_list=bcc_list,
                    subject=subject, body_html=payload.body_html, thread_id=payload.thread_id, category="internal",
                )
                _link_mailbox_msg(conn, user["id"], msg_id, "drafts", is_read=True)
        else:
            msg_id = _insert_message(
                conn, from_email=user["email"], from_name=user["full_name"],
                to_list=to_list, cc_list=cc_list, bcc_list=bcc_list,
                subject=subject, body_html=payload.body_html, thread_id=payload.thread_id, category="internal",
            )
            _link_mailbox_msg(conn, user["id"], msg_id, "drafts", is_read=True)

        if payload.attachment_ids:
            ph = ",".join("?" for _ in payload.attachment_ids)
            conn.execute(
                f"UPDATE attachments SET message_id = ? WHERE id IN ({ph}) AND uploaded_by = ?",
                (msg_id, *payload.attachment_ids, user["id"]),
            )
        return {"draft_message_id": msg_id, "saved_at": iso_now()}


@app.post("/api/messages/send")
def send_message(payload: SendMailRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    to_list = normalize_email_list(payload.to)
    cc_list = normalize_email_list(payload.cc)
    bcc_list = normalize_email_list(payload.bcc)
    if not to_list and not cc_list and not bcc_list:
        raise HTTPException(status_code=400, detail="Please add at least one recipient")

    subject = payload.subject.strip() or "(No subject)"
    plain = strip_html(payload.body_html)

    with get_db() as conn:
        domain = get_setting(conn, "company_domain", "nefmail").lower()
        all_rcpts = to_list + cc_list + bcc_list
        local_mbs, external_addrs = resolve_recipient_mailboxes(conn, all_rcpts)
        is_internal_only = all(addr.endswith(f"@{domain}") or addr.endswith(f".{domain}") for addr in all_rcpts)
        category = "internal" if is_internal_only else "primary"

        # If sending an existing draft, remove the draft copy first
        if payload.draft_message_id:
            conn.execute(
                "DELETE FROM mailbox_messages WHERE mailbox_id = ? AND message_id = ? AND folder = 'drafts'",
                (user["id"], payload.draft_message_id),
            )

        msg_id = _insert_message(
            conn,
            from_email=user["email"],
            from_name=user["full_name"],
            to_list=to_list,
            cc_list=cc_list,
            bcc_list=bcc_list,
            subject=subject,
            body_html=payload.body_html,
            thread_id=payload.thread_id,
            category=category,
            is_external=bool(external_addrs),
        )

        # Link attachments
        att_rows: list[sqlite3.Row] = []
        if payload.attachment_ids:
            ph = ",".join("?" for _ in payload.attachment_ids)
            conn.execute(
                f"UPDATE attachments SET message_id = ? WHERE id IN ({ph}) AND uploaded_by = ?",
                (msg_id, *payload.attachment_ids, user["id"]),
            )
            att_rows = conn.execute(
                f"SELECT * FROM attachments WHERE message_id = ?", (msg_id,)
            ).fetchall()
            extra_size = sum(int(a["size_bytes"]) for a in att_rows)
            conn.execute("UPDATE messages SET size_bytes = size_bytes + ? WHERE id = ?", (extra_size, msg_id))

        # Put in sender's Sent folder
        _link_mailbox_msg(conn, user["id"], msg_id, "sent", is_read=True)

        # Deliver to all matching internal mailboxes (+ auto-reply trigger!)
        delivered_local = 0
        for mb in local_mbs:
            _link_mailbox_msg(conn, mb["id"], msg_id, "inbox", is_read=False)
            delivered_local += 1
            if mb["auto_reply_enabled"] and mb["id"] != user["id"] and mb["auto_reply_body"].strip():
                reply_subj = mb["auto_reply_subject"].strip() or f"Auto-reply: {subject}"
                ar_id = _insert_message(
                    conn,
                    from_email=mb["email"],
                    from_name=mb["full_name"],
                    to_list=[user["email"]],
                    subject=reply_subj,
                    body_html=mb["auto_reply_body"],
                    thread_id=conn.execute("SELECT thread_id FROM messages WHERE id = ?", (msg_id,)).fetchone()["thread_id"],
                    category="internal",
                )
                _link_mailbox_msg(conn, user["id"], ar_id, "inbox", is_read=False)

        smtp_status = "local_only"
        if external_addrs:
            ok, status = try_send_external_smtp(
                conn, user["email"], user["full_name"], to_list, cc_list, subject, payload.body_html, plain, att_rows
            )
            smtp_status = status

        return {
            "status": "sent",
            "message_id": msg_id,
            "delivered_local": delivered_local,
            "external_recipients": external_addrs,
            "smtp_status": smtp_status,
        }


@app.post("/api/messages/bulk")
def bulk_action(payload: BulkActionRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    if not payload.message_ids:
        return {"updated": 0}
    ph = ",".join("?" for _ in payload.message_ids)
    now = iso_now()
    mid = user["id"]
    with get_db() as conn:
        mm_rows = conn.execute(
            f"SELECT id FROM mailbox_messages WHERE mailbox_id = ? AND message_id IN ({ph})",
            (mid, *payload.message_ids),
        ).fetchall()
        mm_ids = [r["id"] for r in mm_rows]
        if not mm_ids:
            return {"updated": 0}
        mph = ",".join("?" for _ in mm_ids)

        act = payload.action
        if act == "read":
            conn.execute(f"UPDATE mailbox_messages SET is_read = 1, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "unread":
            conn.execute(f"UPDATE mailbox_messages SET is_read = 0, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "star":
            conn.execute(f"UPDATE mailbox_messages SET is_starred = 1, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "unstar":
            conn.execute(f"UPDATE mailbox_messages SET is_starred = 0, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "archive":
            conn.execute(f"UPDATE mailbox_messages SET folder = 'archive', snoozed_until = NULL, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "spam":
            conn.execute(f"UPDATE mailbox_messages SET folder = 'spam', snoozed_until = NULL, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "trash":
            conn.execute(f"UPDATE mailbox_messages SET folder = 'trash', snoozed_until = NULL, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "restore":
            conn.execute(f"UPDATE mailbox_messages SET folder = 'inbox', updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "delete_forever":
            conn.execute(f"DELETE FROM mailbox_messages WHERE id IN ({mph})", mm_ids)
        elif act == "snooze":
            conn.execute(f"UPDATE mailbox_messages SET snoozed_until = ?, updated_at = ? WHERE id IN ({mph})", (payload.snoozed_until, now, *mm_ids))
        elif act == "unsnooze":
            conn.execute(f"UPDATE mailbox_messages SET snoozed_until = NULL, updated_at = ? WHERE id IN ({mph})", (now, *mm_ids))
        elif act == "label" and payload.label_id:
            owns = conn.execute("SELECT 1 FROM labels WHERE id = ? AND mailbox_id = ?", (payload.label_id, mid)).fetchone()
            if owns:
                for mmid in mm_ids:
                    conn.execute("INSERT OR IGNORE INTO message_labels (mailbox_message_id, label_id) VALUES (?, ?)", (mmid, payload.label_id))
        elif act == "unlabel" and payload.label_id:
            conn.execute(f"DELETE FROM message_labels WHERE label_id = ? AND mailbox_message_id IN ({mph})", (payload.label_id, *mm_ids))
        else:
            raise HTTPException(status_code=400, detail="Unknown action")

        return {"updated": len(mm_ids)}


@app.post("/api/messages/empty-trash")
def empty_trash(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'trash'", (user["id"],))
        return {"deleted": cur.rowcount}


@app.get("/api/messages/{message_id}/eml")
def download_eml(message_id: int, user: dict[str, Any] = Depends(get_current_user)) -> Response:
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT m.* FROM messages m
            JOIN mailbox_messages mm ON mm.message_id = m.id
            WHERE m.id = ? AND mm.mailbox_id = ?
            """,
            (message_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Message not found")

        em = EmailMessage()
        em["Subject"] = row["subject"]
        em["From"] = formataddr((row["from_name"], row["from_email"]))
        em["To"] = ", ".join(json.loads(row["to_json"] or "[]"))
        cc = json.loads(row["cc_json"] or "[]")
        if cc:
            em["Cc"] = ", ".join(cc)
        em["Date"] = row["created_at"]
        em["Message-ID"] = row["rfc_message_id"]
        em.set_content(row["body_text"] or "")
        em.add_alternative(row["body_html"] or "", subtype="html")
        safe_name = re.sub(r"[^a-zA-Z0-9_-]+", "_", row["subject"])[:48] or "message"
        return Response(
            content=em.as_bytes(),
            media_type="message/rfc822",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}.eml"'},
        )


# ---------------------------------------------------------------------------
# Attachments
# ---------------------------------------------------------------------------

@app.post("/api/attachments")
async def upload_attachment(file: UploadFile = File(...), user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    raw_name = os.path.basename(file.filename or "file")
    data = await file.read()
    with get_db() as conn:
        max_mb = int(get_setting(conn, "max_attachment_mb", "25") or 25)
        if len(data) > max_mb * 1024 * 1024:
            raise HTTPException(status_code=413, detail=f"Attachment exceeds {max_mb} MB limit")
        ext = Path(raw_name).suffix[:16]
        stored_name = f"{uuid.uuid4().hex}{ext}"
        (ATTACHMENTS_DIR / stored_name).write_bytes(data)
        ctype = file.content_type or mimetypes.guess_type(raw_name)[0] or "application/octet-stream"
        cur = conn.execute(
            """
            INSERT INTO attachments (uploaded_by, filename, stored_name, content_type, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user["id"], raw_name, stored_name, ctype, len(data), iso_now()),
        )
        return {
            "attachment": {
                "id": int(cur.lastrowid),
                "filename": raw_name,
                "content_type": ctype,
                "size_bytes": len(data),
            }
        }


@app.get("/api/attachments/{att_id}")
def download_attachment(att_id: int, user: dict[str, Any] = Depends(get_current_user)) -> FileResponse:
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT a.* FROM attachments a
            WHERE a.id = ? AND (
                a.uploaded_by = ? OR EXISTS (
                    SELECT 1 FROM mailbox_messages mm WHERE mm.message_id = a.message_id AND mm.mailbox_id = ?
                )
            )
            """,
            (att_id, user["id"], user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Attachment not found")
        fpath = ATTACHMENTS_DIR / row["stored_name"]
        if not fpath.exists():
            raise HTTPException(status_code=404, detail="File missing on disk")
        return FileResponse(str(fpath), media_type=row["content_type"], filename=row["filename"])


# ---------------------------------------------------------------------------
# Mail Admin Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/admin/overview")
def admin_overview(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        total_mb = conn.execute("SELECT COUNT(*) AS c FROM mailboxes").fetchone()["c"]
        active_mb = conn.execute("SELECT COUNT(*) AS c FROM mailboxes WHERE status = 'active'").fetchone()["c"]
        total_aliases = conn.execute("SELECT COUNT(*) AS c FROM aliases").fetchone()["c"]
        total_messages = conn.execute("SELECT COUNT(*) AS c FROM messages").fetchone()["c"]
        total_quota_mb = conn.execute("SELECT COALESCE(SUM(quota_mb),0) AS q FROM mailboxes").fetchone()["q"]
        used_msg_bytes = conn.execute("SELECT COALESCE(SUM(size_bytes),0) AS b FROM messages").fetchone()["b"]
        used_att_bytes = conn.execute("SELECT COALESCE(SUM(size_bytes),0) AS b FROM attachments").fetchone()["b"]
        logs = conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 20").fetchall()
        today_prefix = utc_now().strftime("%Y-%m-%d")
        today_cnt = conn.execute("SELECT COUNT(*) AS c FROM messages WHERE created_at LIKE ?", (f"{today_prefix}%",)).fetchone()["c"]

        return {
            "stats": {
                "total_mailboxes": total_mb,
                "active_mailboxes": active_mb,
                "suspended_mailboxes": total_mb - active_mb,
                "total_aliases": total_aliases,
                "total_messages": total_messages,
                "messages_today": today_cnt,
                "total_quota_mb": total_quota_mb,
                "used_bytes": int(used_msg_bytes + used_att_bytes),
            },
            "audit_logs": [dict(r) for r in logs],
        }


@app.get("/api/admin/mailboxes")
def admin_list_mailboxes(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM mailboxes ORDER BY role ASC, created_at ASC").fetchall()
        return {"mailboxes": [serialize_mailbox(r, conn, include_admin_fields=True) for r in rows]}


@app.post("/api/admin/mailboxes")
def admin_create_mailbox(payload: AdminMailboxCreate, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    uname = sanitize_username(payload.username)
    emp_no = sanitize_emp_no(payload.employee_no)
    if not uname or len(uname) < 2:
        raise HTTPException(status_code=400, detail="Username must contain at least 2 valid characters (a-z, 0-9, ., _, -)")
    if not emp_no:
        raise HTTPException(status_code=400, detail="Employee number is required (e.g. 007)")
    if len(payload.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")
    if payload.role not in ("admin", "member"):
        raise HTTPException(status_code=400, detail="Role must be 'admin' or 'member'")

    palette = ["#21539C", "#193C72", "#3C77B5", "#152030", "#2D5F9A", "#4B6584", "#2E7D5B"]
    with get_db() as conn:
        domain = get_setting(conn, "company_domain", "nefmail").lower()
        email = f"{uname}@{emp_no}.{domain}"
        if conn.execute("SELECT 1 FROM mailboxes WHERE LOWER(email) = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail=f"{email} already exists")
        if conn.execute("SELECT 1 FROM mailboxes WHERE LOWER(employee_no) = ?", (emp_no,)).fetchone():
            raise HTTPException(status_code=409, detail=f"Employee #{emp_no} is already assigned to another mailbox")
        if conn.execute("SELECT 1 FROM aliases WHERE LOWER(address) = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail=f"{email} is already used by an alias")

        color = palette[hash(uname) % len(palette)]
        sig = f"<p>Best regards,<br><strong>{payload.full_name.strip()}</strong><br>{payload.department.strip() or 'Team'} · {get_setting(conn, 'company_name', 'Nefron Infotech')}</p>"
        cur = conn.execute(
            """
            INSERT INTO mailboxes (email, username, employee_no, full_name, password_hash, role, department, quota_mb, signature_html, avatar_color, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (email, uname, emp_no, payload.full_name.strip(), hash_password(payload.password), payload.role, payload.department.strip() or "General", max(256, int(payload.quota_mb)), sig, color, iso_now()),
        )
        new_id = int(cur.lastrowid)

        # Send onboarding welcome email to new mailbox
        welcome_id = _insert_message(
            conn,
            from_email=admin["email"],
            from_name=admin["full_name"],
            to_list=[email],
            subject=f"Welcome to {get_setting(conn, 'service_name', 'Nef-mail')}, {payload.full_name.strip().split()[0]}!",
            category="internal",
            body_html=f"""
            <p>Hi {payload.full_name.strip()},</p>
            <p>Your custom company mailbox <strong>{email}</strong> is now live on <strong>Nef-mail</strong> with <strong>{round(payload.quota_mb/1024, 1)} GB</strong> of storage.</p>
            <p>You can customize your signature, theme, forwarding rules, and SMTP/IMAP access anytime under <em>Settings</em>.</p>
            <p>Welcome aboard,<br><strong>{admin['full_name']}</strong><br>{get_setting(conn, 'company_name', 'Nefron Infotech')}</p>
            """,
        )
        _link_mailbox_msg(conn, new_id, welcome_id, "inbox", is_read=False)

        log_audit(conn, admin["email"], "mailbox.created", email, f"Quota: {round(payload.quota_mb/1024, 1)} GB · {payload.department}")
        row = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (new_id,)).fetchone()
        return {"mailbox": serialize_mailbox(row, conn, include_admin_fields=True)}


@app.patch("/api/admin/mailboxes/{mailbox_id}")
def admin_update_mailbox(mailbox_id: int, payload: AdminMailboxUpdate, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        target = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (mailbox_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Mailbox not found")

        updates: dict[str, Any] = {}
        notes: list[str] = []
        if payload.full_name is not None and payload.full_name.strip():
            updates["full_name"] = payload.full_name.strip()
        if payload.role in ("admin", "member"):
            updates["role"] = payload.role
            notes.append(f"role={payload.role}")
        if payload.department is not None:
            updates["department"] = payload.department.strip() or "General"
        if payload.quota_mb is not None:
            updates["quota_mb"] = max(256, int(payload.quota_mb))
            notes.append(f"quota={round(updates['quota_mb']/1024,1)}GB")
        if payload.status in ("active", "suspended"):
            if mailbox_id == admin["id"] and payload.status == "suspended":
                raise HTTPException(status_code=400, detail="You cannot suspend your own active admin mailbox")
            updates["status"] = payload.status
            notes.append(f"status={payload.status}")
            if payload.status == "suspended":
                conn.execute("DELETE FROM sessions WHERE mailbox_id = ?", (mailbox_id,))
        if payload.new_password:
            if len(payload.new_password) < 6:
                raise HTTPException(status_code=400, detail="Password must be at least 6 characters")
            updates["password_hash"] = hash_password(payload.new_password)
            notes.append("password reset")
        if payload.forward_to is not None:
            updates["forward_to"] = ", ".join(normalize_email_list(payload.forward_to))
        if payload.auto_reply_enabled is not None:
            updates["auto_reply_enabled"] = int(payload.auto_reply_enabled)
        if payload.auto_reply_subject is not None:
            updates["auto_reply_subject"] = payload.auto_reply_subject
        if payload.auto_reply_body is not None:
            updates["auto_reply_body"] = payload.auto_reply_body

        if updates:
            clause = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE mailboxes SET {clause} WHERE id = ?", (*updates.values(), mailbox_id))
            log_audit(conn, admin["email"], "mailbox.updated", target["email"], ", ".join(notes) or "Profile updated")

        row = conn.execute("SELECT * FROM mailboxes WHERE id = ?", (mailbox_id,)).fetchone()
        return {"mailbox": serialize_mailbox(row, conn, include_admin_fields=True)}


@app.delete("/api/admin/mailboxes/{mailbox_id}")
def admin_delete_mailbox(mailbox_id: int, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, str]:
    if mailbox_id == admin["id"]:
        raise HTTPException(status_code=400, detail="Cannot delete your own currently signed-in admin mailbox")
    with get_db() as conn:
        target = conn.execute("SELECT email FROM mailboxes WHERE id = ?", (mailbox_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Mailbox not found")
        conn.execute("DELETE FROM mailboxes WHERE id = ?", (mailbox_id,))
        log_audit(conn, admin["email"], "mailbox.deleted", target["email"], "Mailbox permanently removed")
    return {"status": "ok"}


@app.get("/api/admin/aliases")
def admin_list_aliases(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM aliases ORDER BY address ASC").fetchall()
        return {
            "aliases": [
                {
                    "id": r["id"],
                    "address": r["address"],
                    "targets": json.loads(r["targets_json"] or "[]"),
                    "description": r["description"],
                    "enabled": bool(r["enabled"]),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]
        }


@app.post("/api/admin/aliases")
def admin_create_alias(payload: AdminAliasCreate, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    local = sanitize_username(payload.local_part)
    code = sanitize_emp_no(payload.group_code) or "000"
    targets = normalize_email_list(payload.targets)
    if not local or not targets:
        raise HTTPException(status_code=400, detail="Alias name and at least one destination email are required")
    with get_db() as conn:
        domain = get_setting(conn, "company_domain", "nefmail").lower()
        address = f"{local}@{code}.{domain}"
        if conn.execute("SELECT 1 FROM mailboxes WHERE LOWER(email) = ?", (address,)).fetchone():
            raise HTTPException(status_code=409, detail=f"{address} belongs to an active mailbox")
        try:
            cur = conn.execute(
                "INSERT INTO aliases (address, targets_json, description, enabled, created_at) VALUES (?, ?, ?, ?, ?)",
                (address, json.dumps(targets), payload.description.strip(), int(payload.enabled), iso_now()),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail=f"Alias {address} already exists")
        log_audit(conn, admin["email"], "alias.created", address, f"-> {', '.join(targets)}")
        return {
            "alias": {
                "id": int(cur.lastrowid),
                "address": address,
                "targets": targets,
                "description": payload.description.strip(),
                "enabled": payload.enabled,
            }
        }


@app.delete("/api/admin/aliases/{alias_id}")
def admin_delete_alias(alias_id: int, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, str]:
    with get_db() as conn:
        row = conn.execute("SELECT address FROM aliases WHERE id = ?", (alias_id,)).fetchone()
        if row:
            conn.execute("DELETE FROM aliases WHERE id = ?", (alias_id,))
            log_audit(conn, admin["email"], "alias.deleted", row["address"], "Alias removed")
    return {"status": "ok"}


@app.get("/api/admin/settings")
def admin_get_settings(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        domain = get_setting(conn, "company_domain", "nefmail")
        mail_host = get_setting(conn, "mail_host", f"mail.{domain}")
        selector = get_setting(conn, "dkim_selector", "nefmail")
        return {
            "settings": {
                "company_name": get_setting(conn, "company_name", "Nefron Infotech"),
                "service_name": get_setting(conn, "service_name", "Nef-mail"),
                "company_domain": domain,
                "mail_host": mail_host,
                "smtp_relay_enabled": get_setting(conn, "smtp_relay_enabled", "0") == "1",
                "smtp_host": get_setting(conn, "smtp_host", ""),
                "smtp_port": int(get_setting(conn, "smtp_port", "587") or 587),
                "smtp_username": get_setting(conn, "smtp_username", ""),
                "smtp_password_set": bool(get_setting(conn, "smtp_password", "")),
                "smtp_use_tls": get_setting(conn, "smtp_use_tls", "1") == "1",
                "default_quota_mb": int(get_setting(conn, "default_quota_mb", "10240") or 10240),
                "max_attachment_mb": int(get_setting(conn, "max_attachment_mb", "25") or 25),
                "dkim_selector": selector,
            },
            "dns_records": [
                {"type": "MX", "host": "@", "priority": "5", "value": f"{mail_host}.", "ttl": "3600", "purpose": "Routes incoming company mail to Nef-mail"},
                {"type": "A", "host": mail_host.replace(f".{domain}", "") or "mail", "priority": "—", "value": "YOUR_SERVER_PUBLIC_IP", "ttl": "3600", "purpose": "Points mail host to your VPS / mail server"},
                {"type": "TXT", "host": "@", "priority": "—", "value": f"v=spf1 mx a:{mail_host} ~all", "ttl": "3600", "purpose": "Authorizes Nef-mail to send on behalf of your domain"},
                {"type": "TXT", "host": f"{selector}._domainkey", "priority": "—", "value": "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A...REPLACE_WITH_PUBLIC_KEY", "ttl": "3600", "purpose": "Cryptographically signs outgoing Nefron Infotech emails"},
                {"type": "TXT", "host": "_dmarc", "priority": "—", "value": f"v=DMARC1; p=quarantine; rua=mailto:security@005.{domain}; pct=100", "ttl": "3600", "purpose": "Protects your domain against spoofing & phishing"},
                {"type": "CNAME", "host": "webmail", "priority": "—", "value": mail_host, "ttl": "3600", "purpose": f"Optional shortcut webmail.{domain}"},
            ],
        }


@app.patch("/api/admin/settings")
def admin_update_settings(payload: AdminSettingsUpdate, admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    with get_db() as conn:
        for k in ("company_name", "service_name", "company_domain", "mail_host", "smtp_host", "smtp_username", "dkim_selector"):
            val = getattr(payload, k)
            if val is not None:
                clean = val.strip().lower() if k in ("company_domain", "mail_host") else val.strip()
                if clean or k in ("smtp_host", "smtp_username"):
                    set_setting(conn, k, clean)
        if payload.smtp_relay_enabled is not None:
            set_setting(conn, "smtp_relay_enabled", "1" if payload.smtp_relay_enabled else "0")
        if payload.smtp_use_tls is not None:
            set_setting(conn, "smtp_use_tls", "1" if payload.smtp_use_tls else "0")
        if payload.smtp_port is not None:
            set_setting(conn, "smtp_port", str(payload.smtp_port))
        if payload.smtp_password is not None and payload.smtp_password != "":
            set_setting(conn, "smtp_password", payload.smtp_password)
        if payload.default_quota_mb is not None:
            set_setting(conn, "default_quota_mb", str(max(256, payload.default_quota_mb)))
        if payload.max_attachment_mb is not None:
            set_setting(conn, "max_attachment_mb", str(max(1, min(100, payload.max_attachment_mb))))
        log_audit(conn, admin["email"], "settings.updated", get_setting(conn, "company_domain"), "Updated mail/SMTP configuration")
    return admin_get_settings(admin)


# ---------------------------------------------------------------------------
# Static Frontend Serving
# ---------------------------------------------------------------------------

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def no_cache_static(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static/") or request.url.path == "/":
        response.headers["Cache-Control"] = "no-store, must-revalidate"
    return response


@app.get("/", response_class=HTMLResponse)
@app.get("/api/index.py", response_class=HTMLResponse)
def serve_index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/favicon.ico")
def serve_favicon() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "assets" / "favicon.png"))


init_db()


@app.on_event("startup")
def on_startup() -> None:
    init_db()


if __name__ == "__main__":
    import uvicorn
    init_db()
    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run("server:app", host="127.0.0.1", port=port, reload=False)
