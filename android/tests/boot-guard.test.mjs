import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
test('boot guard is a same-origin classic script loaded before the module graph',()=>{
  const html=read('../client/index.html');
  const guard=html.indexOf('<script src="boot-guard.js"></script>'), module=html.indexOf('<script type="module" src="client.js"></script>');
  assert.ok(guard>0&&module>guard);
  assert.match(html,/script-src 'self'/);
  assert.doesNotMatch(html,/<script>(?!<)/,'no inline script');
});
test('build.py packages boot-guard.js with the shared client assets',()=>{
  assert.match(read('../build.py'),/for name in \['index\.html','boot-guard\.js','client\.css','client\.js',/);
});
test('client.js signals readiness after its first render and stops on unusable host input',()=>{
  const c=read('../client/client.js');
  assert.match(c,/render\(\);\n  window\.AwaiBoot\?\.ready\(\);\n\}\nbootstrap\(\);/);
  assert.doesNotMatch(c,/JSON\.parse\(host\.(snapshot|catalog)\(\)\)/);
  assert.match(c,/if \(!host && androidOrigin\) \{ window\.AwaiBoot\?\.fail\('bridge'\);/);
});
test('guard uses the existing live region, a native button and no key handlers or raw error text',()=>{
  const g=read('../client/boot-guard.js');
  assert.match(g,/getElementById\('status'\)/);
  assert.match(g,/createElement\('button'\)/);
  assert.match(g,/retry\.type = 'button'/);
  assert.doesNotMatch(g,/keydown|keyup|keypress/);
  assert.doesNotMatch(g,/\.message|\.stack|\.filename|console\./);
  assert.match(g,/LIMIT_MS = 15000/);
});
