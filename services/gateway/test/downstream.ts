import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** What a fake downstream service received. */
export interface ReceivedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** What a fake downstream service answers with. */
export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface FakeDownstream {
  /** Base URL, e.g. http://127.0.0.1:41234 */
  url: string;
  /** Every request received, oldest first. */
  received: ReceivedRequest[];
  /** Sets the reply for subsequent requests (default: 200 JSON echo of the request). */
  reply(next?: FakeReply | ((req: ReceivedRequest) => FakeReply)): void;
  close(): Promise<void>;
}

/**
 * A real HTTP server on 127.0.0.1 standing in for a domain service, so the
 * proxy is exercised over real sockets with Node's fetch. By default it
 * answers 200 with a JSON echo of what it received plus its `name`.
 */
export async function startFakeDownstream(name: string): Promise<FakeDownstream> {
  const received: ReceivedRequest[] = [];
  let replyWith: FakeReply | ((req: ReceivedRequest) => FakeReply) | undefined;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const got: ReceivedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      received.push(got);
      const reply = (typeof replyWith === 'function' ? replyWith(got) : replyWith) ?? {
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ service: name, method: got.method, url: got.url, body: got.body }),
      };
      res.writeHead(reply.status ?? 200, reply.headers ?? {});
      res.end(reply.body ?? '');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    received,
    reply(next) {
      replyWith = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A base URL with nothing listening (a port that was just freed). */
export async function unusedUrl(): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}
