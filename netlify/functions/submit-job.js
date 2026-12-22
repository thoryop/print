// netlify/functions/submit-job.js
// Receives the customer's upload and stores the file + job in Netlify Blobs
// (Netlify's built-in storage, no extra account or API key needed).

const Busboy = require('busboy');

const MAX_FILE_BYTES = 4 * 1024 * 1024; // Netlify functions accept ~6MB bodies
const ALLOWED_EXT = ['.pdf', '.jpg', '.jpeg', '.png'];

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { ok: false, error: 'Method not allowed' });
  }

  try {
    const { connectLambda, getStore } = await import('@netlify/blobs');
    connectLambda(event);

    const { fields, file } = await parseMultipart(event);
    if (!file || !file.content.length) {
      return json(400, { ok: false, error: 'No file was uploaded.' });
    }
    if (file.content.length > MAX_FILE_BYTES) {
      return json(400, { ok: false, error: 'File is too large (4MB max).' });
    }
    const name = file.filename || 'document';
    const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      return json(400, { ok: false, error: 'Please upload a PDF, JPG or PNG file.' });
    }

    const jobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const orderNo = Date.now() % 1000;
    const files = getStore('files');
    const jobs = getStore('jobs');

    const ab = file.content.buffer.slice(
      file.content.byteOffset,
      file.content.byteOffset + file.content.byteLength
    );
    await files.set(jobId, ab); // file first, so the agent never sees a job without its file
    await jobs.setJSON(jobId, {
      fileName: name,
      paperSize: fields.paperSize || 'A4',
      colorMode: fields.colorMode || 'bw',
      sides: ['duplexlong', 'duplexshort'].includes(fields.sides) ? fields.sides : 'simplex', // simplex = one side
      scaleMode: fields.scaleMode === 'noscale' ? 'noscale' : 'fit', // fit = shrink to the page so nothing is cropped
      pages: parseInt(fields.pages, 10) || 1,
      copies: parseInt(fields.copies, 10) || 1,
      status: 'pending',
      orderNo,
      createdAt: new Date().toISOString()
    });

    return json(200, { ok: true, orderNo });
  } catch (err) {
    console.error(err);
    return json(500, { ok: false, error: 'Upload failed. Please try again or ask at the counter.' });
  }
};

function json(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function parseMultipart(event) {
  return new Promise((resolve, reject) => {
    const contentType = event.headers['content-type'] || event.headers['Content-Type'];
    const busboy = Busboy({ headers: { 'content-type': contentType } });
    const fields = {};
    let file = null;
    busboy.on('field', (n, v) => { fields[n] = v; });
    busboy.on('file', (n, stream, info) => {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => {
        file = { filename: info.filename, mimeType: info.mimeType, content: Buffer.concat(chunks) };
      });
    });
    busboy.on('error', reject);
    busboy.on('finish', () => resolve({ fields, file }));
    busboy.end(event.isBase64Encoded ? Buffer.from(event.body, 'base64') : Buffer.from(event.body, 'utf8'));
  });
}
