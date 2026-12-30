# Nef-mail — Nefron Infotech

Minimal private company mail platform for **Nefron Infotech**, styled from [nefronofficial.vercel.app](https://nefronofficial.vercel.app/).

## Address Format
`name@<employee_number>.nefmail` (e.g., `admin@001.nefmail`, `alex@002.nefmail`)  
Shared aliases use `name@000.nefmail` (e.g., `sales@000.nefmail`, `support@000.nefmail`).

## Key Features
- **Theme-Matched Transparent Logos**: Automatic background-free logo switching between Light (`logo-light.png`) and Dark (`logo-dark.png`).
- **Minimal Mail Workspace**: Unified threaded Inbox, Starred, Sent, Drafts, Archive, Trash, custom labels, search & filters, split reading pane, floating Compose window with autosave, attachments, and Undo Send.
- **Admin Console**: Create/manage custom `name@<emp-no>.nefmail` mailboxes, employee numbers, quotas, aliases, domain settings, DNS records, and optional outbound SMTP relay.

## Run Locally

```bash
cd /home/rinsha/.gemini/antigravity/scratch/nef-mail
python3 server.py
```

Open **http://127.0.0.1:8080**
