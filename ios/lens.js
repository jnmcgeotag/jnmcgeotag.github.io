// Lens test for the iPhone web app (owner request 20 Dec 2026): which cameras Safari offers this page, whether
// each one really sends pictures, and its picture size and zoom range. Only phone and camera facts: no photo
// is kept, no location, no names or numbers. The live camera must be stopped first and started again after.

const fmt = (v) => (Math.round(v * 100) / 100).toString();

function iosVersion() {
  const m = /OS (\d+)[._](\d+)(?:[._](\d+))? like Mac OS X/.exec(navigator.userAgent);
  return m ? `iOS ${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}` : 'iOS ?';
}

async function waitFrames(video, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (video.videoWidth > 0 && video.readyState >= 2) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/** One camera: open it, wait up to 4 s for pictures, read its size and zoom range, close it. */
async function probe(constraints, label) {
  let s = null;
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.setAttribute('playsinline', '');
  try {
    s = await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints });
    v.srcObject = s;
    await v.play().catch(() => {});
    const ok = await waitFrames(v, 4000);
    const t = s.getVideoTracks()[0];
    const set = t?.getSettings?.() || {};
    const zoom = t?.getCapabilities?.().zoom;
    const size = v.videoWidth ? `${v.videoWidth}×${v.videoHeight}` : '?';
    const z = zoom && zoom.max > zoom.min ? ` · zoom ${fmt(zoom.min)}–${fmt(zoom.max)}x` : ' · no page zoom';
    return `• ${label}: ${ok ? '✓ works' : '✗ no pictures in 4 s'} · ${size}${z}${set.facingMode ? ' · ' + set.facingMode : ''}`;
  } catch (e) {
    return `• ${label}: ✗ ${e?.name || 'error'} ${(e?.message || '').slice(0, 80)}`;
  } finally {
    s?.getTracks().forEach((t) => t.stop());
    v.srcObject = null;
    await new Promise((r) => setTimeout(r, 300)); // let iOS release the camera
  }
}

export async function lensTest(appVersion) {
  const lines = [`Lens test (iPhone web app, ${iosVersion()}):`];
  if (!navigator.mediaDevices?.getUserMedia) return lines.concat('• This browser cannot show the camera here.').join('\n');
  lines.push(await probe({ facingMode: { ideal: 'environment' } }, 'back camera (default)'));
  const devices = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
  // Safari names cameras in the phone's language, e.g. "Back Ultra Wide Camera"; only these names are reported.
  for (const d of devices) lines.push(await probe({ deviceId: { exact: d.deviceId } }, d.label || 'camera (no name)'));
  lines.push('',
    `App ${appVersion} · ${iosVersion()}`,
    `Cameras offered to the page: ${devices.length}`,
    `Home-screen app: ${navigator.standalone || matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'}`,
    `Screen: ${screen.width}×${screen.height} @${window.devicePixelRatio || 1}x`);
  return lines.join('\n');
}
