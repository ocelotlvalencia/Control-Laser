const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const FILES = path.join(DATA, 'archivos');
const DB = path.join(DATA, 'pedidos.json');
const DONE_DB = path.join(DATA, 'terminados.json');
const CLIENTS_DB = path.join(DATA, 'clientes.json');
const PORT = Number(process.env.PORT || 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || crypto.randomBytes(18).toString('hex');
const MAX_SIZE = 50 * 1024 * 1024;
fs.mkdirSync(FILES, { recursive: true });
if (!fs.existsSync(DB)) fs.writeFileSync(DB, '[]', 'utf8');
if (!fs.existsSync(DONE_DB)) fs.writeFileSync(DONE_DB, '[]', 'utf8');
if (!fs.existsSync(CLIENTS_DB)) fs.writeFileSync(CLIENTS_DB, '[]', 'utf8');

function readOrders() { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return []; } }
function writeOrders(orders) { fs.writeFileSync(DB, JSON.stringify(orders, null, 2), 'utf8'); }
function readDone() { try { return JSON.parse(fs.readFileSync(DONE_DB, 'utf8')); } catch { return []; } }
function writeDone(orders) { fs.writeFileSync(DONE_DB, JSON.stringify(orders, null, 2), 'utf8'); }
function readClients() { try { return JSON.parse(fs.readFileSync(CLIENTS_DB, 'utf8')); } catch { return []; } }
function writeClients(clients) { fs.writeFileSync(CLIENTS_DB, JSON.stringify(clients, null, 2), 'utf8'); }
function clientKey(name) { return String(name || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-MX'); }
function getClientNames() {
  const candidates = [...readClients(), ...readOrders().map(order => order.cliente), ...readDone().map(order => order.cliente)].filter(Boolean);
  const names = new Map(); for (const name of candidates) { const key = clientKey(name); if (key && !names.has(key)) names.set(key, name.trim().replace(/\s+/g, ' ')); }
  const sorted = [...names.values()].sort((a, b) => a.localeCompare(b, 'es-MX'));
  if (JSON.stringify(sorted) !== JSON.stringify(readClients())) writeClients(sorted);
  return sorted;
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function safeName(name) { return path.basename(name).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || 'archivo'; }
function sendFile(res, file) {
  fs.readFile(file, (err, content) => {
    if (err) return json(res, 404, { error: 'No encontrado' });
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.svg' ? 'image/svg+xml' : ext === '.css' ? 'text/css; charset=utf-8' : 'text/plain; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(content);
  });
}
function receiveUpload(req, res) {
  const type = req.headers['content-type'] || '';
  const match = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!match) return json(res, 400, { error: 'Formulario de archivo inválido.' });
  const boundary = Buffer.from('--' + (match[1] || match[2]));
  const chunks = []; let size = 0;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > MAX_SIZE + 1024 * 1024) { req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', () => {
    const body = Buffer.concat(chunks); const fields = {}; let uploaded = null;
    let pos = 0;
    while ((pos = body.indexOf(boundary, pos)) !== -1) {
      pos += boundary.length;
      if (body.subarray(pos, pos + 2).toString() === '--') break;
      if (body.subarray(pos, pos + 2).toString() === '\r\n') pos += 2;
      const headEnd = body.indexOf(Buffer.from('\r\n\r\n'), pos); if (headEnd < 0) break;
      const headers = body.subarray(pos, headEnd).toString('utf8');
      const next = body.indexOf(boundary, headEnd + 4); if (next < 0) break;
      let end = next; if (body.subarray(end - 2, end).toString() === '\r\n') end -= 2;
      const disp = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
      const name = disp && (disp[1].match(/name="([^"]*)"/) || [])[1];
      const filenameMatch = disp && disp[1].match(/filename="([^"]*)"/);
      const value = body.subarray(headEnd + 4, end);
      if (filenameMatch && filenameMatch[1]) uploaded = { filename: filenameMatch[1], buffer: value };
      else if (name) fields[name] = value.toString('utf8');
      pos = next;
    }
    if (!uploaded) return json(res, 400, { error: 'Selecciona un archivo DXF o PDF.' });
    const originalName = safeName(uploaded.filename);
    const ext = path.extname(originalName).toLowerCase();
    if (!['.dxf', '.pdf'].includes(ext)) return json(res, 415, { error: 'Solo se aceptan archivos .dxf y .pdf.' });
    if (uploaded.buffer.length > MAX_SIZE) return json(res, 413, { error: 'El archivo supera el límite de 50 MB.' });
    const project = (fields.proyecto || '').trim().slice(0, 100);
    const requestedCustomer = (fields.cliente || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const knownClients = getClientNames();
    const customer = knownClients.find(name => clientKey(name) === clientKey(requestedCustomer)) || requestedCustomer;
    const ownerId = (fields.origenId || '').trim().toLowerCase();
    if (!project) return json(res, 400, { error: 'Escribe el nombre del proyecto.' });
    if (!customer) return json(res, 400, { error: 'Escribe el nombre del cliente.' });
    if (!/^[a-f0-9]{32}$/.test(ownerId)) return json(res, 400, { error: 'No se pudo identificar este navegador. Recarga la página e inténtalo de nuevo.' });
    const id = crypto.randomUUID(); const storedName = id + ext;
    fs.writeFileSync(path.join(FILES, storedName), uploaded.buffer);
    const order = {
      id, cliente: customer, proyecto: project, origenId: ownerId,
      notas: (fields.notas || '').trim().slice(0, 1000), archivo: originalName,
      archivoGuardado: storedName, bytes: uploaded.buffer.length,
      prioridad: ['urgente', 'normal', 'baja'].includes(fields.prioridad) ? fields.prioridad : 'normal',
      estado: 'nuevo', creado: new Date().toISOString()
    };
    const orders = readOrders(); orders.push(order); writeOrders(orders);
    if (!knownClients.some(name => clientKey(name) === clientKey(customer))) writeClients([...knownClients, customer].sort((a, b) => a.localeCompare(b, 'es-MX')));
    json(res, 201, { ok: true, id });
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && ['/', '/diseno', '/taller', '/panel'].includes(url.pathname)) return sendFile(res, path.join(ROOT, 'public', 'index.html'));
  if (req.method === 'GET' && url.pathname === '/api/config') return json(res, 200, { cloudMode: false, maxUploadBytes: MAX_SIZE });
  if (req.method === 'GET' && url.pathname === '/razar_logo.svg') return sendFile(res, path.join(ROOT, 'public', 'razar_logo.svg'));
  if (req.method === 'GET' && url.pathname === '/taller.css') return sendFile(res, path.join(ROOT, 'public', 'taller.css'));
  if (req.method === 'GET' && url.pathname === '/diseno.css') return sendFile(res, path.join(ROOT, 'public', 'diseno.css'));
  if (req.method === 'GET' && url.pathname === '/api/orders') {
    if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return json(res, 401, { error: 'Acceso no autorizado.' });
    const rank = { urgente: 0, normal: 1, baja: 2 };
    const orders = readOrders().sort((a, b) => rank[a.prioridad] - rank[b.prioridad] || a.creado.localeCompare(b.creado));
    return json(res, 200, orders);
  }
  if (req.method === 'GET' && url.pathname === '/api/clientes') return json(res, 200, getClientNames());
  if (req.method === 'GET' && url.pathname === '/api/mis-pedidos') {
    const ownerId = (req.headers['x-tracking-id'] || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(ownerId)) return json(res, 400, { error: 'Identificador de seguimiento inválido.' });
    const active = readOrders().filter(item => item.origenId === ownerId).map(({ id, cliente, proyecto, archivo, prioridad, estado, creado }) => ({ id, cliente, proyecto, archivo, prioridad, estado, creado }));
    const done = readDone().filter(item => item.origenId === ownerId);
    const orders = [...active, ...done].sort((a, b) => b.creado.localeCompare(a.creado));
    return json(res, 200, orders);
  }
  const cancelTrackingOrder = url.pathname.match(/^\/api\/mis-pedidos\/([\w-]+)$/);
  if (cancelTrackingOrder && req.method === 'DELETE') {
    const ownerId = (req.headers['x-tracking-id'] || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(ownerId)) return json(res, 400, { error: 'Identificador de seguimiento inválido.' });
    const orders = readOrders(); const order = orders.find(item => item.id === cancelTrackingOrder[1] && item.origenId === ownerId);
    if (!order) return json(res, 404, { error: 'Este envío ya no existe o no pertenece a este navegador.' });
    try { fs.unlinkSync(path.join(FILES, order.archivoGuardado)); } catch (err) { if (err.code !== 'ENOENT') return json(res, 500, { error: 'No se pudo borrar el archivo.' }); }
    writeOrders(orders.filter(item => item.id !== order.id));
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/orders') return receiveUpload(req, res);
  const removeOrder = url.pathname.match(/^\/api\/orders\/([\w-]+)$/);
  if (removeOrder && req.method === 'DELETE') {
    if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return json(res, 401, { error: 'Acceso no autorizado.' });
    const orders = readOrders(); const order = orders.find(item => item.id === removeOrder[1]);
    if (!order) return json(res, 404, { error: 'Pedido no encontrado.' });
    try { fs.unlinkSync(path.join(FILES, order.archivoGuardado)); } catch (err) { if (err.code !== 'ENOENT') return json(res, 500, { error: 'No se pudo borrar el archivo.' }); }
    const completed = readDone(); completed.push({ id: order.id, origenId: order.origenId, cliente: order.cliente, proyecto: order.proyecto, archivo: order.archivo, prioridad: order.prioridad, estado: 'terminado', creado: order.creado, terminadoEn: new Date().toISOString() }); writeDone(completed);
    writeOrders(orders.filter(item => item.id !== order.id));
    return json(res, 200, { ok: true });
  }
  const action = url.pathname.match(/^\/api\/orders\/([\w-]+)\/(prioridad|estado|archivo)$/);
  if (action) {
    if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return json(res, 401, { error: 'Acceso no autorizado.' });
    const order = readOrders().find(item => item.id === action[1]);
    if (!order) return json(res, 404, { error: 'Pedido no encontrado.' });
    if (action[2] === 'archivo' && req.method === 'GET') {
      const filePath = path.join(FILES, order.archivoGuardado);
      return fs.readFile(filePath, (err, data) => {
        if (err) return json(res, 404, { error: 'Archivo no encontrado.' });
        const all = readOrders(); const current = all.find(item => item.id === order.id);
        if (current && current.estado === 'nuevo') { current.estado = 'en proceso'; writeOrders(all); }
        res.writeHead(200, { 'Content-Type': path.extname(order.archivo).toLowerCase() === '.pdf' ? 'application/pdf' : 'application/dxf', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(order.archivo)}` }); res.end(data);
      });
    }
    if (req.method === 'PATCH' && action[2] === 'prioridad') {
      let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
        let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'Solicitud inválida.' }); }
        if (!['urgente', 'normal', 'baja'].includes(body.prioridad)) return json(res, 400, { error: 'Prioridad inválida.' });
        const all = readOrders(); all.find(item => item.id === order.id).prioridad = body.prioridad; writeOrders(all); json(res, 200, { ok: true });
      }); return;
    }
    if (req.method === 'PATCH' && action[2] === 'estado') {
      let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
        let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'Solicitud inválida.' }); }
        if (!['nuevo', 'en proceso'].includes(body.estado)) return json(res, 400, { error: 'Para terminar un pedido debes confirmar su eliminación.' });
        const all = readOrders(); all.find(item => item.id === order.id).estado = body.estado; writeOrders(all); json(res, 200, { ok: true });
      }); return;
    }
  }
  json(res, 404, { error: 'No encontrado.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Control Laser disponible en http://localhost:${PORT}`);
  console.log(`Entrada de Diseño: http://localhost:${PORT}/diseno`);
  console.log(`Panel de Taller: http://localhost:${PORT}/taller`);
  console.log(`Clave privada del panel: ${ADMIN_TOKEN}`);
  console.log('En la misma red, abre http://IP-DE-ESTE-EQUIPO:' + PORT);
});
