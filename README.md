# QuickPrint — counter print kiosk

A customer uploads a file from their phone (scan a QR code at your counter →
opens this page), picks paper size / pages / copies, and hits **Send to
printer**. The file lands in your Wix site's storage, and a small program
running on your Windows PC ("the agent") notices the new job and prints it
automatically — no clicking required at your end.

```
Customer's phone  →  Netlify site (web/)  →  Netlify function  →  Wix
                                                                     ↑ polls
                                                          Windows PC (agent/) → Printer
```

**Why it's built this way:** a website by itself (even hosted on Netlify)
cannot reach into your PC and control your printer — browsers block silent
printing for security. The `agent/` program is the piece that actually talks
to your printer, and it has to run on your PC, not "in the cloud."

---

## 1. Set up Wix (storage for jobs + files)

1. Create a free Wix site if you don't have one (wix.com). You don't need to
   publish it or build any pages — it's just being used as a database.
2. Turn on the code/dev features so the Data APIs are enabled: **Wix
   dashboard → Settings → enable "Dev Mode" / Wix Studio's code editor once.**
3. Create a Data Collection:
   - **Dashboard → CMS (Content Manager) → Create Collection**
   - Name/ID it exactly `PrintJobs`
   - Add these fields: `fileName` (Text), `fileUrl` (Text), `paperSize`
     (Text), `colorMode` (Text), `pages` (Number), `copies` (Number),
     `status` (Text), `orderNo` (Number), `errorMessage` (Text), `fileId` (Text), `failedAt` (Text)
   - Under the collection's permissions, allow read/write for **Admin / API
     key** (you don't need public permissions — the Netlify function and the
     agent both authenticate with your API key).
4. Get your credentials:
   - **Dashboard → Settings → API Keys → Create API Key** — copy the key
   - **Dashboard → Settings → General → Site ID** — copy the ID
   - Keep both secret; you'll paste them into Netlify and into the agent's
     `.env` file, never into the front-end code.

## 2. Put this code on GitHub

```bash
cd print-shop
git init
git add .
git commit -m "QuickPrint kiosk"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

## 3. Deploy the customer page + upload function to Netlify

1. [netlify.com](https://netlify.com) → **Add new site → Import an existing
   project** → pick your GitHub repo.
2. Build settings are already set by `netlify.toml` (publish dir `web`,
   functions dir `netlify/functions`) — just click **Deploy**.
3. After the first deploy, go to **Site configuration → Environment
   variables** and add:
   - `WIX_API_KEY`
   - `WIX_SITE_ID`
   - `WIX_COLLECTION_ID` = `PrintJobs`
4. Redeploy (Netlify does this automatically after saving env vars, or click
   **Trigger deploy**).
5. Your kiosk page is now live at `https://<your-site-name>.netlify.app`.
   Make a QR code that points to it (any free QR generator) and put it on
   your counter.

## 4. Set up the print agent on your Windows PC

1. Install [Node.js](https://nodejs.org) (LTS version) if it isn't already.
2. Copy the whole `agent/` folder onto the shop PC (or just clone the repo
   there too).
3. Open a terminal in that folder:
   ```bash
   cd agent
   npm install
   copy .env.example .env
   ```
4. Edit `.env` and fill in `WIX_API_KEY`, `WIX_SITE_ID`, and optionally
   `PRINTER_NAME` (leave blank to use the Windows default printer).
5. Start it:
   ```bash
   node print-agent.js
   ```
   You should see `Print agent running...`. Submit a test job from the
   kiosk page on your phone — within a few seconds it should print.

### Make it start automatically with Windows

So you don't have to open a terminal every morning:

1. Open **Task Scheduler → Create Task**.
2. **General tab:** name it "Print Agent", check "Run whether user is logged
   on or not".
3. **Triggers tab:** New → "At log on".
4. **Actions tab:** New → Program/script: `node.exe`, Arguments:
   `print-agent.js`, "Start in": the full path to your `agent` folder.
5. Save. It'll now start silently every time the PC boots.

---

## Notes and limits

- **File types:** the kiosk accepts PDF, JPG, and PNG. `pdf-to-printer`
  (used by the agent) can print both directly.
- **Paper size:** the agent passes your selection to the printer driver via
  `paperSize`. If your printer doesn't support a size, it'll fall back to
  its own default — test each size once with your printer.
- **"Pages" field:** this is what the customer *tells you* their document is
  (handy for pricing at the counter); the printer always prints the actual
  document, page by page, based on what's really in the file.
- **File size limit:** 25MB per upload (edit `MAX_FILE_BYTES` in
  `netlify/functions/submit-job.js` to change it).
- **Privacy / auto-delete:** after a successful print, the agent permanently
  deletes the customer's file and job record right away. If printing fails,
  the job is kept for 12 hours (change `FAILED_KEEP_HOURS` in `.env`) and then
  deleted automatically. The agent must be running for cleanup to happen.
  Your Wix API key needs Media (manage) and Data (write) permissions.
- The Wix Data REST API is in developer preview and can change — if a call
  starts failing, check https://dev.wix.com/docs/rest for the latest shape.
