import { Router, type RequestHandler, type Request } from 'express';

import { closeProjectPreview, openProjectPreview, previewPort, proxyProjectRequest } from './project-preview.service.js';

function owner(req: Request) {
  return String((req as Request & { user: { id: string | number } }).user.id);
}

/** Mounted by the server behind its regular API and login checks. */
export const projectPreviewRoutes = Router();
projectPreviewRoutes.post('/sessions', async (req, res) => {
  const port: unknown = req.body?.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535 || port === req.socket.localPort) {
    res.status(400).json({ error: 'Invalid project HTTP port' });
    return;
  }
  try {
    const session = await openProjectPreview(owner(req), port);
    res.set('Cache-Control', 'no-store').status(201).json(session);
  } catch {
    res.status(502).json({ error: 'Local HTTP service unavailable' });
  }
});
projectPreviewRoutes.delete('/sessions/:id', (req, res) => {
  closeProjectPreview(owner(req), req.params.id);
  res.sendStatus(204);
});

/** Mounted before JSON parsers and app CORS so streamed project bodies and the opaque frame retain their own policy. */
export const projectPreviewContent: RequestHandler = (req, res) => {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "sandbox allow-scripts allow-forms; frame-ancestors 'self'; worker-src 'none'; object-src 'none'; frame-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  const port = previewPort(String(req.params.ticket), String(req.params.port));
  if (!port) { res.status(404).type('text').send('Preview closed or expired. Reopen it from CloudCLI.'); return; }

  // Both module scripts and fetch() run with the sandbox's opaque origin.
  res.set({
    'Access-Control-Allow-Origin': 'null',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range, Last-Event-ID',
  });
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) { res.sendStatus(405); return; }
  if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== 'null') { res.sendStatus(403); return; }
  proxyProjectRequest(req, res, port, req.baseUrl);
};
