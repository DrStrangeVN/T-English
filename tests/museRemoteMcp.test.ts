// language: TypeScript, file: tests/museRemoteMcp.test.ts, runtime: Node.js 20+ / Vitest, target: T-English
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error ESM .mjs server module without declaration file
import { createTEnglishMcpHttpServer } from '../mcp-server/httpServer.mjs';
import {
  DEFAULT_TENGLISH_MCP_PORT,
  MUSE_CONFIG_FILENAME,
  MUSE_TOKEN_FILENAME,
  resolveTEnglishMcpPort,
  TEnglishMuseRemoteStore,
  // @ts-expect-error ESM .mjs module without declaration file
} from '../mcp-server/museRemote.mjs';

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: <T = unknown>() => T;
}

function rawRequest(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        path: opts.path,
        method: opts.method ?? 'GET',
        headers: opts.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: <T = unknown>() => JSON.parse(body) as T,
          });
        });
      }
    );
    req.on('error', reject);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

describe('T-English Unified Muse Remote MCP Standard', () => {
  let tmpDir: string;
  let dataDir: string;
  let securityDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenglish-muse-mcp-'));
    dataDir = path.join(tmpDir, 'data');
    securityDir = path.join(tmpDir, 'security');
    fs.mkdirSync(dataDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves canonical port 54848 and supports TENGLISH_MCP_PORT + TENGLISH_MCP_REMOTE_TOKEN env overrides', () => {
    expect(DEFAULT_TENGLISH_MCP_PORT).toBe(54848);
    expect(resolveTEnglishMcpPort({})).toBe(54848);
    expect(resolveTEnglishMcpPort({ TENGLISH_MCP_PORT: '55848' })).toBe(55848);
    expect(resolveTEnglishMcpPort({ TENGLISH_MCP_PORT: 'bad' })).toBe(54848);

    const envToken = 'c'.repeat(64);
    const envSecurityDir = path.join(tmpDir, 'env-sec');
    const store = new TEnglishMuseRemoteStore({
      securityDir: envSecurityDir,
      env: { TENGLISH_MCP_REMOTE_TOKEN: envToken },
    });
    expect(store.getToken()).toBe(envToken);
    expect(store.getTokenSource()).toBe('env');
    expect(fs.existsSync(path.join(envSecurityDir, MUSE_TOKEN_FILENAME))).toBe(false);
  });

  it('keeps default stdio MCP transport 100% intact', async () => {
    const cliPath = path.resolve(process.cwd(), 'mcp-server/t-english-mcp.mjs');
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [cliPath], {
        env: { ...process.env, T_ENGLISH_DATA_DIR: dataDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) reject(new Error(`stdio exited ${code}: ${stderr}`));
        else resolve(stdout);
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stdio-check', version: '1.0' } },
        })}\n`
      );
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
      child.stdin.end();
    });

    const lines = output
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: number; result?: { serverInfo?: { name: string }; tools?: unknown[] } });
    expect(lines.length).toBe(2);
    expect(lines[0]?.result?.serverInfo?.name).toBe('t-english-mcp');
    expect(lines[1]?.result?.tools?.length).toBe(23);
  });

  it('enforces all 7 Muse Remote MCP invariants end-to-end while keeping loopback /mcp backward-compatible', async () => {
    const httpSrv = createTEnglishMcpHttpServer({
      port: 0,
      dataDir,
      securityDir,
      env: {},
    });
    const started = await httpSrv.start();
    const port: number = started.port;

    try {
      // 1. Verify 0700 dir / 0600 files & 256-bit hex token
      const tokenPath = path.join(securityDir, MUSE_TOKEN_FILENAME);
      const configPath = path.join(securityDir, MUSE_CONFIG_FILENAME);
      expect(fs.existsSync(tokenPath)).toBe(true);
      expect(fs.existsSync(configPath)).toBe(true);
      const token: string = httpSrv.museStore.getToken();
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      if (process.platform !== 'win32') {
        expect(fs.statSync(securityDir).mode & 0o777).toBe(0o700);
        expect(fs.statSync(tokenPath).mode & 0o777).toBe(0o600);
        expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      }

      const authHeaders = (extra: Record<string, string> = {}, tok = token): Record<string, string> => ({
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
        ...extra,
      });

      // 2. Strict Host & Origin allowlist -> 403
      const evilHost = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: {
          Host: 'evil.example.com',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      expect(evilHost.status).toBe(403);
      expect(evilHost.headers['cache-control']).toBe('no-store');

      const evilHostLocal = await rawRequest({
        port,
        path: '/mcp',
        method: 'POST',
        headers: { Host: 'evil.example.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      expect(evilHostLocal.status).toBe(403);

      for (const badOrigin of ['https://evil.example.com', 'http://mac.tailnet.ts.net', 'null']) {
        const badRes = await rawRequest({
          port,
          path: '/muse/mcp',
          method: 'POST',
          headers: authHeaders({ Origin: badOrigin }),
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        expect(badRes.status, `origin ${badOrigin} must be 403`).toBe(403);
      }

      // 3. Missing / wrong Bearer -> 401 + WWW-Authenticate: Bearer
      const noAuth = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      expect(noAuth.status).toBe(401);
      expect(String(noAuth.headers['www-authenticate'] ?? '')).toContain('Bearer');
      expect(noAuth.headers['cache-control']).toBe('no-store');

      const wrongAuth = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders({}, 'f'.repeat(64)),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      expect(wrongAuth.status).toBe(401);

      // 4. Tailscale / proxied /mcp enforces strict Muse guard
      const tsHeadersList: Array<{ name: string; headers: Record<string, string> }> = [
        { name: 'ts.net Host', headers: { Host: 'mac.tailnet.ts.net' } },
        { name: 'CGNAT IPv4', headers: { Host: '100.64.5.9:54848' } },
        { name: 'Tailscale IPv6', headers: { Host: '[fd7a:115c:a1e0::1]:54848' } },
        { name: 'X-Forwarded-For', headers: { Host: `127.0.0.1:${port}`, 'X-Forwarded-For': '100.64.5.9' } },
        { name: 'X-Forwarded-Host', headers: { Host: `127.0.0.1:${port}`, 'X-Forwarded-Host': 'mac.tailnet.ts.net' } },
        { name: 'Tailscale-User-Login', headers: { Host: `127.0.0.1:${port}`, 'Tailscale-User-Login': 'tri@example.com' } },
        { name: 'Tailscale-User-Name', headers: { Host: `127.0.0.1:${port}`, 'Tailscale-User-Name': 'Tri' } },
      ];
      for (const tc of tsHeadersList) {
        const res = await rawRequest({
          port,
          path: '/mcp',
          method: 'POST',
          headers: { ...tc.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }),
        });
        expect(res.status, `${tc.name} without Bearer must be 401`).toBe(401);
        expect(String(res.headers['www-authenticate'] ?? '')).toContain('Bearer');
      }

      const authedTs = await rawRequest({
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: 'mac.tailnet.ts.net',
          Origin: 'https://mac.tailnet.ts.net',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
      });
      expect(authedTs.status).toBe(200);
      expect(typeof authedTs.headers['mcp-session-id']).toBe('string');
      expect(authedTs.headers['cache-control']).toBe('no-store');

      // 5. Streamable HTTP semantics: GET 405, DELETE 204, initialize Mcp-Session-Id, notification 202
      const getRes = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'GET',
        headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` },
      });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.allow).toBe('POST, DELETE');
      expect(getRes.headers['cache-control']).toBe('no-store');

      const initRes = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
      });
      expect(initRes.status).toBe(200);
      const sid = String(initRes.headers['mcp-session-id'] ?? '');
      expect(sid.length).toBeGreaterThan(8);

      const notifRes = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders({ 'Mcp-Session-Id': sid }),
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      });
      expect(notifRes.status).toBe(202);
      expect(notifRes.headers['cache-control']).toBe('no-store');

      const delRes = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'DELETE',
        headers: { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sid },
      });
      expect(delRes.status).toBe(204);

      // 6. 3-tier permission gating: read_only -> safe_control -> full
      const listRo = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/list', params: {} }),
      });
      const roNames = listRo.json<{ result: { tools: Array<{ name: string }> } }>().result.tools.map((t) => t.name);
      expect(roNames).toContain('get_learning_dashboard');
      expect(roNames).not.toContain('add_flashcard');
      expect(roNames).not.toContain('delete_flashcard');

      const callRoOk = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: { name: 'get_learning_dashboard', arguments: {} },
        }),
      });
      expect(callRoOk.status).toBe(200);

      const callRoBlocked = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 22,
          method: 'tools/call',
          params: { name: 'add_flashcard', arguments: { word: 'resilient', meaningVi: 'kiên cường' } },
        }),
      });
      expect(callRoBlocked.status).toBe(403);
      expect(callRoBlocked.json<{ error: { code: number } }>().error.code).toBe(-32003);

      // Elevate to safe_control
      const setSc = await rawRequest({
        port,
        path: '/v1/muse-mcp/config',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission: 'safe_control' }),
      });
      expect(setSc.status).toBe(200);
      expect(setSc.json<{ permission: string }>().permission).toBe('safe_control');

      const listSc = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 23, method: 'tools/list', params: {} }),
      });
      const scNames = listSc.json<{ result: { tools: Array<{ name: string }> } }>().result.tools.map((t) => t.name);
      expect(scNames).toContain('add_flashcard');
      expect(scNames).not.toContain('delete_flashcard');

      const callScAdd = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 24,
          method: 'tools/call',
          params: { name: 'add_flashcard', arguments: { word: 'muse_probe_word', meaningVi: 'từ kiểm thử' } },
        }),
      });
      expect(callScAdd.status).toBe(200);
      expect(callScAdd.json<{ result: { isError?: boolean } }>().result.isError).toBeFalsy();

      const callScDelBlocked = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 25,
          method: 'tools/call',
          params: { name: 'delete_flashcard', arguments: { word: 'muse_probe_word' } },
        }),
      });
      expect(callScDelBlocked.status).toBe(403);
      expect(callScDelBlocked.json<{ error: { code: number } }>().error.code).toBe(-32003);

      // Elevate to full
      const setFull = await rawRequest({
        port,
        path: '/v1/muse-mcp/config',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission: 'full' }),
      });
      expect(setFull.status).toBe(200);

      const listFull = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 26, method: 'tools/list', params: {} }),
      });
      expect(listFull.json<{ result: { tools: unknown[] } }>().result.tools.length).toBe(23);

      const callFullDel = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 27,
          method: 'tools/call',
          params: { name: 'delete_flashcard', arguments: { word: 'muse_probe_word' } },
        }),
      });
      expect(callFullDel.status).toBe(200);
      expect(callFullDel.json<{ result: { isError?: boolean } }>().result.isError).toBeFalsy();

      // 7. Live On/Off switch + pure loopback /mcp backward-compatibility
      const disableRes = await rawRequest({
        port,
        path: '/v1/muse-mcp/config',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(disableRes.status).toBe(200);

      const disabledMuse = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 28, method: 'tools/list', params: {} }),
      });
      expect(disabledMuse.status).toBe(403);
      expect(disabledMuse.json<{ error: { code: number } }>().error.code).toBe(-32001);

      // Pure loopback /mcp stays usable without Bearer token even when Muse Remote is disabled
      const loopbackMcp = await rawRequest({
        port,
        path: '/mcp',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 29, method: 'tools/list', params: {} }),
      });
      expect(loopbackMcp.status).toBe(200);
      expect(loopbackMcp.json<{ result: { tools: unknown[] } }>().result.tools.length).toBe(23);

      // Re-enable
      await rawRequest({
        port,
        path: '/v1/muse-mcp/config',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

      // 8. Reveal & Rotate token live
      const maskedStatus = await rawRequest({
        port,
        path: '/v1/muse-mcp/status',
        method: 'GET',
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(maskedStatus.status).toBe(200);
      expect(maskedStatus.json<{ token?: string; tokenMasked: string }>().token).toBeUndefined();
      expect(maskedStatus.json<{ tokenMasked: string }>().tokenMasked).toContain('••••');

      const revealedStatus = await rawRequest({
        port,
        path: '/v1/muse-mcp/status?reveal=1',
        method: 'GET',
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(revealedStatus.json<{ token: string }>().token).toBe(token);

      const rotatedRes = await rawRequest({
        port,
        path: '/v1/muse-mcp/rotate-token',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(rotatedRes.status).toBe(200);
      const nextToken = rotatedRes.json<{ token: string }>().token;
      expect(nextToken).toMatch(/^[a-f0-9]{64}$/);
      expect(nextToken).not.toBe(token);

      const oldTok = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders({}, token),
        body: JSON.stringify({ jsonrpc: '2.0', id: 30, method: 'tools/list', params: {} }),
      });
      expect(oldTok.status).toBe(401);

      const newTok = await rawRequest({
        port,
        path: '/muse/mcp',
        method: 'POST',
        headers: authHeaders({}, nextToken),
        body: JSON.stringify({ jsonrpc: '2.0', id: 31, method: 'tools/list', params: {} }),
      });
      expect(newTok.status).toBe(200);

      // 9. Management endpoints strictly block Tailscale, proxy headers, and remote Origins
      for (const mgmtPath of ['/v1/muse-mcp/status', '/v1/muse-mcp/config', '/v1/muse-mcp/rotate-token']) {
        const method = mgmtPath.endsWith('status') ? 'GET' : 'POST';
        const tsMgmt = await rawRequest({
          port,
          path: mgmtPath,
          method,
          headers: { Host: 'mac.tailnet.ts.net' },
          body: method === 'POST' ? JSON.stringify({ enabled: false }) : undefined,
        });
        expect(tsMgmt.status, `${mgmtPath} Tailscale Host must be 403`).toBe(403);

        const proxyMgmt = await rawRequest({
          port,
          path: mgmtPath,
          method,
          headers: { Host: `127.0.0.1:${port}`, 'X-Forwarded-Host': 'mac.tailnet.ts.net' },
          body: method === 'POST' ? JSON.stringify({ enabled: false }) : undefined,
        });
        expect(proxyMgmt.status, `${mgmtPath} proxy header must be 403`).toBe(403);

        const remoteOriginMgmt = await rawRequest({
          port,
          path: mgmtPath,
          method,
          headers: { Host: `127.0.0.1:${port}`, Origin: 'https://mac.tailnet.ts.net' },
          body: method === 'POST' ? JSON.stringify({ enabled: false }) : undefined,
        });
        expect(remoteOriginMgmt.status, `${mgmtPath} remote Origin must be 403`).toBe(403);
      }
    } finally {
      await httpSrv.stop();
    }
  });
});
