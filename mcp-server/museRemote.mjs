// language: JavaScript (ESM), file: mcp-server/museRemote.mjs, runtime: Node.js 20+, target: T-English
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCP_TOOLS } from './mcpCore.mjs';

export const DEFAULT_TENGLISH_MCP_PORT = 54848;
export const TENGLISH_APP_SLUG = 't-english';
export const TENGLISH_APP_FOLDER = 'T-English';
export const MUSE_TOKEN_FILENAME = '.mcp-remote-token';
export const MUSE_CONFIG_FILENAME = 'mcp-remote-config.json';

const TIER_RANK = {
  read_only: 0,
  safe_control: 1,
  full: 2,
};

const FULL_TIER_TOOLS = new Set(['delete_flashcard', 'manage_memory_ledger']);
const DESTRUCTIVE_MARKERS = ['delete', 'remove', 'reset', 'wipe', 'drop', 'destroy', 'clear', 'purge', 'uninstall', 'kill', 'exec', 'shell'];

export function resolveTEnglishMcpPort(env = process.env) {
  const raw = Number(env.TENGLISH_MCP_PORT);
  if (Number.isInteger(raw) && raw >= 1024 && raw <= 65535) {
    return raw;
  }
  return DEFAULT_TENGLISH_MCP_PORT;
}

export function isValidPermissionTier(raw) {
  return raw === 'read_only' || raw === 'safe_control' || raw === 'full';
}

export function tierAllows(current, required) {
  return (TIER_RANK[current] ?? 0) >= (TIER_RANK[required] ?? 2);
}

export function resolveDefaultSecurityDir(env = process.env) {
  const explicit = typeof env.TENGLISH_SECURITY_DIR === 'string' ? env.TENGLISH_SECURITY_DIR.trim() : '';
  if (explicit) return explicit;
  if (env.NODE_ENV === 'test' || env.VITEST || env.NODE_TEST_CONTEXT) {
    return path.join(os.tmpdir(), 't-english-test-remote-mcp', 'security');
  }
  let home = os.homedir();
  try {
    const realHome = os.userInfo()?.homedir;
    if (realHome && realHome.trim()) home = realHome.trim();
  } catch {
    // fallback to os.homedir()
  }
  return path.join(home, 'Library', 'Application Support', TENGLISH_APP_FOLDER, 'security');
}

export function generateRemoteTokenHex() {
  return crypto.randomBytes(32).toString('hex');
}

export function maskRemoteToken(token) {
  if (!token || token.length <= 12) return '••••••••';
  return `${token.slice(0, 6)}••••${token.slice(-4)}`;
}

