// Only static Robot resources. Never intercept chat, API requests or camera data.
const prefix = 'nyaninja-robot-';
const cacheName = prefix + '4';
const shell = ['/robot/', '/app.webmanifest', '/favicon.svg', '/robot/mark.svg', '/robot/icon-192.png',
  '/robot/icon-512.png', '/robot/robot.css', '/robot/robot.js', '/robot/vision.js',
  '/robot/lab/', ...['world.js','scenario.js','lab.js','assets.js','lab.css'].map(name=>'/robot/lab/'+name)];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(shell.map(path => new Request(path, {cache:'reload',redirect:'error'})))));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(prefix) && key !== cacheName)
    .map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.search || !shell.includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () =>
    (await caches.open(cacheName)).match(request).then(hit => hit || Response.error())));
});
