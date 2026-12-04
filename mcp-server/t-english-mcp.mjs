#!/usr/bin/env node
/**
 * T-English Local MCP Server (Model Context Protocol over stdio, JSON-RPC 2.0)
 * Usage:
 *   node mcp-server/t-english-mcp.mjs
 *
 * Compatible with Antigravity, Claude Desktop, Cursor, OpenAI Codex & Windsurf.
 */
import { createInterface } from 'node:readline';
import { handleMcpRequest } from './mcpCore.mjs';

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
