import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

const IDLE_TIMEOUT = 30 * 60_000;
const grants = new Map<string, { owner: string; port: number; expires: number }>();

/** Opens a short-lived grant for the authenticated preview routes, after confirming the local listener exists. */
export async function openProjectPreview(owner: string, port: number) {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(2500, () => socket.destroy(new Error('Connection timed out')));
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
  });
  const now = Date.now();
  for (const [id, grant] of grants) {
    if (grant.expires <= now) grants.delete(id);
  }
  const owned = [...grants].filter(([, grant]) => grant.owner === owner);
  if (owned.length >= 16) grants.delete(owned[0][0]);
  const id = randomBytes(24).toString('hex');
  grants.set(id, { owner, port, expires: now + IDLE_TIMEOUT });
  return { id, path: `/api/project-preview/${id}/proxy/${port}/` };
}

/** Revokes only the calling user's preview when their pane closes or switches ports. */
export function closeProjectPreview(owner: string, id: string) {
  if (grants.get(id)?.owner === owner) grants.delete(id);
}

/** Checks the capability and pins every resource request to the port selected by the signed-in user. */
export function previewPort(id: string, port: string) {
  const grant = grants.get(id);
  if (!grant || String(grant.port) !== port) return null;
  if (grant.expires <= Date.now()) {
    grants.delete(id);
    return null;
  }
  grant.expires = Date.now() + IDLE_TIMEOUT;
  return grant.port;
}

function fail(res: ServerResponse, status: number) {
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  for (const key of ['Content-Length', 'Content-Encoding', 'Content-Disposition', 'Content-Range']) res.removeHeader(key);
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Project preview unavailable. Check the local HTTP service and reopen the preview.');
}

/** Streams the raw HTTP body for the preview route. CloudCLI credentials and upstream cookies stay outside the frame. */
export function proxyProjectRequest(req: IncomingMessage, res: ServerResponse, port: number, prefix: string) {
  const requestPath = req.url || '/';
  if (!requestPath.startsWith('/') || requestPath.startsWith('//') || requestPath.includes('\\')) {
    fail(res, 400);
    return;
  }
  const localOrigin = `http://127.0.0.1:${port}`;
  const headers: IncomingHttpHeaders = { 'x-forwarded-for': req.socket.remoteAddress || 'unknown' };
  for (const key of ['accept', 'accept-language', 'accept-encoding', 'content-type', 'content-length', 'range', 'last-event-id']) {
    if (req.headers[key] !== undefined) headers[key] = req.headers[key];
  }
  const upstream = http.request({ hostname: '127.0.0.1', port, path: requestPath, method: req.method, headers }, (response) => {
    if (res.destroyed) { response.destroy(); return; }
    for (const key of ['content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges', 'content-disposition', 'x-frame-options']) {
      const value = response.headers[key];
      if (value !== undefined) res.setHeader(key, value);
    }
    const policy = response.headers['content-security-policy'];
    if (policy) res.appendHeader('Content-Security-Policy', policy);
    if (response.headers.location) {
      // A redirect stays inside this grant, including relative redirects from nested pages.
      let next: URL;
      try { next = new URL(response.headers.location, localOrigin + requestPath); }
      catch { response.destroy(); fail(res, 502); return; }
      if (next.origin !== localOrigin) { response.destroy(); fail(res, 502); return; }
      res.setHeader('Location', prefix + next.pathname + next.search + next.hash);
    }
    res.writeHead(response.statusCode || 502);
    response.on('error', () => res.destroy());
    res.on('close', () => response.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(60_000, () => upstream.destroy(new Error('Upstream timed out')));
  upstream.on('error', () => fail(res, 502));
  res.on('close', () => upstream.destroy());
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}