export function constantTimeTokenEqual(expected, provided) {
  if (!expected || !provided) return false;
  const a = Buffer.from(String(expected), 'utf8');
  const b = Buffer.from(String(provided), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyBearerHeader(rawHeader, expectedToken) {
  if (!expectedToken || !rawHeader) return false;
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof header !== 'string') return false;
  const trimmed = header.trim();
  if (trimmed.length <= 7 || trimmed.slice(0, 7).toLowerCase() !== 'bearer ') return false;
  const provided = trimmed.slice(7).trim();
  if (!provided) return false;
  return constantTimeTokenEqual(expectedToken, provided);
}

function isValidPortString(raw) {
  if (!/^\d{1,5}$/.test(raw)) return false;
  const port = Number(raw);
  return port >= 1 && port <= 65535;
}

export function isAllowedLoopbackHost(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false;
  const lower = rawHost.trim().toLowerCase();
  if (!lower) return false;
  if (lower.startsWith('[::1]')) {
    if (lower === '[::1]') return true;
    if (!lower.startsWith('[::1]:')) return false;
    return isValidPortString(lower.slice('[::1]:'.length));
  }
  const colonIdx = lower.indexOf(':');
  const hostOnly = colonIdx >= 0 ? lower.slice(0, colonIdx) : lower;
  const portPart = colonIdx >= 0 ? lower.slice(colonIdx + 1) : '';
  if (hostOnly !== '127.0.0.1' && hostOnly !== 'localhost') return false;
  if (colonIdx >= 0 && !isValidPortString(portPart)) return false;
  return true;
}

export function isAllowedTailscaleHost(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false;
  const lower = rawHost.trim().toLowerCase();
  if (!lower) return false;

  if (lower.startsWith('[')) {
    const closeIdx = lower.indexOf(']');
    if (closeIdx < 0) return false;
    const ipv6 = lower.slice(1, closeIdx);
    const tail = lower.slice(closeIdx + 1);
    if (tail && (!tail.startsWith(':') || !isValidPortString(tail.slice(1)))) return false;
    return isTailscaleIpv6(ipv6);
  }

  const colonIdx = lower.indexOf(':');
  const hostOnly = colonIdx >= 0 ? lower.slice(0, colonIdx) : lower;
  const portPart = colonIdx >= 0 ? lower.slice(colonIdx + 1) : '';
  if (colonIdx >= 0 && !isValidPortString(portPart)) return false;

  if (hostOnly.endsWith('.ts.net')) {
    const labelPart = hostOnly.slice(0, -'.ts.net'.length);
    return labelPart.length > 0 && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(labelPart);
  }

  return isTailscaleCgnatIpv4(hostOnly);
}

function isTailscaleCgnatIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function isTailscaleIpv6(ip) {
  if (!/^[0-9a-f:]+$/.test(ip)) return false;
  const groups = ip.split(':');
  return groups[0] === 'fd7a' && groups[1] === '115c' && groups[2] === 'a1e0';
}

export function isAllowedRemoteHost(rawHost) {
  return isAllowedLoopbackHost(rawHost) || isAllowedTailscaleHost(rawHost);
}

export function isAllowedLoopbackOrigin(rawOrigin) {
  if (!rawOrigin || typeof rawOrigin !== 'string') return false;
  if (rawOrigin.trim().toLowerCase() === 'null') return false;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return isAllowedLoopbackHost(host);
  } catch {
    return false;
  }
}

export function isAllowedRemoteOrigin(rawOrigin) {
  if (rawOrigin === undefined || rawOrigin === null || rawOrigin === '') return true;
  if (typeof rawOrigin !== 'string') return false;
  const trimmed = rawOrigin.trim();
  if (!trimmed) return true;
  if (trimmed.toLowerCase() === 'null') return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    if (isAllowedLoopbackHost(host)) {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    if (isAllowedTailscaleHost(host)) {
      return parsed.protocol === 'https:';
    }
    return false;
  } catch {
    return false;
  }
}

export function hasRemoteProxyHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false;
  return Boolean(
    headers['x-forwarded-for'] ||
      headers['x-forwarded-host'] ||
      headers['tailscale-user-login'] ||
      headers['tailscale-user-name']
  );
}

const TOOL_BY_NAME = new Map(MCP_TOOLS.map((t) => [t.name, t]));

export function classifyTEnglishToolTier(toolOrName) {
  const tool = typeof toolOrName === 'string' ? TOOL_BY_NAME.get(toolOrName) : toolOrName;
  const name = typeof toolOrName === 'string' ? toolOrName : String(toolOrName?.name || '');
  const lower = name.toLowerCase();

  if (FULL_TIER_TOOLS.has(lower)) return 'full';
  if (tool?.annotations?.destructiveHint === true) return 'full';
  if (DESTRUCTIVE_MARKERS.some((m) => lower === m || lower.startsWith(`${m}_`) || lower.includes(`_${m}`))) {
    return 'full';
  }
  if (tool?.annotations?.readOnlyHint === true) return 'read_only';
  if (
    lower.startsWith('get_') ||
    lower.startsWith('list_') ||
    lower.startsWith('search_') ||
    lower.startsWith('analyze_') ||
    lower.startsWith('grade_') ||
    lower.startsWith('lookup_') ||
    lower.startsWith('export_') ||
    lower.startsWith('generate_')
  ) {
    return 'read_only';
  }
  return 'safe_control';
}

function ensureSecurityDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore
    }
  }
}

function writePrivateFileAtomic(filePath, content) {
  ensureSecurityDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tmpPath, filePath);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
  }
}

