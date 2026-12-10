// Lab helper for a GL.iNet Comet KVM (kvmd API). Paste into the console of a browser tab that is
// already signed in to the KVM's own page, then call the functions on `cometKvm`.
//
// It sends keys to, and reads the screen of, the PC wired to the KVM. It holds no password and
// reads none: the tab's session does the authentication.
//
// Used on 2026-12-06 with a Comet (RM1V2, firmware V1.7.0) to start Recovery v12 on a 7735HS.
// Not yet run on a Comet Q; check `await cometKvm.info()` there first.
window.cometKvm = (() => {
  const nap = ms => new Promise(done => setTimeout(done, ms));
  const post = path => fetch(path, { method: 'POST' });
  const json = async path => (await fetch(path)).json();

  // What the KVM reports: keyboard and mouse wiring, virtual media, ATX (power button) wiring.
  const info = async () => {
    const [hid, msd, atx] = await Promise.all(['/api/hid', '/api/msd', '/api/atx'].map(p => json(p).catch(() => null)));
    return {
      keyboardOnline: hid?.result?.keyboard?.online ?? 'unknown',
      mouseOnline: hid?.result?.mouse?.online ?? 'unknown',
      mediaImage: msd?.result?.drive?.image?.name ?? null,
      mediaConnected: msd?.result?.drive?.connected ?? 'unknown',
      atxEnabled: atx?.result?.enabled ?? 'unknown',
    };
  };

  const key = async name => {
    await post(`/api/hid/events/send_key?key=${name}&state=true`);
    await post(`/api/hid/events/send_key?key=${name}&state=false`);
  };

  // Restarts a running OS at once, with no confirmation. It does nothing when the OS on the PC
  // takes no keyboard input (a stopped Recovery, a hung kernel); then the power has to be cycled.
  const reboot = () => post('/api/hid/events/send_shortcut?keys=ControlLeft,AltLeft,Delete');

  // Connects or disconnects the image already selected in the KVM's virtual media.
  const media = connected => post(`/api/msd/set_connected?connected=${connected ? 1 : 0}`);

  // Mean colour of the screen centre and the size of the JPEG snapshot.
  const probe = async () => {
    const blob = await (await fetch('/api/streamer/snapshot')).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(192, 108);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, 192, 108);
    const pixels = context.getImageData(76, 44, 40, 20).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += pixels[i + c];
    return { center: sum.map(v => Math.round(v / (pixels.length / 4))), bytes: blob.size };
  };

  // Waits for the PC to restart, opens the firmware boot menu with F7 and starts one entry.
  // `entry` counts from 0 at the top of the menu. On the 7735HS the menu was, in order:
  // Awai OS Meiji NVMe / Awai OS Meiji Product NVMe / UEFI OS / UEFI: Glinet Flash Drive / Enter Setup,
  // so the KVM's virtual media was entry 3. Look at the menu once before trusting the number.
  //
  // F7 is sent only after the screen has gone dark, so a running OS gets no stray keys. The menu
  // is recognised by its blue box in the centre of the screen (AMI firmware). It runs once and
  // stops: after Recovery finishes and restarts the PC, nothing presses F7 again.
  const bootFromMenu = ({ entry = 3, hours = 8 } = {}) => {
    const state = { status: 'watching', started: new Date().toISOString() };
    (async () => {
      const deadline = Date.now() + hours * 3600 * 1000;
      const menuShown = async () => {
        try { const { center } = await probe(); return center[2] - center[0] > 60; } catch { return null; }
      };
      let dark = false;
      while (state.status === 'watching' && Date.now() < deadline) {
        const shown = await menuShown();
        if (shown) {
          await nap(1200);
          if (await menuShown()) {
            for (let i = 0; i < entry; i++) { await key('ArrowDown'); await nap(300); }
            await nap(500);
            await key('Enter');
            state.status = 'selected';
            state.selected = new Date().toISOString();
            return;
          }
        } else if (shown === false) {
          const snapshot = await probe().catch(() => null);
          if (snapshot && snapshot.bytes < 60000) dark = true;
          if (dark) await key('F7');
        }
        await nap(600);
      }
      if (state.status === 'watching') state.status = 'expired';
    })();
    return state;
  };

  return { info, key, reboot, media, probe, bootFromMenu };
})();
