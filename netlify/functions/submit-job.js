// netlify/functions/submit-job.js
//
// Receives the multipart upload from web/index.html, stores the file in the
// Wix Media Manager, and writes a "pending" job row into a Wix Data
// Collection called PrintJobs. The Windows print-agent (see /agent) polls
// that collection and prints new jobs automatically.
//
// Required Netlify environment variables (Site settings > Environment variables):
//   WIX_API_KEY        - API key from the Wix dashboard (Settings > API Keys)
//   WIX_SITE_ID         - your Wix site ID
//   WIX_COLLECTION_ID   - the Data Collection ID (default: "PrintJobs")
//
// Wix REST endpoints used (see https://dev.wix.com/docs/rest):
//   POST /site-media/v1/files/generate-upload-url
//   POST /wix-data/v2/items

const Busboy = require('busboy');

const WIX_API_KEY = process.env.WIX_API_KEY;
const WIX_SITE_ID = process.env.WIX_SITE_ID;
const WIX_COLLECTION_ID = process.env.WIX_COLLECTION_ID || 'PrintJobs';

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25MB, matches the UI copy

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { ok: false, error: 'Method not allowed' });
  }
  if (!WIX_API_KEY || !WIX_SITE_ID) {
    return json(500, { ok: false, error: 'Server is not configured yet (missing Wix credentials).' });
  }

  try {
    const { fields, file } = await parseMultipart(event);

    if (!file) {
      return json(400, { ok: false, error: 'No file was uploaded.' });
    }
    if (file.content.length > MAX_FILE_BYTES) {
      return json(400, { ok: false, error: 'File is too large (25MB max).' });
    }

    // 1. Ask Wix for a one-time upload URL for this file.
    const uploadUrlRes = await fetch('https://www.wixapis.com/site-media/v1/files/generate-upload-url', {
      method: 'POST',
      headers: wixHeaders(),
      body: JSON.stringify({
        mimeType: file.mimeType || 'application/octet-stream',
        fileName: file.filename
      })
    });
    const uploadUrlData = await uploadUrlRes.json();
    if (!uploadUrlRes.ok || !uploadUrlData.uploadUrl) {
      throw new Error('Could not get a Wix upload URL: ' + JSON.stringify(uploadUrlData));
    }

    // 2. Upload the actual file bytes to that URL.
    const uploadRes = await fetch(uploadUrlData.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.mimeType || 'application/octet-stream' },
      body: file.content
    });
    const uploadResult = await uploadRes.json();
    if (!uploadRes.ok) {
      throw new Error('Wix file upload failed: ' + JSON.stringify(uploadResult));
    }

    const uploadedFile = uploadResult.file || (uploadResult.files && uploadResult.files[0]);
    const fileUrl = uploadedFile && (uploadedFile.url || uploadedFile.downloadUrl);
    if (!fileUrl) {
      throw new Error('Wix did not return a file URL: ' + JSON.stringify(uploadResult));
    }

    // 3. Create the print-job record in the PrintJobs Data Collection.
    const orderNo = Date.now() % 1000; // simple rolling ticket number for the customer
    const insertRes = await fetch('https://www.wixapis.com/wix-data/v2/items', {
      method: 'POST',
      headers: wixHeaders(),
      body: JSON.stringify({
        dataCollectionId: WIX_COLLECTION_ID,
        dataItem: {
          data: {
            fileName: file.filename,
            fileUrl,
            fileId: (uploadedFile && uploadedFile.id) || '',
            paperSize: fields.paperSize || 'A4',
            colorMode: fields.colorMode || 'bw',
            pages: parseInt(fields.pages, 10) || 1,
            copies: parseInt(fields.copies, 10) || 1,
            status: 'pending',
            orderNo
          }
        }
      })
    });
    const insertData = await insertRes.json();
    if (!insertRes.ok) {
      throw new Error('Could not save the print job: ' + JSON.stringify(insertData));
    }

    return json(200, { ok: true, orderNo });
  } catch (err) {
    console.error(err);
    return json(500, { ok: false, error: 'Upload failed. Please try again or ask the counter for help.' });
  }
};

function wixHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': WIX_API_KEY,
    'wix-site-id': WIX_SITE_ID
  };
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  };
}

// Parses the multipart/form-data body Netlify hands us (base64 when binary).
function parseMultipart(event) {
  return new Promise((resolve, reject) => {
    const contentType = event.headers['content-type'] || event.headers['Content-Type'];
    const busboy = Busboy({ headers: { 'content-type': contentType } });

    const fields = {};
    let file = null;

    busboy.on('field', (name, val) => { fields[name] = val; });

    busboy.on('file', (name, stream, info) => {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        file = {
          filename: info.filename,
          mimeType: info.mimeType,
          content: Buffer.concat(chunks)
        };
      });
    });

    busboy.on('error', reject);
    busboy.on('finish', () => resolve({ fields, file }));

    const bodyBuffer = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64')
      : Buffer.from(event.body, 'utf8');
    busboy.end(bodyBuffer);
  });
}
