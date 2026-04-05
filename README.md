# Sales Tracker Pro 📊

A pharmacy KPI tracking PWA for Boots Alshaya — offline-first, mobile-optimized, GitHub Pages deployed.

---

## 🚀 Deploy to GitHub Pages (step by step)

### Step 1 — Create a GitHub repository

1. Go to [github.com](https://github.com) and sign in (or create a free account)
2. Click **New repository** (top right `+` button)
3. Name it: `sales-tracker-pro`
4. Set visibility: **Public** *(required for free GitHub Pages)*
5. Do **not** initialize with README (you'll upload the files directly)
6. Click **Create repository**

---

### Step 2 — Upload the files

#### Option A: GitHub web interface (easiest)
1. On your new empty repo page, click **"uploading an existing file"**
2. Drag and drop ALL files from this folder:
   - `index.html`
   - `app.js`
   - `styles.css`
   - `db.js`
   - `sw.js`
   - `manifest.json`
   - `.github/workflows/deploy.yml`
   - `icons/` folder (see Step 3 below)
3. Commit message: `Initial deployment`
4. Click **Commit changes**

#### Option B: Git command line
```bash
cd /path/to/sales-tracker
git init
git add .
git commit -m "Initial deployment"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/sales-tracker-pro.git
git push -u origin main
```

---

### Step 3 — Create the icons folder

GitHub Pages needs icons for the PWA install prompt. Create placeholder icons or use a tool:

1. In your repo, create folder `icons/`
2. Add two PNG files:
   - `icons/icon-192.png` (192×192 px)
   - `icons/icon-512.png` (512×512 px)

**Quick way:** Use [favicon.io](https://favicon.io/favicon-generator/) or [maskable.app](https://maskable.app/editor) to generate icons, download, rename, and upload.

---

### Step 4 — Enable GitHub Pages

1. In your repo → **Settings** tab → **Pages** (left sidebar)
2. Under **Source**, select **"GitHub Actions"**
3. The workflow at `.github/workflows/deploy.yml` will run automatically on every push

---

### Step 5 — Access your app

After the workflow completes (≈30 seconds):

```
https://YOUR_USERNAME.github.io/sales-tracker-pro/
```

Add to home screen on your phone for the full PWA experience.

---

## 📁 File structure

```
sales-tracker-pro/
├── index.html          ← App shell & all screens
├── app.js              ← All application logic
├── styles.css          ← All styles & CSS variables
├── db.js               ← Data layer, storage, backup, export
├── sw.js               ← Service worker (offline, midnight backup)
├── manifest.json       ← PWA manifest
├── icons/
│   ├── icon-192.png    ← PWA icon (create manually)
│   └── icon-512.png    ← PWA icon (create manually)
└── .github/
    └── workflows/
        └── deploy.yml  ← Auto-deploy to GitHub Pages
```

---

## ⚙️ Features

| Feature | Description |
|---|---|
| **Daily slot entry** | 3 time slots (12AM–6AM, 6AM–2PM, 2PM–10PM) |
| **Auto-calculations** | ATV, No7%, Conversion — calculated live |
| **KPI tracking** | Aura Score, Aura Link, IPT, CSAT |
| **Shift leaderboard** | Weekly morning/afternoon/night comparison |
| **Goal streaks** | Consecutive days at 100% with badges |
| **OCR scanner** | Improved multi-pass image + text parsing |
| **Private tracker** | Hidden off-system transaction log (clock disguise) |
| **Auto backup** | Midnight snapshot, 30-day history, restore |
| **Offline** | Full offline support via service worker |
| **Export** | CSV + JSON export for all data |
| **PWA** | Install to home screen, works like native app |

---

## 🔒 Secret tracker access

The tracker screen is hidden behind a clock mode:
1. Tap the 🕐 button in the top bar → clock appears
2. Tap the **top-right corner 5 times** → opens tracker

---

## 💾 Data storage

All data stays on the device in `localStorage`:

| Key | Contents |
|---|---|
| `stp_state_v3` | Main app state (slots, KPIs, settings) |
| `stp_tracker_v1` | Private tracker entries |
| `stp_backup_YYYY-MM-DD` | Daily midnight snapshots |
| `stp_backup_log` | Backup history index |

---

## 🔄 Updating the app

Push any change to `main` branch → GitHub Actions auto-deploys in ~30 seconds.

```bash
git add .
git commit -m "Update: describe your change"
git push
```

---

## 📱 Add to Home Screen

**iPhone/iPad (Safari):**
1. Open your GitHub Pages URL in Safari
2. Tap the Share button → "Add to Home Screen"

**Android (Chrome):**
1. Open your GitHub Pages URL in Chrome
2. Tap menu → "Add to Home Screen" or wait for the install banner
