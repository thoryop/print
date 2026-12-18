// agent/print-agent.js
//
// Runs on the shop's Windows PC. Every few seconds it asks Wix Data for
// print jobs with status "pending", downloads the file, prints it, then:
//   - SUCCESS: permanently deletes the file from Wix Media + the job row
//   - FAILURE: marks the job "error" and keeps it for FAILED_KEEP_HOURS
//              (default 12), then deletes the file + job row automatically.
//
// Setup: see README.md (Node 18+, npm install, copy .env.example to .env).

require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { print } = require('pdf-to-printer');

const WIX_API_KEY = process.env.WIX_API_KEY;
const WIX_SITE_ID = process.env.WIX_SITE_ID;
const WIX_COLLECTION_ID = process.env.WIX_COLLECTION_ID || 'PrintJobs';
const PRINTER_NAME = process.env.PRINTER_NAME || undefined;
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || '5000', 10);
const FAILED_KEEP_HOURS = parseFloat(process.env.FAILED_KEEP_HOURS || '12');
const CLEANUP_EVERY_MS = 10 * 60 * 1000;

if (!WIX_API_KEY || !WIX_SITE_ID) {
  console.error('Missing WIX_API_KEY or WIX_SITE_ID. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Safety net: if Wix refuses a status update, never re-print the same job in a loop.
const failedInMemory = new Map(); // jobId -> ms timestamp

function wixHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': WIX_API_KEY,
    'wix-site-id': WIX_SITE_ID
  };
}

async function queryJobs(status, limit = 20) {
  const res = await fetch('https://www.wixapis.com/wix-data/v2/items/query', {
    method: 'POST',
    headers: wixHeaders(),
    body: JSON.stringify({
      dataCollectionId: WIX_COLLECTION_ID,
      query: { filter: { status }, paging: { limit } }
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Query failed: ' + JSON.stringify(data));
  return data.dataItems || [];
}

// Partial update (Wix "Patch Data Item"): only the listed fields change.
async function patchJob(itemId, fields) {
  const res = await fetch(`https://www.wixapis.com/wix-data/v2/items/${itemId}`, {
    method: 'PATCH',
    headers: wixHeaders(),
    body: JSON.stringify({
      dataCollectionId: WIX_COLLECTION_ID,
      patch: {
        dataItemId: itemId,
        fieldModifications: Object.entries(fields).map(([fieldPath, value]) => ({
          fieldPath,
          action: 'SET_FIELD',
          setFieldOptions: { value }
        }))
      }
    })
  });
  if (!res.ok) {
    console.error(`Could not update job ${itemId}:`, await res.text());
    return false;
  }
  return true;
}

async function deleteJobRow(itemId) {
  const res = await fetch(
    `https://www.wixapis.com/wix-data/v2/items/${itemId}?dataCollectionId=${encodeURIComponent(WIX_COLLECTION_ID)}`,
    { method: 'DELETE', headers: wixHeaders() }
  );
  if (!res.ok) console.error(`Could not delete job row ${itemId}:`, await res.text());
  return res.ok;
}

async function deleteMediaFile(fileId) {
  if (!fileId) {
    console.warn('No fileId stored for this job; file left in Wix Media Manager.');
    return false;
  }
  const res = await fetch('https://www.wixapis.com/site-media/v1/bulk/files/delete', {
    method: 'POST',
    headers: wixHeaders(),
    body: JSON.stringify({ fileIds: [fileId], permanent: true })
  });
  if (!res.ok) console.error(`Could not delete media file ${fileId}:`, await res.text());
  return res.ok;
}

// Removes everything stored about a job: the uploaded file and the job row.
async function purgeJob(job) {
  await deleteMediaFile(job.data.fileId);
  await deleteJobRow(job.id);
  failedInMemory.delete(job.id);
}

async function downloadToTemp(url, fileName) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const safeName = `printjob-${Date.now()}-${fileName.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
  const filePath = path.join(os.tmpdir(), safeName);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

async function processJob(job) {
  const data = job.data;
  console.log(`Printing order #${data.orderNo}: ${data.fileName} (${data.paperSize}, ${data.copies} copies)`);

  let filePath;
  try {
    filePath = await downloadToTemp(data.fileUrl, data.fileName);
    await print(filePath, {
      printer: PRINTER_NAME,
      copies: data.copies || 1,
      paperSize: data.paperSize || 'A4',
      silent: true
    });
    console.log(`Printed order #${data.orderNo}. Deleting customer data.`);
    await purgeJob(job); // success: delete immediately
  } catch (err) {
    console.error(`Failed order #${data.orderNo}:`, err.message);
    failedInMemory.set(job.id, Date.now());
    await patchJob(job.id, {
      status: 'error',
      errorMessage: String(err.message).slice(0, 300),
      failedAt: new Date().toISOString()
    });
  } finally {
    if (filePath) fs.unlink(filePath, () => {}); // always remove the local temp copy
  }
}

function readDate(v) {
  if (!v) return null;
  const raw = typeof v === 'object' && v.$date ? v.$date : v;
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? null : t;
}

// Deletes failed jobs (file + row) once they're older than FAILED_KEEP_HOURS.
async function cleanupExpiredFailures() {
  try {
    const failed = await queryJobs('error', 50);
    const cutoff = Date.now() - FAILED_KEEP_HOURS * 3600 * 1000;
    for (const job of failed) {
      const failedAt =
        readDate(job.data.failedAt) ||
        failedInMemory.get(job.id) ||
        readDate(job.data._updatedDate) ||
        readDate(job.data._createdDate);
      if (failedAt && failedAt < cutoff) {
        console.log(`Deleting expired failed job #${job.data.orderNo} (older than ${FAILED_KEEP_HOURS}h)`);
        await purgeJob(job);
      }
    }
  } catch (err) {
    console.error('Cleanup error:', err.message);
  }
}

async function pollLoop() {
  try {
    const jobs = await queryJobs('pending');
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

console.log(`Print agent running. Watching "${WIX_COLLECTION_ID}" every ${POLL_INTERVAL_MS / 1000}s.`);
console.log(`Printed jobs are deleted at once; failed jobs are kept ${FAILED_KEEP_HOURS}h then deleted.`);
console.log(PRINTER_NAME ? `Printer: ${PRINTER_NAME}` : 'Printer: system default');
pollLoop();
cleanupExpiredFailures();
setInterval(cleanupExpiredFailures, CLEANUP_EVERY_MS);
