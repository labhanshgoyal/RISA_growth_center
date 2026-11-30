// Local static server + /api/chat, mirrors Vercel routing
const http = require('http'), fs = require('fs'), path = require('path');
const chat = require('./api/chat.js');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  if (req.url.startsWith('/api/chat')) {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { req.body = b; res.status = (c) => { res.statusCode = c; return res; }; chat(req, res); }); return;
  }
  let f = req.url.split('?')[0]; if (f === '/') f = '/index.html';
  const p = path.join(__dirname, 'public', f);
  fs.readFile(p, (e, d) => { if (e) { res.statusCode = 404; return res.end('not found'); } res.setHeader('content-type', types[path.extname(p)] || 'text/plain'); res.end(d); });
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
