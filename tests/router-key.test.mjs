import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const binary = process.env.ROUTER_TEST_BINARY;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function listen(server) {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  return server.address().port;
}

// Runs the checked-in router.yaml itself, so the order of its rules is tested.
// Only the operation limits are left out: they need a GraphOS licence to start.
const baseline = readFileSync(join(root, 'router.yaml'), 'utf8');
const unlicensed = baseline.replace(/^limits:\n(?: .*\n|\n)+/m, '');

async function startRouter(t, env) {
  const directory = mkdtempSync(join(tmpdir(), 'comet-router-key-'));
  const received = [];
  const stub = createServer(async (request, response) => {
    for await (const _ of request) { /* consume the synthetic request */ }
    received.push(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: { me: { name: 'Local fixture' } } }));
  });
  const subgraph = await listen(stub);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise((done) => reservation.close(done));
  const schema = join(directory, 'supergraph.graphql');
  writeFileSync(schema, readFileSync(join(root, '.github/workflows/supergraph.graphql'), 'utf8')
    .replace(/http:\/\/localhost:400[12]\//g, `http://127.0.0.1:${subgraph}/`));
  const config = join(directory, 'router.yaml');
  writeFileSync(config, `${unlicensed}\nhealth_check:\n  enabled: false\n`);
  const child = spawn(binary, ['--config', config, '--supergraph', schema], {
    env: { PATH: '/usr/bin:/bin', APOLLO_TELEMETRY_DISABLED: 'true', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (data) => { logs += data; });
  child.stderr.on('data', (data) => { logs += data; });
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([new Promise((done) => child.once('exit', done)), delay(2000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    stub.closeAllConnections();
    stub.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}/`;
  for (let attempt = 0; ; attempt += 1) {
    if (child.exitCode !== null || attempt > 200) assert.fail(`Router did not start: ${logs}`);
    try { await fetch(`${url}not-a-graphql-route`); break; } catch { await delay(50); }
  }
  return async (headers) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ query: '{ me { name } }' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: { me: { name: 'Local fixture' } } });
    assert.equal(response.headers.get('x-comet-router-key'), null);
    // Raw headers, because a second copy would be merged in request.headers.
    const { rawHeaders, headers: sent } = received.at(-1);
    const keys = rawHeaders.filter((_, index) => index % 2 && rawHeaders[index - 1].toLowerCase() === 'x-comet-router-key');
    return { keys, sent };
  };
}

test('the test config only drops the operation limits', () => {
  assert.ok(baseline.includes('\nlimits:\n') && !unlicensed.includes('\nlimits:\n'));
  for (const key of ['headers', 'cors', 'telemetry']) assert.match(unlicensed, new RegExp(`^${key}:$`, 'm'));
});

test('services receive the router key, never the one a visitor sends', { skip: !binary, timeout: 30000 }, async (t) => {
  const send = await startRouter(t, { COMET_ROUTER_KEY: 'synthetic-router-key' });
  assert.deepEqual((await send({})).keys, ['synthetic-router-key']);
  const forged = await send({ 'X-Comet-Router-Key': 'forged', authorization: 'Bearer kept' });
  assert.deepEqual(forged.keys, ['synthetic-router-key']);
  assert.equal(forged.sent.authorization, 'Bearer kept');
});

test('the router still starts and serves without a key', { skip: !binary, timeout: 30000 }, async (t) => {
  const send = await startRouter(t, {});
  assert.deepEqual((await send({})).keys, ['']);
  assert.deepEqual((await send({ 'x-comet-router-key': 'forged' })).keys, ['']);
});
