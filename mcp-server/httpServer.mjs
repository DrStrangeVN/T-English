// language: JavaScript (ESM), file: mcp-server/httpServer.mjs, runtime: Node.js 20+, target: T-English
import crypto from 'node:crypto';
import http from 'node:http';
import { handleMcpRequest, MCP_SERVER_INFO, MCP_TOOLS, resolveDataDir } from './mcpCore.mjs';
import {
  classifyTEnglishToolTier,
  hasRemoteProxyHeaders,
  isAllowedLoopbackHost,
  isAllowedLoopbackOrigin,
  isAllowedRemoteHost,
  isAllowedRemoteOrigin,
  isAllowedTailscaleHost,
  isValidPermissionTier,
  resolveTEnglishMcpPort,
  TEnglishMuseRemoteStore,
  tierAllows,
  verifyBearerHeader,
} from './museRemote.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function museCorsHeaders(origin) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (origin && isAllowedRemoteOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers.Vary = 'Origin';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, Mcp-Session-Id';
    headers['Access-Control-Allow-Methods'] = 'POST, DELETE, OPTIONS';
    headers['Access-Control-Expose-Headers'] = 'Mcp-Session-Id';
  }
  return headers;
}

function loopbackCorsHeaders(origin) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (origin && isAllowedLoopbackOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers.Vary = 'Origin';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  return headers;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Payload too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

function isLoopbackManagementRequest(req) {
  if (!isAllowedLoopbackHost(req.headers.host)) return false;
  if (hasRemoteProxyHeaders(req.headers)) return false;
  const origin = req.headers.origin;
  if (origin && !isAllowedLoopbackOrigin(origin)) return false;
  return true;
}

/**
 * Built-in zero-dependency loopback Streamable HTTP server for T-English MCP.
 * Always binds strictly to 127.0.0.1:<port> (default 54848, override TENGLISH_MCP_PORT)
 * and shares the exact same mcpCore.mjs registry & handlers as the stdio server.
 */
export function createTEnglishMcpHttpServer(options = {}) {
  const env = options.env ?? process.env;
  const requestedPort = options.port !== undefined ? options.port : resolveTEnglishMcpPort(env);
  const dataDir = resolveDataDir(options.dataDir, { env });
  const museStore =
    options.museStore ??
    new TEnglishMuseRemoteStore({
      securityDir: options.securityDir,
      env,
    });

  // Prime token & config files on startup (0700 dir / 0600 files unless env override)
  museStore.getToken();
  museStore.getConfig();

  const sessions = new Set();
  let boundPort = requestedPort;

  const dispatchMcpRpc = (rpcReq, strictTier) => {
    if (!rpcReq || typeof rpcReq !== 'object' || Array.isArray(rpcReq) || rpcReq.jsonrpc !== '2.0') {
      return {
        status: 400,
        payload: {
          jsonrpc: '2.0',
          id: rpcReq?.id ?? null,
          error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
        },
        sessionId: null,
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(rpcReq, 'id') && rpcReq.id !== undefined;
    if (!hasId) {
      // JSON-RPC 2.0 notification -> 202 Accepted
      return null;
    }

    const method = rpcReq.method;
    const params = rpcReq.params && typeof rpcReq.params === 'object' && !Array.isArray(rpcReq.params) ? rpcReq.params : {};

    if (strictTier !== null) {
      if (method === 'tools/list') {
        const filtered = MCP_TOOLS.filter((tool) => tierAllows(strictTier, classifyTEnglishToolTier(tool)));
        return {
          status: 200,
          payload: { jsonrpc: '2.0', id: rpcReq.id, result: { tools: filtered } },
          sessionId: null,
        };
      }

      if (method === 'tools/call') {
        const toolName = String(params.name || '');
        const requiredTier = classifyTEnglishToolTier(toolName);
        if (!tierAllows(strictTier, requiredTier)) {
          return {
            status: 403,
            payload: {
              jsonrpc: '2.0',
              id: rpcReq.id,
              error: {
                code: -32003,
                message: `Forbidden: tool "${toolName}" requires permission tier "${requiredTier}" (current: "${strictTier}")`,
              },
            },
            sessionId: null,
          };
        }
      }
    }

    const response = handleMcpRequest(rpcReq, { dataDir });
    if (response === null) return null;

    let sessionId = null;
    if (method === 'initialize' && !response.error) {
      sessionId = crypto.randomUUID();
      sessions.add(sessionId);
    }

    return { status: 200, payload: response, sessionId };
  };

  const handleStreamablePost = async (req, res, strictTier, corsHeaders) => {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const status = err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      sendJson(
        res,
        status,
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
        },
        corsHeaders
      );
      return;
    }

    let issuedSessionId = null;
    const extraHeaders = () => ({
      ...corsHeaders,
      ...(issuedSessionId ? { 'Mcp-Session-Id': issuedSessionId } : {}),
    });

    if (Array.isArray(body)) {
      if (body.length === 0) {
        sendJson(
          res,
          400,
          { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid empty JSON-RPC batch' } },
          corsHeaders
        );
        return;
      }
      const results = [];
      for (const item of body) {
        const outcome = dispatchMcpRpc(item, strictTier);
        if (outcome) {
          if (outcome.sessionId) issuedSessionId = outcome.sessionId;
          results.push(outcome);
        }
      }
      if (results.length === 0) {
        res.writeHead(202, corsHeaders);
        res.end();
        return;
      }
      const status = results.every((r) => r.status === 403) ? 403 : 200;
      sendJson(
        res,
        status,
        results.map((r) => r.payload),
        extraHeaders()
      );
      return;
    }

    const single = dispatchMcpRpc(body, strictTier);
    if (!single) {
      res.writeHead(202, corsHeaders);
      res.end();
      return;
    }
    if (single.sessionId) issuedSessionId = single.sessionId;
    sendJson(res, single.status, single.payload, extraHeaders());
  };

  const handleStrictMuseMcp = async (req, res) => {
    const cors = museCorsHeaders(req.headers.origin);

    if (!isAllowedRemoteHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden: disallowed Host header' }, cors);
      return;
    }
    if (!isAllowedRemoteOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden: disallowed Origin header' }, cors);
      return;
    }
    if (!verifyBearerHeader(req.headers.authorization, museStore.getToken())) {
      sendJson(
        res,
        401,
        { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: missing or invalid Muse Bearer token' } },
        { ...cors, 'WWW-Authenticate': 'Bearer realm="t-english-muse-mcp"' }
      );
      return;
    }

    const config = museStore.getConfig();
    if (!config.enabled) {
      sendJson(
        res,
        403,
        { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Muse Remote MCP is disabled' } },
        cors
      );
      return;
    }

    if (req.method === 'GET') {
      sendJson(
        res,
        405,
        { error: 'Method Not Allowed: use POST for Streamable HTTP JSON-RPC or DELETE to close session' },
        { ...cors, Allow: 'POST, DELETE' }
      );
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') sessions.delete(sid);
      res.writeHead(204, cors);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' }, { ...cors, Allow: 'POST, DELETE' });
      return;
    }

    await handleStreamablePost(req, res, config.permission, cors);
  };

  const handleLoopbackMcp = async (req, res) => {
    const cors = loopbackCorsHeaders(req.headers.origin);
    if (!isAllowedLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden: disallowed Host header' }, cors);
      return;
    }
    const origin = req.headers.origin;
    if (origin && !isAllowedLoopbackOrigin(origin)) {
      sendJson(res, 403, { error: 'Forbidden: disallowed Origin header' }, cors);
      return;
    }

    if (req.method === 'GET') {
      sendJson(
        res,
        405,
        { error: 'Method Not Allowed: use POST for Streamable HTTP JSON-RPC or DELETE to close session' },
        { ...cors, Allow: 'POST, DELETE' }
      );
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') sessions.delete(sid);
      res.writeHead(204, cors);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' }, { ...cors, Allow: 'POST, DELETE' });
      return;
    }

    await handleStreamablePost(req, res, null, cors);
  };

  const handleMuseManagement = async (req, res, reqUrl) => {
    if (!isLoopbackManagementRequest(req)) {
      sendJson(res, 403, { error: 'Forbidden: /v1/muse-mcp/* is strictly loopback-only' });
      return;
    }
    const cors = loopbackCorsHeaders(req.headers.origin);

    if (reqUrl.pathname === '/v1/muse-mcp/status' && req.method === 'GET') {
      const reveal = reqUrl.searchParams.get('reveal') === '1' || reqUrl.searchParams.get('reveal') === 'true';
      sendJson(res, 200, museStore.getStatusSnapshot(boundPort, reveal), cors);
      return;
    }

    if (reqUrl.pathname === '/v1/muse-mcp/config' && req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' }, cors);
        return;
      }
      if (body?.permission !== undefined && !isValidPermissionTier(body.permission)) {
        sendJson(res, 400, { error: 'Invalid permission tier (expected read_only, safe_control, or full)' }, cors);
        return;
      }
      museStore.updateConfig({
        enabled: typeof body?.enabled === 'boolean' ? body.enabled : undefined,
        permission: isValidPermissionTier(body?.permission) ? body.permission : undefined,
      });
      sendJson(res, 200, museStore.getStatusSnapshot(boundPort, false), cors);
      return;
    }

    if (reqUrl.pathname === '/v1/muse-mcp/rotate-token' && req.method === 'POST') {
      museStore.rotateToken();
      sendJson(res, 200, museStore.getStatusSnapshot(boundPort, true), cors);
      return;
    }

    sendJson(res, 404, { error: 'Not found' }, cors);
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort || requestedPort || 54848}`);
      const pathname = reqUrl.pathname;

      if (req.method === 'OPTIONS') {
        if (pathname === '/muse/mcp' || pathname === '/muse/mcp/' || pathname === '/mcp' || pathname === '/mcp/') {
          if (!isAllowedRemoteHost(req.headers.host) || !isAllowedRemoteOrigin(req.headers.origin)) {
            sendJson(res, 403, { error: 'Forbidden: disallowed Host or Origin' });
            return;
          }
          res.writeHead(204, museCorsHeaders(req.headers.origin));
          res.end();
          return;
        }
        if (pathname.startsWith('/v1/muse-mcp/')) {
          if (!isLoopbackManagementRequest(req)) {
            sendJson(res, 403, { error: 'Forbidden: /v1/muse-mcp/* is strictly loopback-only' });
            return;
          }
          res.writeHead(204, loopbackCorsHeaders(req.headers.origin));
          res.end();
          return;
        }
      }

      if (pathname.startsWith('/v1/muse-mcp/')) {
        await handleMuseManagement(req, res, reqUrl);
        return;
      }

      if (pathname === '/muse/mcp' || pathname === '/muse/mcp/') {
        await handleStrictMuseMcp(req, res);
        return;
      }

      if (pathname === '/mcp' || pathname === '/mcp/') {
        if (!isAllowedRemoteHost(req.headers.host)) {
          sendJson(res, 403, { error: 'Forbidden: disallowed Host header' });
          return;
        }
        if (isAllowedTailscaleHost(req.headers.host) || hasRemoteProxyHeaders(req.headers)) {
          await handleStrictMuseMcp(req, res);
          return;
        }
        await handleLoopbackMcp(req, res);
        return;
      }

      if (pathname === '/health' && req.method === 'GET') {
        if (!isLoopbackManagementRequest(req)) {
          sendJson(res, 403, { error: 'Forbidden: /health is strictly loopback-only' });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            server: MCP_SERVER_INFO.name,
            version: MCP_SERVER_INFO.version,
            transport: 'streamable-http',
            port: boundPort,
            mcpUrl: `http://127.0.0.1:${boundPort}/mcp`,
            museMcpUrl: `http://127.0.0.1:${boundPort}/muse/mcp`,
            toolCount: MCP_TOOLS.length,
          },
          loopbackCorsHeaders(req.headers.origin)
        );
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    })().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    });
  });

  return {
    server,
    museStore,
    get port() {
      return boundPort;
    },
    start() {
      return new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          const addr = server.address();
          boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
          resolve({
            host: '127.0.0.1',
            port: boundPort,
            mcpUrl: `http://127.0.0.1:${boundPort}/mcp`,
            museMcpUrl: `http://127.0.0.1:${boundPort}/muse/mcp`,
          });
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(requestedPort, '127.0.0.1');
      });
    },
    stop() {
      return new Promise((resolve) => {
        sessions.clear();
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
    },
  };
}
