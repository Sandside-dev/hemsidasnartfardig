// Minimal statisk server: node serve.js  →  http://localhost:5173
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, 'site');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.md': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
const CHAT_SERVER = 'http://localhost:8787'; // chattmotorn: cd sandside-chatbot && npm run dev
// Chatten (sandside-chatbot, kund "sandside") anropas via samma adress som sidan. Servern skickar vidare frågan,
// så webbläsaren slipper CORS-spärren mot chattservern.
async function proxyChat(req, res) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    const r = await fetch(CHAT_SERVER + req.url, {
      method: req.method,
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch { res.writeHead(502); res.end(JSON.stringify({ error: 'Chattservern svarar inte.' })); }
}
http.createServer((req, res) => {
  if (req.url.startsWith('/api/k/')) return proxyChat(req, res);
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': (types[path.extname(file)] || 'application/octet-stream') + (path.extname(file) === '.md' ? '' : '; charset=utf-8'), 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(5173, () => console.log('http://localhost:5173'));
