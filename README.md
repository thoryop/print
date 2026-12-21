# QuickPrint: counter print kiosk

Customer scans your QR code, uploads a PDF/JPG/PNG, picks paper size, pages and
copies. The job is stored on YOUR Netlify site (Netlify Blobs, built in, no extra
account). A program on your Windows shop PC checks for new jobs every few seconds
and prints them automatically. After printing, the customer's file is deleted.
Failed jobs are kept 12 hours, then deleted automatically.

## 1. GitHub
Upload everything in this folder to your repo (web, netlify, agent, package.json,
netlify.toml). Netlify redeploys by itself.

## 2. Netlify
Site configuration -> Environment variables -> add:
- AGENT_SECRET = a password you choose (long and random). Use the same one on the shop PC.
- FAILED_KEEP_HOURS = 12 (optional)
Then Deploys -> Trigger deploy.

## 3. Shop PC (Windows)
1. Install Node.js LTS from nodejs.org.
2. Put the `agent` folder on the PC. Inside it, create a file named `.env`:
   SITE_URL=https://your-site-name.netlify.app
   AGENT_SECRET=the same password as in Netlify
3. Double-click `start-print-agent.bat` and keep the window open.

## Notes
- Max upload is 4MB per file (Netlify function limit).
- Paper size and copies are passed to the printer driver; test each size once.
- Cleanup of old failed jobs runs whenever the agent checks for jobs.
