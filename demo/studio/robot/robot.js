import { crop, measure, paintDelta } from './vision.js';

const $ = selector => document.querySelector(selector);
const video = $('video');
const canvas = document.createElement('canvas');
canvas.width = 96;
canvas.height = 72;
const ctx = canvas.getContext('2d', {willReadFrequently:true});
const map = $('#map');
const overlay = map.getContext('2d');
const buffer = overlay?.createImageData(96,72);
function clearMap() {
  overlay?.clearRect(0,0,96,72);
  buffer?.data.fill(0);
}
function showMap(on) {
  clearMap();
  map.hidden = $('#legend').hidden = !on;
  $('#heat').setAttribute('aria-pressed',String(on));
}
$('#heat').onclick = () => showMap(map.hidden);
const hint = $('#guide').textContent;
let generation = 0, pending = false, stream, timer, facing = 'environment';
let point, previous, reference, geometry;

function meter(id, value) {
  const label = $(id);
  label.textContent = value == null ? '—' : value + ' %';
  label.nextElementSibling.value = value ?? 0;
}
function updateReference(frame) {
  clearMap();
  reference = frame;
  $('#compare').textContent = reference ? 'Släpp referens' : 'Frys referens';
  $('#guide').textContent = reference ? 'Jämför med den frysta bilden. Håll kameran stilla.' :
    stream ? 'Tryck i bilden för att välja ett område. Håll kameran stilla.' : hint;
  meter('#change', null);
}
function clearFrames() {
  previous = null;
  ctx?.clearRect(0,0,96,72);
  meter('#light', null);
  updateReference(null);
  $('#compare').disabled = true;
}
function select(position) {
  const clamp = n => Math.max(.15, Math.min(.85, n));
  point = position && {x:clamp(position.x), y:clamp(position.y)};
  $('#target').hidden = $('#reset').hidden = !point;
  if (point) {
    $('#target').style.left = (point.x-.15)*100+'%';
    $('#target').style.top = (point.y-.15)*100+'%';
  }
  $('#scope').textContent = point ? 'Valt område' : 'Hela bilden';
  map.style.width = map.style.height = point ? '30%' : '100%';
  map.style.left = point ? $('#target').style.left : '0';
  map.style.top = point ? $('#target').style.top : '0';
  clearFrames();
}
video.onclick = event => {
  const rect = video.getBoundingClientRect();
  select({x:(event.clientX-rect.left)/rect.width, y:(event.clientY-rect.top)/rect.height});
};
video.onkeydown = event => {
  const delta = {ArrowLeft:[-.05,0],ArrowRight:[.05,0],ArrowUp:[0,-.05],ArrowDown:[0,.05],Enter:[0,0],' ':[0,0]}[event.key];
  if (!delta) return;
  event.preventDefault();
  select({x:(point?.x ?? .5)+delta[0], y:(point?.y ?? .5)+delta[1]});
};
$('#reset').onclick = () => select(null);
$('#compare').onclick = () => updateReference(reference ? null : previous);

function sample() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h || !video.clientHeight || video.readyState < 2) return;
  const aspect = video.clientWidth/video.clientHeight;
  const key = [w,h,aspect].join('/');
  if (geometry !== key) {
    geometry = key;
    clearFrames();
    $('#resolution').textContent = w+' × '+h;
  }
  try {
    ctx.drawImage(video, ...crop(w,h,aspect,point), 0,0,96,72);
    const frame = measure(ctx.getImageData(0,0,96,72).data, reference || previous);
    if (!map.hidden && (reference || previous)) {
      paintDelta(frame.pixels, reference || previous, buffer.data);
      overlay.putImageData(buffer,0,0);
    }
    previous = frame.pixels;
    meter('#light', frame.light);
    meter('#change', frame.change);
    $('#compare').disabled = false;
  } catch {
    stop('Kunde inte läsa kamerabilden. Försök igen.');
  }
}
function stop(message='') {
  generation++;
  pending = false;
  clearInterval(timer);
  showMap(false);
  $('#heat').disabled = true;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  $('#stage').classList.remove('live');
  $('#view').hidden = $('#flip').hidden = true;
  $('#welcome').hidden = false;
  $('#state').textContent = 'Viloläge';
  $('#resolution').textContent = '';
  $('#toggle span').textContent = 'Starta kamera';
  $('#message').textContent = message;
  select(null);
}
async function start(switching=false) {
  stop();
  if (!navigator.mediaDevices?.getUserMedia || !isSecureContext) return stop('Öppna sidan via HTTPS i en webbläsare med kamerastöd.');
  const id = generation;
  pending = true;
  $('#state').textContent = 'Ansluter';
  $('#toggle span').textContent = 'Avbryt';
  try {
    const media = await navigator.mediaDevices.getUserMedia({audio:false,video:{
      facingMode:switching ? {exact:facing} : {ideal:facing}, width:{ideal:1280}, height:{ideal:720}
    }});
    if (id !== generation || document.hidden) {
      media.getTracks().forEach(track => track.stop());
      if (id === generation) stop();
      return;
    }
    stream = media;
    const track = media.getVideoTracks()[0];
    facing = track.getSettings().facingMode || facing;
    track.onended = () => { if (id === generation) stop('Kameran kopplades från.'); };
    video.srcObject = media;
    $('#view').hidden = false;
    $('#welcome').hidden = true;
    await video.play();
    if (id !== generation) return;
    pending = false;
    $('#stage').classList.add('live');
    $('#state').textContent = 'Live';
    $('#toggle span').textContent = 'Stäng kamera';
    $('#heat').disabled = !buffer;
    timer = setInterval(sample, 80);
    sample();
    navigator.mediaDevices.enumerateDevices?.().then(devices => {
      if (id === generation) $('#flip').hidden = devices.filter(d => d.kind === 'videoinput').length < 2;
    }).catch(() => {});
  } catch (error) {
    if (id !== generation) return;
    if (switching) facing = facing === 'user' ? 'environment' : 'user';
    stop(({NotAllowedError:'Tillåt kameran i webbplatsens inställningar och försök igen.',
      NotFoundError:'Ingen kamera hittades.', OverconstrainedError:'Den andra kameran är inte tillgänglig. Starta igen.',
      NotReadableError:'Kameran kan vara upptagen. Stäng andra kameraappar.'})[error.name] || 'Kunde inte starta kameran. Försök igen.');
  }
}
$('#toggle').onclick = () => pending || stream ? stop() : start();
$('#flip').onclick = () => {
  facing = facing === 'environment' ? 'user' : 'environment';
  start(true);
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
window.addEventListener('pagehide', () => stop());

let promptEvent;
const install = $('#install');
install.hidden = matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  promptEvent = event;
});
window.addEventListener('appinstalled', () => { install.hidden = true; });
install.onclick = async () => {
  const event = promptEvent;
  promptEvent = null;
  if (event) {
    try { await event.prompt(); return; } catch { /* Show manual steps. */ }
  }
  $('dialog').showModal();
};
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    $('footer').append(' Offlineläget är inte tillgängligt.');
  });
}
