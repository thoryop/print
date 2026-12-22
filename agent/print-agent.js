// agent/print-agent.js
// Runs on the shop's Windows PC. Every few seconds it asks YOUR Netlify site for
// new print jobs, downloads each file, prints it, then tells the site it's done
// (the site then deletes the customer's file). Failed jobs are kept 12 hours, then
// deleted automatically by the site.
//
// Start it with start-print-agent.bat (do not double-click this .js file).

require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { print } = require('pdf-to-printer');
const execFileAsync = promisify(execFile);

const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '');
const AGENT_SECRET = process.env.AGENT_SECRET;
// Printer setup. Leave all blank to use the Windows default printer for everything.
//   PRINTER_COLOR = printer that can print color (also does black & white)
//   PRINTER_BW    = black & white only printer (e.g. a laser). Used first for B&W jobs.
const PRINTER_COLOR = process.env.PRINTER_COLOR || process.env.PRINTER_NAME || undefined;
const PRINTER_BW = process.env.PRINTER_BW || undefined;
// Printers that can print on both sides of the paper (comma separated, exact Windows names).
// Leave blank if all of your printers can do it.
const DUPLEX_PRINTERS = (process.env.DUPLEX_PRINTERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const canDuplex = (name) => DUPLEX_PRINTERS.length === 0 || DUPLEX_PRINTERS.includes(String(name).toLowerCase());
const warnedDuplex = new Set();
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || '5000', 10);

if (!SITE_URL || SITE_URL.includes('YOUR-SITE') || !AGENT_SECRET) {
  console.error('Please open the .env file and set SITE_URL (your Netlify address) and AGENT_SECRET.');
  process.exit(1);
}

const API = SITE_URL + '/.netlify/functions/agent-api';
const headers = { 'x-agent-secret': AGENT_SECRET };
const failedInMemory = new Set(); // never re-print a job that failed, even if the server is slow to update

async function api(action, { id, method = 'GET', body } = {}) {
  const url = `${API}?action=${action}` + (id ? `&id=${encodeURIComponent(id)}` : '');
  const res = await fetch(url, {
    method,
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    let text = '';
    try { text = await res.text(); } catch (e) {}
    throw new Error(`${action} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return res;
}

async function downloadToTemp(job) {
  const res = await api('file', { id: job.id });
  const buffer = Buffer.from(await res.arrayBuffer());
  const ext = path.extname(job.fileName || '') || '.pdf';
  const filePath = path.join(os.tmpdir(), `printjob-${job.id}${ext}`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}


// ---- Choosing a free printer -------------------------------------------------
const BAD_STATUS = ['offline', 'paused', 'error', 'paperjam', 'paperout', 'notoner', 'dooropen',
  'dooropen', 'userintervention', 'notavailable', 'outofmemory', 'serverunknown', 'pendingdeletion'];

// A printer is "free" when it is online and has nothing waiting in its Windows print queue.
// If Windows can't tell us, we assume it is free rather than blocking the job forever.
async function isFree(name) {
  const safe = String(name).replace(/'/g, "''");
  const cmd = `$p = Get-Printer -Name '${safe}' -ErrorAction Stop; ` +
    `$c = (Get-PrintJob -PrinterName '${safe}' -ErrorAction SilentlyContinue | Measure-Object).Count; ` +
    `"$($p.PrinterStatus)|$c"`;
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', cmd], { timeout: 10000 });
    const [status, count] = String(stdout).trim().split('|');
    if (BAD_STATUS.includes(String(status).toLowerCase())) return false;
    return (parseInt(count, 10) || 0) === 0;
  } catch (err) {
    console.warn(`Could not check printer "${name}" (${err.message.split('\n')[0]}). Assuming it is free.`);
    return true;
  }
}

// Returns { name, sides } for the printer to use now, or null if every suitable printer is busy.
// name === undefined means "Windows default printer".
async function choosePrinter(job) {
  const wantsColor = job.colorMode === 'color';
  const wanted = wantsColor ? [PRINTER_COLOR] : [PRINTER_BW, PRINTER_COLOR];
  let candidates = [...new Set(wanted.filter(Boolean))];
  let sides = job.sides === 'duplexlong' || job.sides === 'duplexshort' ? job.sides : 'simplex';

  // Two-sided jobs only go to printers that can do it. If none can, print one-sided rather than fail.
  if (sides !== 'simplex' && candidates.length) {
    const capable = candidates.filter(canDuplex);
    if (capable.length) {
      candidates = capable;
    } else {
      if (!warnedDuplex.has(job.id)) {
        warnedDuplex.add(job.id);
        console.warn(`No printer listed in DUPLEX_PRINTERS fits order #${job.orderNo}; printing it on one side.`);
      }
      sides = 'simplex';
    }
  }

  if (candidates.length === 0) return { name: undefined, sides };
  for (const name of candidates) {
    if (await isFree(name)) return { name, sides };
  }
  return null;
}

async function processJob(job, printerName, sides) {
  console.log(`Printing order #${job.orderNo}: ${job.fileName} (${job.paperSize}, ${job.copies} copies, ${job.colorMode === 'color' ? 'color' : 'black & white'}, ${sides === 'simplex' ? 'one side' : 'both sides'}) on ${printerName || 'the Windows default printer'}`);
  let filePath;
  try {
    filePath = await downloadToTemp(job);
    await print(filePath, {
      printer: printerName,
      copies: job.copies || 1,
      paperSize: job.paperSize || 'A4',
      monochrome: job.colorMode !== 'color', // black & white unless the customer chose Color
      side: sides || 'simplex', // simplex = one side, duplexlong / duplexshort = both sides
      scale: job.scaleMode === 'noscale' ? 'noscale' : 'fit', // fit = nothing gets cropped; noscale = exact size
      silent: true
    });
    console.log(`Printed order #${job.orderNo}. Deleting customer data.`);
    await api('done', { id: job.id, method: 'POST' });
  } catch (err) {
    console.error(`Failed order #${job.orderNo}:`, err.message);
    failedInMemory.add(job.id);
    try { await api('failed', { id: job.id, method: 'POST', body: { message: err.message } }); }
    catch (e) { console.error('Could not report the failure:', e.message); }
  } finally {
    if (filePath) fs.unlink(filePath, () => {});
  }
}

async function pollLoop() {
  try {
    const res = await api('pending');
    const { jobs } = await res.json();
    let waiting = 0;
    for (const job of jobs) {
      if (failedInMemory.has(job.id)) continue;
      const choice = await choosePrinter(job);
      if (!choice) { waiting++; continue; } // no suitable printer is free yet; try again next check
      await processJob(job, choice.name, choice.sides); // one at a time keeps print order predictable
    }
    if (waiting && !pollLoop.wasWaiting) console.log(`Waiting for a free printer (${waiting} job${waiting > 1 ? 's' : ''} queued)...`);
    pollLoop.wasWaiting = waiting > 0;
  } catch (err) {
    console.error('Poll error:', err.message);
  } finally {
    setTimeout(pollLoop, POLL_INTERVAL_MS);
  }
}

console.log(`Print agent running. Checking ${SITE_URL} every ${POLL_INTERVAL_MS / 1000}s.`);
if (PRINTER_COLOR || PRINTER_BW) {
  console.log(`Color printer: ${PRINTER_COLOR || '(Windows default)'}`);
  console.log(`Black & white printer: ${PRINTER_BW || '(same as color printer)'}`);
} else {
  console.log('Printer: Windows default printer');
}
if (require.main === module) pollLoop();
module.exports = { choosePrinter, isFree };
