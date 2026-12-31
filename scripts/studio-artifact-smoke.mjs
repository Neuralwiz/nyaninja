import { createServer } from 'node:http';

const previewHtml = '<!doctype html><canvas id=c></canvas><script>parent.postMessage({type:"nyaninja.preview.ready",hasCanvas:true},"*");setTimeout(()=>parent.postMessage({type:"nyaninja.preview.runtime_error",kind:"error",message:"boom is not defined"},"*"),200);addEventListener("message",e=>{if(e.data&&e.data.type==="nyaninja.preview.capture")parent.postMessage({type:"nyaninja.preview.screenshot",image:"data:image/jpeg;base64,/9j/4AAQ"},"*")});</script>';
const artifactHtml = '<!doctype html><html><body style="margin:0;background:#111"><canvas width="640" height="360"></canvas><script>parent.postMessage({type:"nyaninja.preview.ready",artifact:true,hasCanvas:true},"*")</script></body></html>';

export async function startStudioArtifactOrigin() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://artifact.local');
    if (req.method === 'POST' && (url.pathname.endsWith('/preview-launch') || url.pathname.includes('/artifact-launch'))) {
      const parts = url.pathname.split('/');
      const projectId = parts[3];
      const digest = parts[5] && /^[a-f0-9]{64}$/.test(parts[5]) ? parts[5] : 'd'.repeat(64);
      const location = url.pathname.endsWith('/preview-launch')
        ? '/v1/projects/' + projectId + '/preview-file/index.html'
        : '/v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html';
      res.writeHead(303, { location, 'cache-control': 'no-store' });
      return res.end();
    }
    if (url.pathname.includes('/preview-file/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(previewHtml);
    }
    if (url.pathname.includes('/artifacts/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(artifactHtml);
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, 'localhost', resolve));
  return {
    origin: 'http://localhost:' + server.address().port,
    close: () => server.close()
  };
}

export function injectArtifactOrigin(html, origin) {
  return String(html).replace('name="nyaninja-artifact-origin" content=""', 'name="nyaninja-artifact-origin" content="' + origin + '"');
}

export function launchResponse(origin, projectId, kind, digest = null) {
  return JSON.stringify({
    ok: true,
    action: origin + '/v1/projects/' + projectId + (kind === 'preview' ? '/preview-launch' : '/artifact-launch/' + digest),
    code: 'c'.repeat(43),
    expiresAt: Date.now() + 30_000
  });
}
