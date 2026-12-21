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
const { print } = require('pdf-to-printer');

const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '');
const AGENT_SECRET = process.env.AGENT_SECRET;
const PRINTER_NAME = process.env.PRINTER_NAME || undefined; // blank = Windows default printer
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

async function processJob(job) {
  console.log(`Printing order #${job.orderNo}: ${job.fileName} (${job.paperSize}, ${job.copies} copies)`);
  let filePath;
  try {
    filePath = await downloadToTemp(job);
    await print(filePath, {
      printer: PRINTER_NAME,
      copies: job.copies || 1,
      paperSize: job.paperSize || 'A4',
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
    for (const job of jobs) {
      if (failedInMemory.has(job.id)) continue;
      await processJob(job); // one at a time keeps print order predictable
    }
  } catch (err) {
    console.error('Poll error:', err.message);
  } finally {
    setTimeout(pollLoop, POLL_INTERVAL_MS);
  }
}

console.log(`Print agent running. Checking ${SITE_URL} every ${POLL_INTERVAL_MS / 1000}s.`);
console.log(PRINTER_NAME ? `Printer: ${PRINTER_NAME}` : 'Printer: Windows default printer');
pollLoop();
