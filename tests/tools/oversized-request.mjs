// Invia una richiesta con Content-Length enorme e un corpo piccolissimo:
// prima del fix la tray andava in eccezione senza rispondere, dopo deve
// rispondere 413. Uso: node tests/tools/oversized-request.mjs [porta]
import net from 'node:net';

const port = Number(process.argv[2] || 47110);
const body = JSON.stringify({ state: 'idle' });
const head =
  'POST /state HTTP/1.1\r\n' +
  'Host: 127.0.0.1\r\n' +
  'Content-Type: application/json\r\n' +
  'Content-Length: 999999999\r\n' +
  '\r\n';

const s = net.connect(port, '127.0.0.1', () => s.write(head + body));
let data = '';
s.on('data', (c) => (data += c));
s.on('close', () => {
  const status = /^HTTP\/1\.1 (\d+)/.exec(data);
  console.log('RISPOSTA:', JSON.stringify(data.slice(0, 140)) || '(nessuna)');
  console.log('STATUS:', status ? status[1] : '(nessuno)');
});
s.on('error', (e) => console.log('socket:', e.code));
setTimeout(() => s.destroy(), 5000);
