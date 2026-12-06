import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const api = 'https://api.tryjuice.ai/v1/generations';
const usage = `Usage:
  node scripts/design/juice.mjs submit <brief.md> <run-id>
  node scripts/design/juice.mjs status <generation-id>
  node scripts/design/juice.mjs download <generation-id> <output.html>`;

async function request(path, { method = 'GET', body, idempotencyKey } = {}) {
  const key = process.env.JUICE_API_KEY?.trim();
  if (!key) throw new Error('Set JUICE_API_KEY in your development shell.');

  const headers = { Authorization: `Bearer ${key}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = idempotencyKey;
  }
  const response = await fetch(api + path, {
    method,
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const code = payload?.error?.code;
    const detail = typeof code === 'string' && /^[A-Z_]+$/.test(code) ? ` ${code}` : '';
    const retryAfter = response.headers.get('retry-after');
    const retryInfo = retryAfter ? ` (Retry-After: ${retryAfter})` : '';
    throw new Error(`Juice returned HTTP ${response.status}${detail}${retryInfo}.`);
  }
  return response;
}

function report(job) {
  if (typeof job?.id !== 'string' || typeof job.status !== 'string') {
    throw new Error('Juice did not return a generation ID and status.');
  }
  const { id, status, model, created_at, completed_at, usage, error } = job;
  console.log(JSON.stringify({
    id, status, model, created_at, completed_at, usage, error_code: error?.code,
  }, null, 2));
}

async function main([command, subject, target, ...extra]) {
  if (command === '--help' || command === undefined) {
    console.log(usage);
    return;
  }

  if (extra.length) throw new Error(usage);

  if (command === 'submit' && subject && /^[A-Za-z0-9_-]{1,100}$/.test(target ?? '')) {
    const prompt = (await readFile(subject, 'utf8')).trim();
    if (!prompt || Array.from(prompt).length > 32_000) {
      throw new Error('A brief must contain 1–32,000 characters.');
    }
    const body = JSON.stringify({ prompt, external_reference: target, count: 1 });
    const idempotencyKey = createHash('sha256').update(body).digest('hex');
    const response = await request('', { method: 'POST', body, idempotencyKey });
    report(await response.json());
    return;
  }

  if (!/^gen_[A-Za-z0-9_-]{1,200}$/.test(subject ?? '')) throw new Error(usage);
  if (command === 'status' && target === undefined) {
    const response = await request(`/${subject}`);
    report(await response.json());
    return;
  }

  if (command === 'download' && target?.endsWith('.html')) {
    const response = await request(`/${subject}/html`);
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim();
    if (contentType !== 'text/html') throw new Error('Juice did not return HTML.');
    await writeFile(target, await response.text(), { flag: 'wx', mode: 0o600 });
    console.log(`Saved review draft to ${target}`);
    return;
  }

  throw new Error(usage);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
