'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStore } = require('./store');

function loadEnvFiles() {
  for (const fname of ['.env.local', '.env']) {
    const fpath = path.join(__dirname, fname);
    try {
      const content = fs.readFileSync(fpath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!(key in process.env)) {
          process.env[key] = val;
        }
      }
    } catch {
      // ignore missing env file
    }
  }
}

loadEnvFiles();

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const WEB_BUNDLE_FILES = [
  'index.html',
  'styles.css',
  'app.js',
  'quotation-calc.js',
  'pdf-export.js',
  'icon.svg',
  'manifest.json',
];

function computeWebBundleVersion() {
  const hash = crypto.createHash('sha256');
  for (const rel of WEB_BUNDLE_FILES) {
    const filePath = path.join(PUBLIC_DIR, rel);
    hash.update(rel);
    hash.update('\n');
    try {
      const content = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
      hash.update(content);
    } catch {
      hash.update('MISSING');
    }
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 16);
}

function readAppVersionMeta() {
  let meta = {
    versionCode: 1,
    versionName: '1.0.0',
    apkName: 'Kashish-Quotation.apk',
    releaseNotes: '',
  };
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'app-version.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      meta = { ...meta, ...parsed };
    }
  } catch {
    // fallback to defaults
  }
  const apkName = path.basename(String(meta.apkName || 'Kashish-Quotation.apk'));
  const apkPath = path.join(__dirname, apkName);
  let apkAvailable = false;
  let apkSizeBytes = 0;
  try {
    const st = fs.statSync(apkPath);
    if (st.isFile() && st.size > 0) {
      apkAvailable = true;
      apkSizeBytes = st.size;
    }
  } catch {
    // apk not bundled on disk
  }
  return {
    versionCode: Number(meta.versionCode || 1),
    versionName: String(meta.versionName || '1.0.0'),
    apkName,
    releaseNotes: String(meta.releaseNotes || ''),
    apkAvailable,
    apkSizeBytes,
    apkUrl: '/download/app.apk',
    webVersion: computeWebBundleVersion(),
    webFiles: WEB_BUNDLE_FILES,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getLanUrls(port) {
  const ifaces = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function createQuotationServer(options = {}) {
  const store = createStore(options);
  const ready = store.init();
  const sseClients = new Set();

  function broadcast(eventName, payload) {
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(msg);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }
      try {
        await ready;

        if (req.method === 'GET' && pathname === '/api/health') {
          sendJson(res, 200, { ok: true, mode: store.mode });
          return;
        }

        if (req.method === 'GET' && pathname === '/api/app-version') {
          sendJson(res, 200, readAppVersionMeta());
          return;
        }

        if (req.method === 'GET' && pathname === '/api/network-info') {
          const addr = server.address();
          const activePort = (addr && typeof addr === 'object' && addr.port) || PORT;
          sendJson(res, 200, {
            port: activePort,
            mode: store.mode,
            urls: getLanUrls(activePort),
          });
          return;
        }

        if (req.method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*',
          });
          res.write(': connected\n\n');
          sseClients.add(res);
          const ping = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              clearInterval(ping);
              sseClients.delete(res);
            }
          }, 25000);
          ping.unref();
          req.on('close', () => {
            clearInterval(ping);
            sseClients.delete(res);
          });
          return;
        }

        if (req.method === 'GET' && pathname === '/api/sync') {
          const snap = await store.getSnapshot();
          sendJson(res, 200, { ...snap, mode: store.mode });
          return;
        }

        if (req.method === 'POST' && pathname === '/api/bootstrap') {
          const body = await readJsonBody(req);
          const preExisting = await store.getSnapshot();
          if (preExisting.resetEpoch && String(body.resetEpoch || '') !== String(preExisting.resetEpoch)) {
            sendJson(res, 200, { ...preExisting, mode: store.mode, resetRequired: true });
            return;
          }
          if (body.minCounter) {
            await store.ensureMinCounter(body.minCounter);
          }
          const existing = await store.getSnapshot();
          const existingQuoteNos = new Set(existing.quotations.map((q) => String(q.quoteNo)));
          for (const q of Array.isArray(body.quotations) ? body.quotations : []) {
            if (q && q.quoteNo && !existingQuoteNos.has(String(q.quoteNo))) {
              await store.upsertQuotation(q);
            }
          }
          const existingCustomerNames = new Set(
            existing.customers.map((c) => String(c.name || '').trim().toLowerCase())
          );
          for (const c of Array.isArray(body.customers) ? body.customers : []) {
            const norm = String((c && c.name) || '').trim().toLowerCase();
            if (norm && !existingCustomerNames.has(norm)) {
              await store.upsertCustomer(c);
            }
          }
          const finalSnap = await store.getSnapshot();
          sendJson(res, 200, { ...finalSnap, mode: store.mode });
          return;
        }

        if (req.method === 'POST' && pathname === '/api/counter/next') {
          const result = await store.allocateNextQuoteNo();
          broadcast('counter_updated', result);
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && pathname === '/api/reset') {
          const result = await store.resetAll();
          broadcast('app_reset', result);
          sendJson(res, 200, { ...result, mode: store.mode });
          return;
        }

        if (req.method === 'POST' && pathname === '/api/quotations/create') {
          const body = await readJsonBody(req);
          const result = await store.createCommittedQuotation(body || {});
          broadcast('quotations_updated', {
            quotations: result.quotations,
            deletedQuotations: result.deletedQuotations,
            lastQuoteNo: result.lastQuoteNo,
          });
          broadcast('counter_updated', {
            quoteNo: result.quotation && result.quotation.quoteNo,
            lastQuoteNo: result.lastQuoteNo,
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && pathname === '/api/quotations') {
          const body = await readJsonBody(req);
          const rawNo = String((body && body.quoteNo) || '').trim();
          const result =
            !rawNo || rawNo.toLowerCase() === 'draft'
              ? await store.createCommittedQuotation(body || {})
              : await store.upsertQuotation(body);
          broadcast('quotations_updated', {
            quotations: result.quotations,
            deletedQuotations: result.deletedQuotations,
            lastQuoteNo: result.lastQuoteNo,
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/quotations/')) {
          const quoteNo = decodeURIComponent(pathname.slice('/api/quotations/'.length));
          const result = await store.deleteQuotation(quoteNo);
          broadcast('quotations_updated', {
            quotations: result.quotations,
            deletedQuotations: result.deletedQuotations,
            lastQuoteNo: result.lastQuoteNo,
            deletedQuoteNo: result.deletedQuoteNo || quoteNo,
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && pathname === '/api/deleted-quotations/delete-bulk') {
          const body = await readJsonBody(req);
          const ids = Array.isArray(body && body.ids) ? body.ids : [];
          const result = await store.permanentlyDeleteQuotations(ids);
          broadcast('deleted_quotations_updated', { deletedQuotations: result.deletedQuotations });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/deleted-quotations/')) {
          const id = decodeURIComponent(pathname.slice('/api/deleted-quotations/'.length));
          const result = await store.permanentlyDeleteQuotations([id]);
          broadcast('deleted_quotations_updated', { deletedQuotations: result.deletedQuotations });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && pathname === '/api/customers') {
          const body = await readJsonBody(req);
          if (!body || !String(body.name || '').trim()) {
            sendJson(res, 400, { error: 'Customer name is required' });
            return;
          }
          const result = await store.upsertCustomer(body);
          broadcast('customers_updated', { customers: result.customers });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/customers/')) {
          const id = decodeURIComponent(pathname.slice('/api/customers/'.length));
          const result = await store.deleteCustomer(id);
          broadcast('customers_updated', { customers: result.customers });
          sendJson(res, 200, result);
          return;
        }

        sendJson(res, 404, { error: 'API endpoint not found' });
      } catch (err) {
        sendJson(res, 400, { error: (err && err.message) || 'Request failed' });
      }
      return;
    }

    const appMeta = readAppVersionMeta();
    if (req.method === 'GET' && (pathname === '/download/app.apk' || pathname === `/${appMeta.apkName}`)) {
      if (!appMeta.apkAvailable) {
        sendJson(res, 404, { error: 'APK file not available on server yet' });
        return;
      }
      const apkPath = path.join(__dirname, appMeta.apkName);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': `attachment; filename="${appMeta.apkName}"`,
        'Content-Length': String(appMeta.apkSizeBytes),
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      fs.createReadStream(apkPath).pipe(res);
      return;
    }

    const reqPath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(PUBLIC_DIR, `.${reqPath}`);
    if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    fs.readFile(resolved, (err, data) => {
      if (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500);
        res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store, must-revalidate',
      });
      res.end(data);
    });
  });

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    return origClose(async (err) => {
      try {
        await store.close();
      } catch {
        // ignore
      }
      if (typeof cb === 'function') cb(err);
    });
  };

  server.store = store;
  server.ready = ready;
  return server;
}

if (require.main === module) {
  const server = createQuotationServer();
  server.ready
    .then(() => {
      server.listen(PORT, HOST, () => {
        const lanUrls = getLanUrls(PORT);
        console.log(`Kashish Quotation running at http://localhost:${PORT} (mode: ${server.store.mode})`);
        if (lanUrls.length > 0) {
          console.log(`Open on phones (same Wi-Fi): ${lanUrls.join(' | ')}`);
        }
      });
    })
    .catch((err) => {
      console.error('Failed to start Kashish Quotation server:', err);
      process.exit(1);
    });
}

module.exports = { createQuotationServer, getLanUrls };
