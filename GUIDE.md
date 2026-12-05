# PrintoForms Pro — Project Guide

Form builder & data collection for schools / colleges (ID-card data, photos, duplicate detection, CSV export).

**Stack:** Cloudflare Pages (frontend) · Cloudflare Worker (API) · Cloudflare D1 (database) · Google Drive via Apps Script (photo storage).

## 1. Project layout

```
printo-forms-pro/
├─ public/                  ← FRONTEND (Cloudflare Pages serves this folder)
│  ├─ index.html            page shell (head, containers, crop-modal markup)
│  ├─ app.css               all styles (admin + public form, light/dark)
│  ├─ app.js                all application code (routing, admin, public form, filters, export…)
│  ├─ manifest.webmanifest  PWA / "Add to home screen"
│  ├─ sw.js                 clean-up worker: removes any old cached service worker
│  ├─ _headers              security + cache headers
│  └─ icons/                app icons
├─ src/
│  └─ worker.js             BACKEND API (Cloudflare Worker)
├─ schema.sql               database tables (safe to re-run)
├─ wrangler.toml            Worker config (name, D1 binding)
├─ package.json             helper scripts
└─ GUIDE.md                 this file
```

| I want to change… | Edit this file |
|---|---|
| Screens, buttons, forms, filters, CSV export | `public/app.js` |
| Colours, layout, spacing, themes | `public/app.css` |
| Page title, icons, fonts, meta tags | `public/index.html` |
| Database logic, validation, API actions | `src/worker.js` |
| Tables / indexes | `schema.sql` |

Important constants at the top of `public/app.js`:
`GAS_URL` = your Worker API address, `WORKER_URL` = the Apps Script address used for the photo-download job.

## 2. Put the project on GitHub (replace everything in the old repo)

Install **Git for Windows** once, then in a folder of your choice:

```bash
git clone https://github.com/mubumubashir925-star/printo-forms-pro.git
cd printo-forms-pro
git rm -r -q .                 # removes ALL old files (old index.html, "Cloudflare Support", etc.)
```

Unzip `printo-forms-pro.zip` and copy **everything inside the unzipped folder** (`public`, `src`, `schema.sql`, `wrangler.toml` …) into this cloned folder (the `.git` folder stays), then:

```bash
git add -A
git commit -m "Restructure project: public/ + src/worker.js + schema + guide"
git push origin main
```

*No Git?* On github.com open the repo → open each old file → **Delete** (index.html, icon-192.png, icon-512.png, manifest.json, sw.js, the "Cloudflare Support" folder) → then **Add file → Upload files** and drag in the new files and folders.

## 3. Connect Cloudflare

### 3a. Frontend → Cloudflare Pages
Workers & Pages → **Create → Pages → Connect to Git** → pick this repo.

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | None |
| Build command | *(leave empty)* |
| Build output directory | `public` |

Pages may log *"wrangler.toml … does not contain pages_build_output_dir … skipping"* — that is normal (that file belongs to the API Worker).

> **Keep your existing public links.** Your forms are shared as `https://printoforms-pro.pages.dev/#/form/<slug>`.
> A Pages project that was created by **Direct Upload** cannot be switched to Git. If the existing project has no "Connect to Git" option:
> 1. Create the new Git-connected project first under a temporary name (e.g. `printoforms-pro-git`) and check that it works.
> 2. Delete the old `printoforms-pro` project, then create the Git project again with the name `printoforms-pro` — the same web address comes back.

### 3b. Backend → Cloudflare Worker `printoforms-api`
Option A — **Git deploy (recommended):** Workers & Pages → `printoforms-api` → Settings → **Builds → Connect** → pick this repo.
Build command: *(empty)* · Deploy command: `npx wrangler deploy` · Root directory: `/`.
The Worker name must stay `printoforms-api` (same as `name` in `wrangler.toml`). `keep_vars = true` keeps the variables/secrets you already set.

Option B — **Manual:** Worker → Edit code → paste the contents of `src/worker.js` → Deploy.

Check `database_id` in `wrangler.toml` against Cloudflare → D1 → `printoforms-pro` → *Database ID*.

### 3c. Worker variables / secrets
Worker → Settings → Variables and Secrets:

| Name | Type | Purpose |
|---|---|---|
| `ADMIN_PASSWORD` | Secret | admin login |
| `GAS_UPLOAD_URL` | Secret | Apps Script `/exec` URL that saves uploaded photos to Drive |
| `GOOGLE_SA_EMAIL`, `GOOGLE_SA_PRIVATE_KEY`, `DRIVE_ROOT_FOLDER_ID` | Secret | only if you use direct Drive service-account uploads (optional/legacy) |

## 4. Database
Tables: `forms`, `submissions`, `app_kv` (field presets). To create/upgrade (safe to run again):

```bash
npm install
npx wrangler login
npm run db:schema
```
or paste `schema.sql` into Cloudflare → D1 → `printoforms-pro` → **Console** (paste in parts if it complains about size; avoid blank trailing lines).

Good to know
- `forms.submission_count` is a **stored counter**. If you insert rows with SQL (bulk import), also run `UPDATE forms SET submission_count = submission_count + N WHERE slug = '…';`.
- Entry `row` numbers in the app are the permanent database ids — they never shift after a delete.
- `dup_key` (duplicate detection) is rebuilt automatically when a form's fields change or an entry is edited.
- The server returns at most **1000** entries per request; CSV export / photo download page through the rest automatically.

## 5. Daily workflow
1. Edit the file(s) → commit → `git push`.
2. Cloudflare rebuilds Pages (and the Worker, if connected) automatically.
3. Hard-refresh the site (`Ctrl + F5`) to see the change.

Local testing (optional): `npm install`, then `npm run dev:api` (Worker) and `npm run dev:web` (frontend).

## 6. Backups
- D1 **Time Travel** is automatic: restore to any minute in the last 7 days (30 on the paid plan) — D1 → `printoforms-pro` → *Time Travel*. A restore overwrites the live database, so use it only for disasters.
- Export CSV from each form regularly for long-term copies.

## 7. Troubleshooting
| Problem | Check |
|---|---|
| Blank page after deploy | Browser console (F12). Make sure `app.js` and `app.css` are in `public/` and Pages output directory is `public`. |
| "Failed to load" in admin | Worker URL in `GAS_URL` (top of `public/app.js`), Worker deployed, `ADMIN_PASSWORD` set. |
| Old screen still showing | `Ctrl + F5`; open the site once more. |
| Photos not uploading | `GAS_UPLOAD_URL` secret and the Apps Script deployment. |
| CSV phone numbers show `9.19E+11` in Excel | Fixed in export (numbers are written as text); re-export. |
