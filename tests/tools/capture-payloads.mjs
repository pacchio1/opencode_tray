// Cattura temporanea dei payload inviati dai plugin sulla porta della tray.
// Usato per diagnosi: ferma la tray, avvia questo, riavvia la tray.
//   node tests/tools/capture-payloads.mjs [porta] [secondi]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = Number(process.argv[2] || 47110);
const seconds = Number(process.argv[3] || 12);
const out = path.join(os.tmpdir(), 'opencode-tray-captured.jsonl');

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    fs.appendFileSync(out, body + '\n');
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
});
server.listen(port, '127.0.0.1', () => {
  console.log(`in ascolto su 127.0.0.1:${port} per ${seconds}s -> ${out}`);
});
setTimeout(() => {
  server.close();
  console.log('fine cattura');
  process.exit(0);
}, seconds * 1000);
