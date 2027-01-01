# Mastur (مستور)

[![PHP](https://img.shields.io/badge/PHP-8.0%2B-777BB4?logo=php&logoColor=white)](https://www.php.net/)
[![Svelte](https://img.shields.io/badge/Svelte-5-FF3E00?logo=svelte&logoColor=white)](https://svelte.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Database](https://img.shields.io/badge/DB-SQLite%20%7C%20MySQL%20%2F%20MariaDB-4479A1?logo=mysql&logoColor=white)](#requirements)
[![Release](https://img.shields.io/badge/version-1.0.0-blue)](https://github.com/alirezaafzalaghaei/mastur/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Mastur (Persian/Arabic for "hidden or concealed") is a self-hosted, zero-login, end-to-end encrypted messaging platform. All data—including messages, media, and room metadata—is encrypted in the browser before transmission. The server functions exclusively as an untrusted ciphertext relay and ephemeral storage node.

## Screenshots

### Desktop

| Register | Login |
| :---: | :---: |
| ![Register](pics/Register.png) | ![Login](pics/Login.png) |

| Create Room | Chat Room |
| :---: | :---: |
| ![Create Room](pics/Create.png) | ![Chat Room](pics/Chat.png) |

| Admin Panel | Admin Panel |
| :---: | :---: |
| ![Admin Panel](pics/Admin-1.png) | ![Admin Panel](pics/Admin-2.png) |

### Mobile

| Mobile Settings | Mobile Chat Info |
| :---: | :---: |
| <img src="pics/Settings.png" alt="Mobile Settings" width="300" /> | <img src="pics/Info.png" alt="Mobile Chat Info" width="300" /> |

---

## Key Features

- **Zero-Knowledge Architecture:** No accounts, phone numbers, or server-side identities. Access is governed entirely by shared room secrets.
- **Client-Side Encryption:** Text, voice notes, files, and media are encrypted via the Web Crypto API prior to network transport. Plaintext and encryption keys never touch the host.
- **Minimal Footprint:** Single PHP backend without Composer dependencies. Runs on standard shared hosting (Apache + SQLite/MySQL), VPS, or Docker.
- **Progressive Web App (PWA):** Installable client with offline shell caching, adaptive polling, outbox auto-retry, and full RTL/bilingual support (English / فارسی).
- **Hardened Defaults:** Integrated Proof-of-Work (PoW) challenge-response for abuse mitigation, rate limiting, room-scoped authorization tokens, strict CSP, and configurable time-to-live (TTL) data auto-purging.

---

## Cryptographic Architecture

Mastur separates cryptographic operations into two distinct boundaries: **Local Storage Encryption** (client-side vault) and **Room Transport Encryption** (transit/relay).

```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ 1. LOCAL STORAGE ENCRYPTION (Client-Side Vault)                                         │
│                                                                                         │
│  User Master PIN / Passphrase ──► PBKDF2-SHA256 (100k iter, 16-byte salt)               │
│  (or WebAuthn PRF Hardware Key)             │                                           │
│                                             ▼                                           │
│                                  [ Profile Encryption Key ]                             │
│                                             │                                           │
│                       ┌─────────────────────┴─────────────────────┐                     │
│                       ▼                                           ▼                     │
│               Encrypted Profile                        Wrapped Local Key                │
│         (Display name, avatar emoji,                              │                     │
│             saved room list)                                      ▼                     │
│                                                     Encrypted Client Vault              │
│                                                  (IndexedDB / localStorage)             │
│                                              - Drafts & outbox queue                    │
│                                              - Cached message history                   │
│                                              - Starred message keys & avatars           │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                                             │
                                             ▼
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ 2. ROOM & TRANSIT ENCRYPTION (End-to-End Relay)                                         │
│                                                                                         │
│  Room Password ──► PBKDF2-SHA256 (50k iter, domain-separated)                           │
│                     │                                                                   │
│                     ├─ Auth Token (`mastur-room-auth:<room>`) ──► Room Access Token     │
│                     │                                                                   │
│                     ├─ Room Key   (`mastur-room-key:<room>`)                            │
│                     │    │                                                              │
│                     │    ├─► AES-256-CBC + HMAC-SHA256 ─────────► Text Payloads        │
│                     │    └─► AES-256-GCM (Subkey) ──────────────► Binary Media (.bin)   │
│                     │                                                                   │
│  Room Name ─────────┴─────► SHA-256(room_name) ─────────────────► Opaque Room ID        │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                                             │
                                             ▼ (HTTPS POST / JSON)
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ 3. UNTRUSTED SERVER (Zero-Knowledge Storage & Relay)                                    │
│                                                                                         │
│  - Verifies HMAC Proof-of-Work (PoW) and room authorization tokens.                     │
│  - Relays and persists opaque ciphertext envelopes and inert `.bin` media uploads.      │
│  - Has zero visibility into plaintexts, room passwords, master PINs, or private keys.   │
│  - Enforces TTL auto-expirations and rate-limiting quotas per IP/room hash.              │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

---

### Step-by-Step Lifecycle

#### Phase 1: Client Initialization & Local Vault Access
1. **App Launch & Unlock:** When accessing the application, all local stores remain encrypted at rest. The user enters their numeric PIN / master passphrase (or unlocks via WebAuthn PRF hardware authentication).
2. **Key Derivation (Local):** The browser uses **PBKDF2-SHA256** (100,000 iterations, 16-byte cryptographically secure random salt) to derive the **Profile Encryption Key**.
3. **Vault Decryption:**
   - The user profile (display name, avatar emoji, saved room pointers) is decrypted in memory.
   - An ephemeral **Wrapped Local Key** is decrypted. This key encrypts and decrypts IndexedDB stores (cached messages, drafts, retry outbox, and starred keys) using **AES-256-CBC + HMAC-SHA256**.
4. **Memory Hygiene:** Locking the app instantly zeroes all derived cryptographic keys and decrypted record caches from browser memory.

#### Phase 2: Room Entry & Message Encryption
1. **Room Key Derivation:** Entering a room initiates a secondary, isolated derivation using the shared **Room Password** via **PBKDF2-SHA256** (50,000 iterations):
   - **Auth Token:** Derived from `mastur-room-auth:<room>` to authenticate API requests without exposing the password.
   - **Room Cipher Key:** Derived from `mastur-room-key:<room>` for message payload operations.
   - **Room Hash:** The room identifier is hashed via `SHA-256(room_name)`. The server never learns the plaintext room name.
2. **Payload Encryption (Encrypt-then-MAC):**
   - **Messages & Metadata:** Encrypted via **AES-256-CBC** with a unique 16-byte IV per payload, authenticated with **HMAC-SHA256**. The HMAC is verified in constant time before any decryption attempt.
   - **Media Attachments:** Images, video, audio, and documents are stripped of EXIF data, encrypted via **AES-256-GCM** (random 12-byte IV, 16-byte authentication tag), and dispatched as opaque `.bin` binary blobs.

#### Phase 3: Server Boundary & Relay
1. **Untrusted Host:** The PHP backend validates room membership using only the derived auth token and enforces Proof-of-Work (PoW) stamps.
2. **Zero-Knowledge Storage:** The server database records only opaque ciphertext, initialization vectors, authentication tags, hashed room IDs, and transient routing metadata (timestamps, cosmetic display names, device pacing tags).
3. **Automated Purging:** Records are permanently deleted from database rows and file disks once their room-defined Time-To-Live (TTL) expires.


## Requirements

- **Backend:** PHP 8.0+ with `mbstring` and either `pdo_sqlite` or `pdo_mysql`.
- **Database:** SQLite (default/zero-config) or MySQL 5.7+ / MariaDB 10.3+.
- **Web Server:** Apache with `mod_rewrite` and `.htaccess` support (or equivalent reverse proxy/server config denying access to internal paths).
- **Build Tools (Source Only):** Node.js 22.18+ (not needed for pre-built release archives).

---

## Quick Start

### Standard Installation

1. Download `mastur-release.zip` from the [latest release](https://github.com/alirezaafzalaghaei/mastur/releases/latest).
2. Extract the archive into your target web directory.
3. Navigate to `https://your-domain.com/directory/install.php` and complete the configuration wizard.
4. Remove `install.php`.
5. *(Optional)* Configure a cron job for deterministic cleanup of expired records:
   ```cron
   */15 * * * * /usr/bin/php /path/to/mastur/cleanup.php >/dev/null 2>&1
   ```

> **Security Notice:** If not using Apache with the provided `.htaccess` rules, ensure your web server blocks direct access to `config.php`, `app/`, `lib/`, `data/`, `tests/`, `docker/`, and dotfiles.

---

### Docker Deployment

#### Multi-Container (App + MariaDB)

```bash
docker compose up -d --build
```
The application will be available at `http://localhost:8080`. On initial boot, admin credentials and application secrets are generated automatically:

```bash
docker compose exec app cat /var/lib/mastur/admin-password.txt
```

#### Standalone Container (SQLite)

```bash
docker build -t mastur .
docker run -d \
  --name mastur \
  -p 8080:80 \
  -v mastur_state:/var/lib/mastur \
  -v mastur_uploads:/var/www/html/uploads \
  mastur
```

---

## Configuration Reference

### Static Parameters (`config.php`)

| Directive | Type | Description |
| :--- | :--- | :--- |
| `MASTUR_SECRET` | String | Random key (32+ chars) used for signing PoW tokens and rate-limit buckets. |
| `MASTUR_ADMIN_PASSWORD` | String | Plaintext admin password (min. 8 characters). Set empty to disable `/admin.php`. |
| `MASTUR_MESSAGE_MAX_STORED` | Integer | Maximum allowable encrypted envelope byte-length (Default: `2048`). |

Dynamic runtime settings (upload size ceilings, TTL options, PoW difficulty, registration limits, and read-only switches) can be adjusted in the Admin Panel (`/admin.php`).

---

## Repository Structure

```text
├── admin.php           # Administrative management console
├── api.php             # JSON front controller
├── cleanup.php         # CLI maintenance and TTL purge script
├── index.php           # SPA entrypoint and runtime bootstrap
├── install.php         # First-run configuration wizard (ephemeral)
├── sw.js               # Service Worker caching and offline routing
├── build-release.sh    # Builds the frontend and packages mastur-release.zip
├── Dockerfile          # Container image definition
├── docker-compose.yml  # App + MariaDB composition
├── schema.sql          # MySQL / MariaDB schema
├── schema.sqlite.sql   # SQLite schema
├── .htaccess           # Denies direct web access to internals and dotfiles
├── app/
│   ├── handlers/       # Endpoint-specific API controllers
│   └── routes.php      # Action registry
├── assets/             # Fonts, icons, audio, and built frontend output
├── docker/             # Apache, PHP, and entrypoint configuration
├── frontend/           # Svelte 5 + TypeScript + Vite project
│   ├── public/         # PWA manifest and static files
│   ├── scripts/        # Development tooling
│   ├── src/            # Application source (components, core, state, i18n)
│   └── tests/          # Frontend test suites
├── lib/                # Crypto primitives, database abstractions, rate-limiters
├── tests/              # PHP test suites
├── uploads/            # Encrypted binary storage directory
└── .github/workflows/  # CI and tagged release workflows
```

---

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
