import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const users = new Map();
const sessions = new Map();
const tasks = [];

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = req => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
    catch (error) { reject(error); }
  });
});
const cookie = (req, name) => String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1) || '';
const sessionUser = req => sessions.get(cookie(req, 'sid')) || null;
const sameSecret = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    if (url.pathname === '/api/register' && req.method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || password.length < 8) return json(res, 400, { error: 'invalid' });
      if (users.has(email)) return json(res, 409, { error: 'exists' });
      users.set(email, { email, password });
      return json(res, 201, { ok: true });
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const user = users.get(email);
      if (!user || !sameSecret(user.password, String(body.password || ''))) return json(res, 401, { error: 'unauthorized' });
      const sid = randomBytes(16).toString('hex');
      sessions.set(sid, email);
      return json(res, 200, { ok: true, email }, { 'set-cookie': 'sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax' });
    }
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      sessions.delete(cookie(req, 'sid'));
      return json(res, 200, { ok: true }, { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
    }
    if (url.pathname === '/api/tasks' && req.method === 'GET') {
      const email = sessionUser(req);
      if (!email) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { tasks: tasks.filter(task => task.owner === email) });
    }
    if (url.pathname === '/api/tasks' && req.method === 'POST') {
      const email = sessionUser(req);
      if (!email) return json(res, 401, { error: 'unauthorized' });
      const body = await readBody(req);
      const title = String(body.title || '').trim();
      if (!title) return json(res, 400, { error: 'invalid' });
      const task = { id: randomBytes(6).toString('hex'), title, done: false, owner: email };
      tasks.push(task);
      return json(res, 201, { task });
    }
    if (url.pathname.startsWith('/api/tasks/') && req.method === 'PATCH') {
      const email = sessionUser(req);
      if (!email) return json(res, 401, { error: 'unauthorized' });
      const id = url.pathname.slice('/api/tasks/'.length);
      const task = tasks.find(item => item.id === id && item.owner === email);
      if (!task) return json(res, 404, { error: 'missing' });
      const body = await readBody(req);
      task.done = body.done === true;
      return json(res, 200, { task });
    }
    if (url.pathname.startsWith('/api/tasks/') && req.method === 'DELETE') {
      const email = sessionUser(req);
      if (!email) return json(res, 401, { error: 'unauthorized' });
      const id = url.pathname.slice('/api/tasks/'.length);
      const index = tasks.findIndex(item => item.id === id && item.owner === email);
      if (index < 0) return json(res, 404, { error: 'missing' });
      tasks.splice(index, 1);
      return json(res, 200, { ok: true });
    }
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    const target = path.join(PUBLIC, path.basename(file));
    if (!fs.existsSync(target)) { res.writeHead(404); res.end('missing'); return; }
    const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }[path.extname(target)] || 'text/plain';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(fs.readFileSync(target));
  } catch {
    json(res, 500, { error: 'server' });
  }
});

const port = Number(process.env.PORT || 0);
server.listen(port, '0.0.0.0', () => {
  const address = server.address();
  process.stdout.write(JSON.stringify({ port: address.port }) + '\n');
});
