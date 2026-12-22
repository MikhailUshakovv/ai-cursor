#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP server for "AI Ёлка-курсор" Chrome Content Scripts (CCS).
 *
 * Bridges Antigravity (MCP over stdio) <-> Extension Service Worker (WebSocket on 127.0.0.1).
 * No chrome-devtools-mcp, no --remote-debugging-port, no npm dependencies.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import readline from 'node:readline';

const argv = process.argv.slice(2);
let port = 9333;
let defaultDelayMs = null; // null = honor extension popup rhythm ('alive' vs 'fast')
let defaultOrbitMs = null;
let debug = false;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--port' && argv[i + 1]) {
    port = Math.max(1024, Math.min(65535, Number(argv[++i]) || 9333));
  } else if (a === '--delay' && argv[i + 1]) {
    defaultDelayMs = Math.max(0, Number(argv[++i]) || 0);
  } else if (a === '--orbit' && argv[i + 1]) {
    defaultOrbitMs = Math.max(0, Number(argv[++i]) || 0);
  } else if (a === '--debug') {
    debug = true;
  }
}

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const PROTOCOL_VERSION = '2024-11-05';

function log(...args) {
  if (debug) {
    process.stderr.write(`[ccs-mcp] ${args.join(' ')}\n`);
  }
}

function logErr(...args) {
  process.stderr.write(`[ccs-mcp] ${args.join(' ')}\n`);
}

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

let activeClient = null;
let rpcSeq = 0;
const pendingRpc = new Map();

function rejectAllPending(reason) {
  for (const [id, entry] of pendingRpc) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pendingRpc.delete(id);
  }
}

function attachWsClient(socket) {
  if (activeClient && activeClient.socket !== socket) {
    try { activeClient.socket.destroy(); } catch (_) {}
  }

  let buffer = Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];
  let fragSize = 0;
  let closed = false;

  const client = {
    socket,
    sendText(str) {
      if (closed || socket.destroyed) return false;
      const payload = Buffer.from(str, 'utf8');
      socket.write(encodeWsFrame(0x1, payload));
      return true;
    },
    sendPong(payload) {
      if (closed || socket.destroyed) return;
      socket.write(encodeWsFrame(0xA, payload));
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        socket.end();
      } catch (_) {}
    },
  };

  activeClient = client;
  log('extension connected');

  function handleCompleteMessage(opcode, payload) {
    if (opcode === 0x8) {
      closed = true;
      socket.end();
      return;
    }
    if (opcode === 0x9) {
      client.sendPong(payload);
      return;
    }
    if (opcode === 0xA) {
      return;
    }
    if (opcode !== 0x1) return;

    let msg;
    try {
      msg = JSON.parse(payload.toString('utf8'));
    } catch (_) {
      logErr('invalid JSON from extension');
      return;
    }
    if (!msg) return;
    if (msg.type === 'hello') {
      log('hello from extension v' + (msg.version || '?'));
      return;
    }
    if (msg.type === 'ping') {
      client.sendText(JSON.stringify({ type: 'pong', t: msg.t || Date.now() }));
      return;
    }
    if (msg.type === 'pong') {
      return;
    }
    if (msg.id !== undefined && pendingRpc.has(msg.id)) {
      const entry = pendingRpc.get(msg.id);
      pendingRpc.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg.result);
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          logErr('frame exceeds max payload size');
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        logErr('frame exceeds max payload size');
        socket.destroy();
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      // Control frames cannot be fragmented
      if (opcode >= 0x8) {
        handleCompleteMessage(opcode, payload);
        continue;
      }

      if (opcode === 0x0) {
        if (fragOpcode === null) continue;
        fragSize += payload.length;
        if (fragSize > MAX_PAYLOAD_BYTES) {
          socket.destroy();
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragSize = 0;
          handleCompleteMessage(op, full);
        }
      } else if (fin) {
        handleCompleteMessage(opcode, payload);
      } else {
        fragOpcode = opcode;
        fragChunks = [payload];
        fragSize = payload.length;
      }
    }
  });

  const cleanup = () => {
    closed = true;
    if (activeClient === client) {
      activeClient = null;
      log('extension disconnected');
      rejectAllPending('Extension disconnected from CCS bridge.');
    }
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, server: 'ai-tree-cursor-ccs-mcp', connected: Boolean(activeClient) }));
});

server.on('upgrade', (req, socket) => {
  const origin = String(req.headers.origin || '');
  if (!origin.startsWith('chrome-extension://')) {
    log('rejected upgrade with origin:', origin || '(empty)');
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key || typeof key !== 'string') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n')
  );
  attachWsClient(socket);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    logErr(
      `port 127.0.0.1:${port} is already in use (another Antigravity window or ccs-mcp.mjs process is running). ` +
        `Close the duplicate process or launch with --port <other_port> and set the same port in the extension popup.`
    );
  } else {
    logErr(`server error on 127.0.0.1:${port}:`, err.message);
  }
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  log(`listening on ws://127.0.0.1:${port}`);
});

