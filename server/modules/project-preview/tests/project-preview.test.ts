import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { projectPreviewContent, projectPreviewRoutes } from '../index.js';

test('a signed-in user can preview one loopback port, stream JSON and revoke the grant', async (t) => {
  const target = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.ok(req.headers['x-forwarded-for']);
    if (req.url === '/next') { res.writeHead(302, { location: '/data?q=1' }).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'private=1' });
    res.end(JSON.stringify({ path: req.url, body: Buffer.concat(chunks).toString() }));
  });
  const app = express();
  app.use('/api/project-preview/:ticket/proxy/:port', projectPreviewContent);
  app.use('/api/project-preview', express.json(), (req, res, next) => {
    if (!req.headers.authorization) { res.sendStatus(401); return; }
    Object.assign(req, { user: { id: req.headers.authorization } }); next();
  }, projectPreviewRoutes);
  const gateway = http.createServer(app);
  for (const server of [target, gateway]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
  }
  const port = (target.address() as AddressInfo).port;
  const ownPort = (gateway.address() as AddressInfo).port;
  const base = 'http://127.0.0.1:' + ownPort;
  const open = (input: unknown, auth = 'owner') => fetch(base + '/api/project-preview/sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', authorization: auth }, body: JSON.stringify({ port: input }),
  });
  assert.equal((await open(port, '')).status, 401);
  for (const invalid of [80, ownPort, '7861', 65536]) assert.equal((await open(invalid)).status, 400);
  const opened = await open(port);
  assert.equal(opened.status, 201);
  const { id, path } = await opened.json() as { id: string; path: string };
  const url = base + path;
  assert.equal((await fetch(url.replace('/proxy/' + port, '/proxy/1234'))).status, 404);
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  assert.equal((await fetch(url, { method: 'OPTIONS', headers: { origin: 'null' } })).status, 204);
  const response = await fetch(url + 'data?q=1', { method: 'POST', body: '{"text":"中文"}', headers: {
    origin: 'null', cookie: 'foo=bar', authorization: 'private', 'content-type': 'application/json',
  } });
  assert.deepEqual(await response.json(), { path: '/data?q=1', body: '{"text":"中文"}' });
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('access-control-allow-origin'), 'null');
  assert.match(response.headers.get('content-security-policy') || '', /sandbox allow-scripts allow-forms;/);
  const redirect = await fetch(url + 'next', { redirect: 'manual' });
  assert.equal(redirect.headers.get('location'), path + 'data?q=1');
  const close = (user: string) => fetch(base + '/api/project-preview/sessions/' + id, { method: 'DELETE', headers: { authorization: user } });
  await close('other'); assert.equal((await fetch(url)).status, 200);
  await close('owner'); assert.equal((await fetch(url)).status, 404);
});
