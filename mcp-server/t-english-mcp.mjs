#!/usr/bin/env node
/**
 * T-English Local MCP Server (Model Context Protocol over stdio OR loopback Streamable HTTP, JSON-RPC 2.0)
 * Usage:
 *   node mcp-server/t-english-mcp.mjs           # stdio transport (default, 100% backward-compatible)
 *   node mcp-server/t-english-mcp.mjs --http    # loopback Streamable HTTP on 127.0.0.1:54848 (override TENGLISH_MCP_PORT)
 *
 * Compatible with Antigravity, Claude Desktop, Cursor, OpenAI Codex, Windsurf & Muse Remote MCP.
 */
import { createInterface } from 'node:readline';
import { handleMcpRequest } from './mcpCore.mjs';
import { createTEnglishMcpHttpServer } from './httpServer.mjs';
import { resolveTEnglishMcpPort } from './museRemote.mjs';

const args = process.argv.slice(2);
const useHttp =
  args.includes('--http') ||
  String(process.env.TENGLISH_MCP_TRANSPORT || process.env.TRANSPORT || '').trim().toLowerCase() === 'http';

if (useHttp) {
  const portFlagIdx = args.indexOf('--port');
  const cliPort = portFlagIdx >= 0 && args[portFlagIdx + 1] ? Number(args[portFlagIdx + 1]) : undefined;
  const port = Number.isInteger(cliPort) && cliPort >= 1024 && cliPort <= 65535 ? cliPort : resolveTEnglishMcpPort();
  const httpServer = createTEnglishMcpHttpServer({ port });

  httpServer
    .start()
    .then((info) => {
      process.stderr.write(
        `[t-english-mcp] Streamable HTTP listening on http://${info.host}:${info.port} (local: /mcp, muse: /muse/mcp)\n`
      );
    })
    .catch((err) => {
      process.stderr.write(`[t-english-mcp] Failed to start HTTP server: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });

  const shutdown = () => {
    void httpServer.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else {
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  function writeMessage(obj) {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  }

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const resp = handleMcpRequest(req);
      if (resp !== null) {
        writeMessage(resp);
      }
    } catch (err) {
      writeMessage({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
  });

  rl.on('close', () => {
    process.exit(0);
  });
}