const pingInterval = setInterval(() => {
  if (activeClient) {
    activeClient.sendText(JSON.stringify({ type: 'ping', t: Date.now() }));
  }
}, 20000);
pingInterval.unref();

function callExtension(method, params = {}, timeoutMs = 15000) {
  if (!activeClient) {
    return Promise.reject(
      new Error(`Extension is not connected to ws://127.0.0.1:${port}. Open Opera/Chrome with "AI Ёлка-курсор" enabled.`)
    );
  }
  return new Promise((resolve, reject) => {
    const id = ++rpcSeq;
    const timer = setTimeout(() => {
      pendingRpc.delete(id);
      reject(new Error(`Timed out waiting for extension response to ${method}.`));
    }, timeoutMs);
    pendingRpc.set(id, { resolve, reject, timer });
    const sent = activeClient.sendText(JSON.stringify({ id, method, params }));
    if (!sent) {
      clearTimeout(timer);
      pendingRpc.delete(id);
      reject(new Error('Failed to send RPC to extension WebSocket.'));
    }
  });
}

const TOOLS = [
  {
    name: 'ccs_tabs',
    description: 'List open browser tabs (id, active, title, url, restricted).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ccs_navigate',
    description: 'Navigate a tab (or open a new tab) to URL and wait for load complete.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        tabId: { type: 'number' },
        newTab: { type: 'boolean' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_snapshot',
    description: 'Get compact DOM snapshot with interactive element refs (e1, e2...), visible images/canvas metadata, and clipped text.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        scope: { type: 'string', description: 'Optional CSS selector to scope snapshot.' },
        maxChars: { type: 'number', description: 'Max snapshot chars (default 4000).' },
        onlyInteractive: { type: 'boolean' },
        includeImages: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_click',
    description: 'Click an element by ref or (x,y) viewport coordinates with cursor animation.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        doubleClick: { type: 'boolean' },
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_fill',
    description: 'Fill input, textarea, or contenteditable element (React/Vue compatible) with orbit+type animation.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        value: { type: 'string' },
        clear: { type: 'boolean' },
        submit: { type: 'boolean' },
        tabId: { type: 'number' },
      },
      required: ['ref', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_select',
    description: 'Select an option in a <select> element by value or visible label.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        value: { type: 'string' },
        label: { type: 'string' },
        tabId: { type: 'number' },
      },
      required: ['ref'],
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_hover',
    description: 'Hover an element by ref or (x,y) coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_drag',
    description: 'Drag/connect one pair or a batch of pairs in one call (re-resolves refs before each drag to handle layout shifts). Fires Pointer, Mouse, and HTML5 DnD events with golden thread animation.',
    inputSchema: {
      type: 'object',
      properties: {
        fromRef: { type: 'string' },
        toRef: { type: 'string' },
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        pairs: {
          type: 'array',
          description: 'Optional batch of {fromRef,toRef,fromX,fromY,toX,toY} dragged sequentially.',
          items: {
            type: 'object',
            properties: {
              fromRef: { type: 'string' },
              toRef: { type: 'string' },
              fromX: { type: 'number' },
              fromY: { type: 'number' },
              toX: { type: 'number' },
              toY: { type: 'number' },
            },
            additionalProperties: false,
          },
        },
        steps: { type: 'number' },
        durationMs: { type: 'number' },
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_scroll',
    description: 'Scroll the page by deltaY/deltaX or scroll a ref element into view.',
    inputSchema: {
      type: 'object',
      properties: {
        deltaY: { type: 'number' },
        deltaX: { type: 'number' },
        ref: { type: 'string' },
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_press_key',
    description: 'Dispatch keyboard event (e.g. Enter, Escape, Tab, ArrowDown) on focused element or ref.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        ref: { type: 'string' },
        ctrl: { type: 'boolean' },
        shift: { type: 'boolean' },
        alt: { type: 'boolean' },
        tabId: { type: 'number' },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_wait_for',
    description: 'Wait until text or CSS selector appears on the page with sonar search animation.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        selector: { type: 'string' },
        timeoutMs: { type: 'number' },
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_screenshot',
    description: 'Capture visible viewport screenshot (JPEG q70 default). Supports auto-cropping to primary image/canvas (cropMedia:true) or a ref/selector.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        format: { type: 'string', enum: ['jpeg', 'png'] },
        quality: { type: 'number' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        cropMedia: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ccs_batch',
    description: 'Run multiple DOM steps (fill, click, select, drag, hover, scroll, press_key, wait_for, wait) in one round-trip, optionally returning a fresh snapshot afterward.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['click', 'fill', 'select', 'hover', 'drag', 'scroll', 'press_key', 'wait_for', 'wait'] },
              ref: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              value: { type: 'string' },
              label: { type: 'string' },
              clear: { type: 'boolean' },
              submit: { type: 'boolean' },
              doubleClick: { type: 'boolean' },
              fromRef: { type: 'string' },
              toRef: { type: 'string' },
              fromX: { type: 'number' },
              fromY: { type: 'number' },
              toX: { type: 'number' },
              toY: { type: 'number' },
              pairs: { type: 'array', items: { type: 'object' } },
              key: { type: 'string' },
              deltaY: { type: 'number' },
              deltaX: { type: 'number' },
              text: { type: 'string' },
              selector: { type: 'string' },
              ms: { type: 'number' },
              timeoutMs: { type: 'number' },
              steps: { type: 'number' },
              durationMs: { type: 'number' },
            },
            required: ['action'],
          },
        },
        snapshotAfter: { type: 'boolean' },
        settleMs: { type: 'number' },
        snapshotOpts: {
          type: 'object',
          properties: {
            scope: { type: 'string' },
            maxChars: { type: 'number' },
            onlyInteractive: { type: 'boolean' },
            includeImages: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        continueOnError: { type: 'boolean' },
      },
      required: ['steps'],
      additionalProperties: false,
    },
  },
];

function writeStdout(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'ccs_tabs': {
      const res = await callExtension('tabs.list');
      return textResult(JSON.stringify(res));
    }
    case 'ccs_navigate': {
      const res = await callExtension('tabs.navigate', args, 25000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_snapshot': {
      const res = await callExtension('dom.snapshot', args, 15000);
      if (!res?.ok) return textResult(res?.error || 'Snapshot failed', true);
      return textResult(res.snapshot);
    }
    case 'ccs_click': {
      const payload = defaultDelayMs !== null ? { ...args, delayMs: defaultDelayMs } : args;
      const res = await callExtension('dom.click', payload, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_fill': {
      const payload = defaultOrbitMs !== null ? { ...args, orbitMs: defaultOrbitMs } : args;
      const res = await callExtension('dom.fill', payload, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_select': {
      const res = await callExtension('dom.select', args, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_hover': {
      const payload = defaultDelayMs !== null ? { ...args, delayMs: Math.round(defaultDelayMs * 0.75) } : args;
      const res = await callExtension('dom.hover', payload, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_drag': {
      const pairsCount = Array.isArray(args.pairs) ? Math.max(1, args.pairs.length) : 1;
      const dragTimeout = Math.min(90000, 15000 + pairsCount * 4000);
      const res = await callExtension('dom.drag', args, dragTimeout);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_scroll': {
      const res = await callExtension('dom.scroll', args, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_press_key': {
      const res = await callExtension('dom.press_key', args, 15000);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_wait_for': {
      const timeout = Math.max(2000, Math.min(25000, (Number(args.timeoutMs) || 5000) + 2000));
      const res = await callExtension('dom.wait_for', args, timeout);
      return textResult(JSON.stringify(res), res?.ok === false);
    }
    case 'ccs_screenshot': {
      const res = await callExtension('tabs.screenshot', args, 15000);
      if (!res?.ok) return textResult(res?.error || 'Screenshot failed', true);
      return {
        content: [{ type: 'image', data: res.data, mimeType: res.mimeType || 'image/jpeg' }],
        isError: false,
      };
    }
    case 'ccs_batch': {
      const stepsArr = Array.isArray(args.steps) ? args.steps : [];
      const explicitWaitMs = stepsArr.reduce(
        (acc, s) => acc + (s && s.action === 'wait' ? Math.max(0, Number(s.ms) || 0) : 0),
        0
      );
      const batchTimeout = Math.min(120000, 15000 + stepsArr.length * 4000 + explicitWaitMs);
      const res = await callExtension('dom.batch', args, batchTimeout);
      if (!res) return textResult('Empty batch response', true);
      if (res.snapshot) {
        const meta = JSON.stringify({ ok: res.ok, completed: res.completed, error: res.error });
        return textResult(`${meta}\n\n${res.snapshot}`, res.ok === false);
      }
      return textResult(JSON.stringify(res), res.ok === false);
    }
    default:
      return textResult(`Unknown tool: ${name}`, true);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (_) {
    return;
  }
  const { id, method, params } = msg || {};
  if (!method) return;

  if (method === 'notifications/initialized' || id === undefined) {
    return;
  }

  if (method === 'initialize') {
    writeStdout({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'ai-tree-cursor-ccs', version: '3.0.0' },
      },
    });
    return;
  }

  if (method === 'ping') {
    writeStdout({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    writeStdout({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    try {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      writeStdout({ jsonrpc: '2.0', id, result });
    } catch (err) {
      writeStdout({
        jsonrpc: '2.0',
        id,
        result: textResult(err?.message || String(err), true),
      });
    }
    return;
  }

  writeStdout({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
});

rl.on('close', () => {
  clearInterval(pingInterval);
  if (activeClient) activeClient.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 200).unref();
});
