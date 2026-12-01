// AWAI-3600: startup watchdog for the shared Android client (Home, Store and the bundled dapps).
// A classic script, loaded from the same origin before the module graph (CSP script-src 'self'),
// so it still runs when a module cannot be fetched or throws while it is evaluated.
// client.js calls AwaiBoot.ready() after its first render, or AwaiBoot.fail('bridge') when the
// native host gave no usable input. Until then a failed module, an uncaught error or no first
// render within LIMIT_MS replaces the startup splash with a visible error and a native retry
// button. Error details, URLs and stacks are neither shown nor logged.
(() => {
  'use strict';
  const LIMIT_MS = 15000;
  const reasons = {
    asset: '画面のファイルを読み込めませんでした。',
    bridge: '端末から必要な情報を受け取れませんでした。',
    script: '画面の準備を完了できませんでした。',
    timeout: '起動が時間内に終わりませんでした。',
  };
  let state = 'booting';
  let timer = 0;
  const release = () => {
    clearTimeout(timer);
    removeEventListener('error', onError, true);
    removeEventListener('unhandledrejection', onRejection);
  };
  const show = reason => {
    const app = document.getElementById('app');
    const status = document.getElementById('status');
    if (!app || !status) return;
    const section = document.createElement('section');
    section.className = 'startup boot-error';
    const title = document.createElement('h1');
    title.textContent = 'Awai を開けませんでした';
    const detail = document.createElement('p');
    detail.textContent = reasons[reason] + '再試行してください。';
    // Native <button>: Enter and Space already activate it, so only a click handler is attached.
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button';
    retry.textContent = '再試行';
    retry.addEventListener('click', () => location.reload());
    section.append(title, detail, retry);
    app.replaceChildren(section);
    // The existing #status live region (role=status) is already in the document, so changing
    // its text announces the error.
    status.textContent = title.textContent + '。' + detail.textContent;
    retry.focus();
  };
  const fail = reason => {
    if (state !== 'booting') return;
    state = 'failed';
    release();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => show(reason), { once: true });
    else show(reason);
  };
  function onError(event) {
    if (event instanceof ErrorEvent) {
      // An uncaught error before the first render. Keep its message and location out of the log.
      event.preventDefault();
      fail('script');
    } else if (event.target instanceof HTMLScriptElement) {
      fail('asset');
    }
  }
  function onRejection(event) {
    event.preventDefault();
    fail('script');
  }
  addEventListener('error', onError, true);
  addEventListener('unhandledrejection', onRejection);
  timer = setTimeout(() => fail('timeout'), LIMIT_MS);
  Object.defineProperty(window, 'AwaiBoot', {
    value: Object.freeze({
      ready() { if (state === 'booting') { state = 'ready'; release(); } },
      fail(reason) { fail(reason === 'bridge' ? 'bridge' : 'script'); },
    }),
  });
})();
