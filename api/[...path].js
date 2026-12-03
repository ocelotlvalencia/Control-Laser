const crypto = require('node:crypto');
const path = require('node:path');
const { neon } = require('@neondatabase/serverless');
const { del, issueSignedToken, presignUrl } = require('@vercel/blob');

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
let sqlClient;
let schemaReady;

function sql() {
  if (!process.env.DATABASE_URL) throw new Error('Falta configurar DATABASE_URL en Vercel.');
  if (!sqlClient) sqlClient = neon(process.env.DATABASE_URL);
  return sqlClient;
}

async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const db = sql();
      await db`CREATE TABLE IF NOT EXISTS clients (
        normalized_name TEXT PRIMARY KEY,
        name TEXT NOT NULL
      )`;
      await db`CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY,
        pedido_id UUID NOT NULL,
        cliente TEXT NOT NULL,
        proyecto TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        blob_pathname TEXT NOT NULL UNIQUE,
        archivo TEXT NOT NULL,
        bytes BIGINT NOT NULL,
        prioridad TEXT NOT NULL CHECK (prioridad IN ('urgente','normal','baja')),
        estado TEXT NOT NULL CHECK (estado IN ('nuevo','en proceso')),
        notas TEXT NOT NULL DEFAULT '',
        creado TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await db`ALTER TABLE orders ADD COLUMN IF NOT EXISTS pedido_id UUID`;
      await db`UPDATE orders SET pedido_id = id WHERE pedido_id IS NULL`;
      await db`ALTER TABLE orders ALTER COLUMN pedido_id SET NOT NULL`;
      await db`CREATE INDEX IF NOT EXISTS orders_priority_created_idx ON orders (prioridad, creado)`;
      await db`CREATE INDEX IF NOT EXISTS orders_owner_created_idx ON orders (owner_id, creado DESC)`;
      await db`CREATE INDEX IF NOT EXISTS orders_pedido_idx ON orders (pedido_id)`;
      await db`CREATE TABLE IF NOT EXISTS completed_orders (
        id UUID PRIMARY KEY,
        pedido_id UUID NOT NULL,
        owner_id TEXT NOT NULL,
        cliente TEXT NOT NULL,
        proyecto TEXT NOT NULL,
        archivo TEXT NOT NULL,
        prioridad TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'terminado',
        creado TIMESTAMPTZ NOT NULL,
        terminado_en TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await db`ALTER TABLE completed_orders ADD COLUMN IF NOT EXISTS pedido_id UUID`;
      await db`UPDATE completed_orders SET pedido_id = id WHERE pedido_id IS NULL`;
      await db`ALTER TABLE completed_orders ALTER COLUMN pedido_id SET NOT NULL`;
      await db`CREATE INDEX IF NOT EXISTS completed_owner_created_idx ON completed_orders (owner_id, creado DESC)`;
      await db`CREATE INDEX IF NOT EXISTS completed_pedido_idx ON completed_orders (pedido_id)`;
    })().catch(error => { schemaReady = null; throw error; });
  }
  return schemaReady;
}

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  return {};
}
function normalizeName(value) { return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-MX'); }
function cleanFilename(value) { return path.basename(String(value || '')).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || 'archivo'; }
function idIsValid(value) { return /^[a-f0-9]{32}$/i.test(String(value || '')); }
function extOf(value) { return path.extname(String(value || '').split('?')[0]).toLowerCase(); }
function adminAllowed(req, res) {
  if (!process.env.ADMIN_TOKEN) { reply(res, 503, { error: 'Falta configurar ADMIN_TOKEN en Vercel.' }); return false; }
  if (req.headers.authorization !== `Bearer ${process.env.ADMIN_TOKEN}`) { reply(res, 401, { error: 'Acceso no autorizado.' }); return false; }
  return true;
}
function publicOrder(row) {
  return {
    id: row.id, pedidoId: row.pedido_id || row.id, cliente: row.cliente, proyecto: row.proyecto, archivo: row.archivo,
    prioridad: row.prioridad, estado: row.estado,
    creado: new Date(row.creado).toISOString(), notas: row.notas || ''
  };
}

async function createUploadUrl(body) {
  const ownerId = String(body.origenId || '').toLowerCase();
  const filename = cleanFilename(body.archivo);
  const ext = extOf(filename);
  const size = Number(body.bytes);
  if (!idIsValid(ownerId) || !['.pdf', '.dxf'].includes(ext) || !Number.isSafeInteger(size) || size < 1 || size > MAX_UPLOAD_BYTES) {
    const error = new Error('Selecciona un PDF o DXF de máximo 50 MB.'); error.status = 400; throw error;
  }
  const pathname = `orders/${ownerId}/${crypto.randomUUID()}-${filename}`;
  const validUntil = Date.now() + 15 * 60 * 1000;
  const token = await issueSignedToken({
    pathname,
    operations: ['put'],
    allowedContentTypes: ext === '.pdf'
      ? ['application/pdf', 'application/octet-stream']
      : ['application/dxf', 'application/x-dxf', 'image/vnd.dxf', 'application/octet-stream'],
    maximumSizeInBytes: MAX_UPLOAD_BYTES,
    validUntil
  });
  const { presignedUrl } = await presignUrl(token, { pathname, operation: 'put', validUntil });
  return { pathname, presignedUrl };
}

module.exports = async function handler(req, res) {
  const requestUrl = new URL(req.url, 'https://control-laser.vercel.app');
  const route = requestUrl.pathname
    .replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method || 'GET';

  try {
    if (route.length === 1 && route[0] === 'order-action') {
      const id = requestUrl.searchParams.get('id') || '';
      const action = requestUrl.searchParams.get('action') || '';
      const actions = {
        download: ['orders', id, 'archivo'],
        priority: ['orders', id, 'prioridad'],
        finish: ['orders', id],
        cancel: ['mis-pedidos', id]
      };
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) || !actions[action]) {
        return reply(res, 400, { error: 'Acción o pedido inválido.' });
      }
      route.splice(0, route.length, ...actions[action]);
    }

    if (route[0] === 'blob-upload-url' && method === 'POST') {
      if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.VERCEL) return reply(res, 503, { error: 'Conecta un almacén Blob privado de Vercel para habilitar los archivos.' });
      return reply(res, 200, await createUploadUrl(readBody(req)));
    }
    if (route[0] === 'blob-cleanup' && method === 'DELETE') {
      await ensureSchema();
      const body = readBody(req); const ownerId = String(body.ownerId || '').toLowerCase(); const pathname = String(body.pathname || '');
      if (!idIsValid(ownerId) || !pathname.startsWith(`orders/${ownerId}/`)) return reply(res, 400, { error: 'Archivo inválido.' });
      const linked = await sql()`SELECT id FROM orders WHERE blob_pathname = ${pathname} LIMIT 1`;
      if (linked.length) return reply(res, 409, { error: 'El archivo ya está asociado a un pedido.' });
      await del(pathname, { access: 'private' });
      return reply(res, 200, { ok: true });
    }

    if (route[0] === 'clientes' && method === 'GET') {
      await ensureSchema();
      const clients = await sql()`SELECT name FROM clients`;
      return reply(res, 200, clients.map(row => row.name).sort((a, b) => a.localeCompare(b, 'es-MX')));
    }

    if (route[0] === 'orders' && route.length === 1 && method === 'GET') {
      if (!adminAllowed(req, res)) return;
      await ensureSchema();
      const rows = await sql()`SELECT id, pedido_id, cliente, proyecto, archivo, prioridad, estado, creado, notas
        FROM orders ORDER BY CASE prioridad WHEN 'urgente' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, creado ASC`;
      return reply(res, 200, rows.map(publicOrder));
    }

    if (route[0] === 'historial' && route.length === 1 && method === 'GET') {
      if (!adminAllowed(req, res)) return;
      await ensureSchema();
      const rows = await sql()`SELECT id, pedido_id, cliente, proyecto, archivo, prioridad, estado, creado, terminado_en
        FROM completed_orders ORDER BY terminado_en DESC`;
      return reply(res, 200, rows.map(row => ({ ...publicOrder(row), terminadoEn: new Date(row.terminado_en).toISOString() })));
    }

    if (route[0] === 'orders' && route.length === 1 && method === 'POST') {
      await ensureSchema();
      const body = readBody(req);
      const ownerId = String(body.origenId || '').toLowerCase();
      const project = String(body.proyecto || '').trim().slice(0, 100);
      const wantedClient = String(body.cliente || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      const pedidoId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(body.pedidoId || ''))
        ? String(body.pedidoId).toLowerCase() : crypto.randomUUID();
      const files = Array.isArray(body.archivos) ? body.archivos.map(file => ({
        filename: cleanFilename(file?.archivo),
        blobPathname: String(file?.blobPathname || ''),
        bytes: Number(file?.bytes)
      })) : [{
        filename: cleanFilename(body.archivo),
        blobPathname: String(body.blobPathname || ''),
        bytes: Number(body.bytes)
      }];
      const priority = ['urgente', 'normal', 'baja'].includes(body.prioridad) ? body.prioridad : 'normal';
      const notes = String(body.notas || '').trim().slice(0, 1000);
      const invalidFile = file => {
        const ext = extOf(file.filename);
        return !['.pdf', '.dxf'].includes(ext) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > MAX_UPLOAD_BYTES ||
          !file.blobPathname.startsWith(`orders/${ownerId}/`) || extOf(file.blobPathname) !== ext;
      };
      if (!idIsValid(ownerId) || !project || !wantedClient || !files.length || files.some(invalidFile) ||
        new Set(files.map(file => file.blobPathname)).size !== files.length) {
        return reply(res, 400, { error: 'Revisa el cliente, número de proyecto, tipo y tamaño del archivo.' });
      }
      const db = sql();
      const [client] = await db`INSERT INTO clients (normalized_name, name)
        VALUES (${normalizeName(wantedClient)}, ${wantedClient})
        ON CONFLICT (normalized_name) DO UPDATE SET normalized_name = EXCLUDED.normalized_name
        RETURNING name`;
      const statements = files.map(file => {
        const id = crypto.randomUUID();
        return db`INSERT INTO orders (id, pedido_id, cliente, proyecto, owner_id, blob_pathname, archivo, bytes, prioridad, estado, notas)
          VALUES (${id}, ${pedidoId}, ${client.name}, ${project}, ${ownerId}, ${file.blobPathname}, ${file.filename}, ${file.bytes}, ${priority}, 'nuevo', ${notes})
          RETURNING id`;
      });
      const inserted = await db.transaction(statements);
      const ids = inserted.flatMap(result => result.map(row => row.id));
      return reply(res, 201, { ok: true, pedidoId, ids });
    }

    if (route[0] === 'mis-pedidos' && route.length === 1 && method === 'GET') {
      await ensureSchema();
      const ownerId = String(req.headers['x-tracking-id'] || '').toLowerCase();
      if (!idIsValid(ownerId)) return reply(res, 400, { error: 'Identificador de seguimiento inválido.' });
      const active = await sql()`SELECT id, pedido_id, cliente, proyecto, archivo, prioridad, estado, creado, notas FROM orders WHERE owner_id = ${ownerId}`;
      const done = await sql()`SELECT id, pedido_id, cliente, proyecto, archivo, prioridad, estado, creado, '' AS notas FROM completed_orders WHERE owner_id = ${ownerId}`;
      return reply(res, 200, [...active, ...done].map(publicOrder).sort((a, b) => b.creado.localeCompare(a.creado)));
    }

    if (route[0] === 'mis-pedidos' && route.length === 2 && method === 'DELETE') {
      await ensureSchema();
      const ownerId = String(req.headers['x-tracking-id'] || '').toLowerCase();
      if (!idIsValid(ownerId)) return reply(res, 400, { error: 'Identificador de seguimiento inválido.' });
      const [order] = await sql()`SELECT id, blob_pathname FROM orders WHERE id = ${route[1]} AND owner_id = ${ownerId}`;
      if (!order) return reply(res, 404, { error: 'Este envío ya no existe o no pertenece a este navegador.' });
      await del(order.blob_pathname, { access: 'private' });
      await sql()`DELETE FROM orders WHERE id = ${order.id}`;
      return reply(res, 200, { ok: true });
    }

    if (route[0] === 'orders' && route.length === 2 && method === 'DELETE') {
      if (!adminAllowed(req, res)) return;
      await ensureSchema();
      const db = sql(); const [order] = await db`SELECT * FROM orders WHERE id = ${route[1]}`;
      if (!order) return reply(res, 404, { error: 'Pedido no encontrado.' });
      await del(order.blob_pathname, { access: 'private' });
      await db.transaction([
        db`INSERT INTO completed_orders (id, pedido_id, owner_id, cliente, proyecto, archivo, prioridad, estado, creado, terminado_en)
          VALUES (${order.id}, ${order.pedido_id}, ${order.owner_id}, ${order.cliente}, ${order.proyecto}, ${order.archivo}, ${order.prioridad}, 'terminado', ${order.creado}, now())
          ON CONFLICT (id) DO NOTHING`,
        db`DELETE FROM orders WHERE id = ${order.id}`
      ]);
      return reply(res, 200, { ok: true });
    }

    if (route[0] === 'orders' && route.length === 3 && route[2] === 'prioridad' && method === 'PATCH') {
      if (!adminAllowed(req, res)) return;
      await ensureSchema(); const body = readBody(req);
      if (!['urgente', 'normal', 'baja'].includes(body.prioridad)) return reply(res, 400, { error: 'Prioridad inválida.' });
      const rows = await sql()`UPDATE orders SET prioridad = ${body.prioridad} WHERE id = ${route[1]} RETURNING id`;
      if (!rows.length) return reply(res, 404, { error: 'Pedido no encontrado.' });
      return reply(res, 200, { ok: true });
    }

    if (route[0] === 'orders' && route.length === 3 && route[2] === 'archivo' && method === 'GET') {
      if (!adminAllowed(req, res)) return;
      await ensureSchema(); const [order] = await sql()`SELECT id, blob_pathname, archivo, estado FROM orders WHERE id = ${route[1]}`;
      if (!order) return reply(res, 404, { error: 'Pedido no encontrado.' });
      const validUntil = Date.now() + 5 * 60 * 1000;
      const token = await issueSignedToken({ pathname: order.blob_pathname, operations: ['get'], validUntil });
      const { presignedUrl } = await presignUrl(token, { pathname: order.blob_pathname, operation: 'get', access: 'private', validUntil });
      if (order.estado === 'nuevo') await sql()`UPDATE orders SET estado = 'en proceso' WHERE id = ${order.id} AND estado = 'nuevo'`;
      const downloadUrl = new URL(presignedUrl);
      downloadUrl.searchParams.set('download', '1');
      return reply(res, 200, { url: downloadUrl.toString() });
    }

    return reply(res, 404, { error: 'No encontrado.' });
  } catch (error) {
    console.error('Control Laser API:', error);
    return reply(res, error.status || 500, { error: error.message || 'Error interno del servicio.' });
  }
};

module.exports.config = { api: { bodyParser: { sizeLimit: '1mb' } } };
