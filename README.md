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
- Customers can upload one PDF, or up to 12 JPG/PNG images. For images they choose
  "Fit to page" (each image on its own page, nothing cropped) or "Several on one page"
  (ID/Aadhaar card size, passport photo, A6, A5, equal split, or their own mm size), with a
  live preview. The page is built in the browser (web/layout.js) and uploaded as one PDF.
- PDFs print with "Fit to page" by default so nothing is cut off; "Actual size" is optional.
- Both sides: customers can choose one side, or both sides (flip like a book / notepad).
  Set DUPLEX_PRINTERS in the agent's .env to the printers that can do it; two-sided jobs only
  go to those, and wait if they are busy.
- Max upload is 4MB per file (Netlify function limit). Images are compressed automatically.
- Two printers: set PRINTER_COLOR (color + B&W) and PRINTER_BW (laser) in the agent's .env.
  Color jobs use the color printer; B&W jobs use the laser first, then the color printer if
  the laser is busy. If the right printer is busy or offline, the job waits for a free one.
- Paper size and copies are passed to the printer driver; test each size once.
- Cleanup of old failed jobs runs whenever the agent checks for jobs.
