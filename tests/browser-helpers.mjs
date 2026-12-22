import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export async function browser() {
  const version = await (
    await fetch(new URL('/json/version', process.env.CDP_URL || 'http://127.0.0.1:9333'), {
      signal: AbortSignal.timeout(10000),
    })
  ).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('CDP connection timed out'));
    }, 10000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = (e) => {
      clearTimeout(timer);
      reject(e);
    };
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data),
      request = pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(message.id);
    message.error
      ? request.reject(new Error(JSON.stringify(message.error)))
      : request.resolve(message.result);
  };
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error('Timeout: ' + method));
      }, 20000);
      pending.set(key, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: key, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  await call('Page.enable');
  await call('Runtime.enable');
  return {
    call,
    async evaluate(expression) {
      const result = await call('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (result.exceptionDetails)
        throw new Error(
          result.exceptionDetails.exception?.description || result.exceptionDetails.text,
        );
      return result.result.value;
    },
    async screenshot(path) {
      const { data } = await call('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
      });
      await fs.writeFile(path, Buffer.from(data, 'base64'));
    },
    async close() {
      await send('Target.closeTarget', { targetId });
      ws.close();
    },
  };
}

// 只提供当前源码；每次自建页面和临时端口，不复用用户标签。
export async function lab() {
  const root = fileURLToPath(new URL('../extension/', import.meta.url));
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname === '/fonts/Allo.woff2') {
        res.setHeader('Content-Type', 'font/woff2');
        res.end(await fs.readFile(path.join(root, 'fonts/Allo.woff2')));
        return;
      }
      if (pathname === '/icons/source.svg') {
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end(await fs.readFile(path.join(root, 'icons/source.svg')));
        return;
      }
      const name = path.basename(pathname);
      if (!/^[\w.-]+\.(js|css|html)$/.test(name)) {
        res.writeHead(404).end();
        return;
      }
      const body = await fs.readFile(path.join(root, name));
      res.setHeader(
        'Content-Type',
        name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html',
      );
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const b = await browser();
    return {
      b,
      origin: 'http://127.0.0.1:' + server.address().port,
      async close() {
        try {
          await b.close();
        } finally {
          await new Promise((r) => server.close(r));
        }
      },
    };
  } catch (error) {
    await new Promise((r) => server.close(r));
    throw error;
  }
}
