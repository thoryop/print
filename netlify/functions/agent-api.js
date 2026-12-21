// netlify/functions/agent-api.js
// Used ONLY by the print agent on the shop PC. Protected by AGENT_SECRET.
//   GET  ?action=pending        -> list jobs waiting to print (also deletes expired failed jobs)
//   GET  ?action=file&id=ID     -> download the file for a job
//   POST ?action=done&id=ID     -> job printed: delete file + job
//   POST ?action=failed&id=ID   -> job failed: keep it FAILED_KEEP_HOURS (default 12), then auto-delete

const crypto = require('crypto');

const SECRET = process.env.AGENT_SECRET;
const KEEP_HOURS = parseFloat(process.env.FAILED_KEEP_HOURS || '12');

exports.handler = async (event) => {
  if (!SECRET) return json(500, { error: 'AGENT_SECRET is not set in Netlify.' });

  const given = event.headers['x-agent-secret'] || event.headers['X-Agent-Secret'] || '';
  if (!safeEqual(given, SECRET)) return json(401, { error: 'Wrong secret.' });

  try {
    const { connectLambda, getStore } = await import('@netlify/blobs');
    connectLambda(event);
    const jobs = getStore('jobs');
    const files = getStore('files');

    const q = event.queryStringParameters || {};
    const action = q.action;
    const id = q.id;
    if (id && !/^[a-z0-9-]+$/i.test(id)) return json(400, { error: 'Bad id.' });

    if (action === 'pending' && event.httpMethod === 'GET') {
      const { blobs } = await jobs.list();
      const pending = [];
      const cutoff = Date.now() - KEEP_HOURS * 3600 * 1000;
      for (const b of blobs.slice(0, 100)) {
        const job = await jobs.get(b.key, { type: 'json' });
        if (!job) continue;
        if (job.status === 'pending') {
          pending.push({ id: b.key, ...job });
        } else if (job.status === 'error') {
          const t = new Date(job.failedAt || job.createdAt).getTime();
          if (!Number.isNaN(t) && t < cutoff) {
            await files.delete(b.key);
            await jobs.delete(b.key);
          }
        }
      }
      pending.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      return json(200, { jobs: pending });
    }

    if (action === 'file' && id && event.httpMethod === 'GET') {
      const ab = await files.get(id, { type: 'arrayBuffer' });
      if (!ab) return json(404, { error: 'File not found.' });
      return {
        statusCode: 200,
        isBase64Encoded: true,
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(ab).toString('base64')
      };
    }

    if (action === 'done' && id && event.httpMethod === 'POST') {
      await files.delete(id);
      await jobs.delete(id);
      return json(200, { ok: true });
    }

    if (action === 'failed' && id && event.httpMethod === 'POST') {
      const job = await jobs.get(id, { type: 'json' });
      if (job) {
        let message = '';
        try { message = String(JSON.parse(event.body || '{}').message || '').slice(0, 300); } catch (e) {}
        await jobs.setJSON(id, { ...job, status: 'error', errorMessage: message, failedAt: new Date().toISOString() });
      }
      return json(200, { ok: true });
    }

    return json(400, { error: 'Unknown action.' });
  } catch (err) {
    console.error(err);
    return json(500, { error: 'Server error: ' + String(err.message).slice(0, 200) });
  }
};

function json(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