export class TEnglishMuseRemoteStore {
  constructor(options = {}) {
    this.env = options.env ?? process.env;
    this.securityDir = options.securityDir ?? resolveDefaultSecurityDir(this.env);
    this.tokenPath = path.join(this.securityDir, MUSE_TOKEN_FILENAME);
    this.configPath = path.join(this.securityDir, MUSE_CONFIG_FILENAME);
    this.cachedToken = null;
    this.cachedConfig = null;
  }

  getTokenSource() {
    const envTok = typeof this.env.TENGLISH_MCP_REMOTE_TOKEN === 'string' ? this.env.TENGLISH_MCP_REMOTE_TOKEN.trim() : '';
    return envTok ? 'env' : 'file';
  }

  getToken() {
    const envTok = typeof this.env.TENGLISH_MCP_REMOTE_TOKEN === 'string' ? this.env.TENGLISH_MCP_REMOTE_TOKEN.trim() : '';
    if (envTok) return envTok;

    if (this.cachedToken) return this.cachedToken;

    if (fs.existsSync(this.tokenPath)) {
      const existing = fs.readFileSync(this.tokenPath, 'utf8').trim();
      if (existing.length >= 32) {
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.tokenPath, 0o600);
          } catch {
            // ignore
          }
        }
        this.cachedToken = existing;
        return existing;
      }
    }

    const fresh = generateRemoteTokenHex();
    writePrivateFileAtomic(this.tokenPath, `${fresh}\n`);
    this.cachedToken = fresh;
    return fresh;
  }

  rotateToken() {
    const fresh = generateRemoteTokenHex();
    writePrivateFileAtomic(this.tokenPath, `${fresh}\n`);
    this.cachedToken = fresh;
    return fresh;
  }

  getConfig() {
    if (this.cachedConfig) return { ...this.cachedConfig };

    let enabled = true;
    let permission = 'read_only';

    if (fs.existsSync(this.configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (typeof parsed?.enabled === 'boolean') enabled = parsed.enabled;
        if (isValidPermissionTier(parsed?.permission)) permission = parsed.permission;
      } catch {
        // fall back to safe defaults
      }
    } else {
      const envEnabled = typeof this.env.TENGLISH_MCP_REMOTE_ENABLED === 'string' ? this.env.TENGLISH_MCP_REMOTE_ENABLED.trim().toLowerCase() : '';
      if (envEnabled === '0' || envEnabled === 'false' || envEnabled === 'off') enabled = false;
      const envPerm = typeof this.env.TENGLISH_MCP_REMOTE_PERMISSION === 'string' ? this.env.TENGLISH_MCP_REMOTE_PERMISSION.trim() : '';
      if (isValidPermissionTier(envPerm)) permission = envPerm;
      writePrivateFileAtomic(this.configPath, `${JSON.stringify({ enabled, permission }, null, 2)}\n`);
    }

    this.cachedConfig = { enabled, permission };
    return { ...this.cachedConfig };
  }

  updateConfig(patch) {
    const current = this.getConfig();
    const next = {
      enabled: typeof patch?.enabled === 'boolean' ? patch.enabled : current.enabled,
      permission: isValidPermissionTier(patch?.permission) ? patch.permission : current.permission,
    };
    writePrivateFileAtomic(this.configPath, `${JSON.stringify(next, null, 2)}\n`);
    this.cachedConfig = next;
    return { ...next };
  }

  getStatusSnapshot(port, includeToken = false) {
    const config = this.getConfig();
    const token = this.getToken();
    const allowedCount = MCP_TOOLS.filter((t) => tierAllows(config.permission, classifyTEnglishToolTier(t))).length;
    return {
      app: TENGLISH_APP_SLUG,
      enabled: config.enabled,
      permission: config.permission,
      port,
      endpoint: `http://127.0.0.1:${port}/muse/mcp`,
      localMcpEndpoint: `http://127.0.0.1:${port}/mcp`,
      tailscaleServeCommand: `tailscale serve --bg --set-path /muse/t-english http://127.0.0.1:${port}/muse/mcp`,
      tokenSource: this.getTokenSource(),
      tokenMasked: maskRemoteToken(token),
      tokenFile: this.tokenPath,
      ...(includeToken ? { token } : {}),
      toolsAllowedCount: allowedCount,
      toolsTotalCount: MCP_TOOLS.length,
    };
  }
}
