#!/usr/bin/env node
// 独立团队版零依赖 MCP Server（JSON-RPC 2.0 over stdio），与个人版 mcp.mjs 物理隔离，仅暴露团队只读分析工具。
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { assertSafeDataDir, ensureLayout, resolveConfig } from './lib/config.mjs';
import { openDatabase } from './lib/db.mjs';
import { executeTeamTool, TEAM_TOOL_DEFS } from './lib/mcp-team-tools.mjs';

const SERVER_INFO = { name: 'x-team-monitor', version: '0.1.0' };
const PROTOCOL_VERSION = '2024-11-05';

function writeMsg(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function err(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message: String(message || 'Error') } };
}

export async function handleTeamRpc(req, cfg) {
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0') {
    return err(req?.id ?? null, -32600, 'Invalid JSON-RPC request');
  }
  const { id, method, params } = req;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }
  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
  }
  if (method === 'ping') {
    return ok(id, {});
  }
  if (method === 'tools/list') {
    return ok(id, { tools: TEAM_TOOL_DEFS });
  }
  if (method === 'tools/call') {
    const toolName = params?.name;
    const rawArgs = params?.arguments;
    if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
      return err(id, -32602, 'Invalid params: arguments must be an object');
    }
    const toolArgs = rawArgs || {};
    const db = openDatabase(path.join(cfg.dataDir, 'monitor.db'));
    try {
      const data = await executeTeamTool(toolName, toolArgs, { db, dataDir: cfg.dataDir });
      return ok(id, {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      });
    } catch (error) {
      return ok(id, {
        isError: true,
        content: [{ type: 'text', text: error.message || String(error) }],
      });
    } finally {
      db.close();
    }
  }
  if (id === undefined) return null;
  return err(id, -32601, `Method not found: ${method}`);
}

export function startTeamMcpStdio(options = {}) {
  const cfg = resolveConfig(options);
  assertSafeDataDir(cfg.dataDir, cfg.appRoot);
  ensureLayout(cfg.dataDir);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeMsg(err(null, -32700, 'Parse error'));
        return;
      }
      try {
        const response = await handleTeamRpc(parsed, cfg);
        if (response) writeMsg(response);
      } catch (error) {
        writeMsg(err(parsed?.id ?? null, -32603, error.message));
      }
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startTeamMcpStdio();
}
