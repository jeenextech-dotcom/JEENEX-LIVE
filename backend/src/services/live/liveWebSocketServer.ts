import type {IncomingMessage, Server as HttpServer} from 'node:http';
import type {Duplex} from 'node:stream';
import {WebSocket, WebSocketServer} from 'ws';
import {getEnv} from '../../config/env.js';
import {logger} from '../../utils/logger.js';
import {
  getSharedLiveSessionCoordinator,
  type LiveSessionCoordinator,
} from './liveSessionService.js';

const LIVE_WS_PATH = '/api/v1/live/ws';
const MAX_MEDIA_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MiB per MediaRecorder timeslice chunk

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function rejectUpgradeSocket(socket: Duplex, statusLine: string, message: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${statusLine}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${message}`
    );
  } catch {
    // Ignore socket write error on broken pipe
  }
  try {
    socket.destroy();
  } catch {
    // Ignore destroy error
  }
}

export function attachLiveWebSocketServer(
  httpServer: HttpServer,
  coordinator: LiveSessionCoordinator = getSharedLiveSessionCoordinator()
): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MEDIA_CHUNK_BYTES,
  });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://localhost');
    if (parsedUrl.pathname !== LIVE_WS_PATH) {
      rejectUpgradeSocket(socket, '404 Not Found', 'Unknown WebSocket endpoint.');
      return;
    }

    const originHeader = req.headers.origin;
    if (originHeader) {
      const allowedOrigins = getEnv().FRONTEND_ORIGINS;
      if (!allowedOrigins.includes(originHeader)) {
        rejectUpgradeSocket(socket, '403 Forbidden', 'Origin not permitted.');
        return;
      }
    }

    const sessionId = parsedUrl.searchParams.get('sessionId')?.trim() ?? '';
    const ticket = parsedUrl.searchParams.get('ticket')?.trim() ?? '';
    if (!sessionId || !ticket) {
      rejectUpgradeSocket(socket, '401 Unauthorized', 'Missing sessionId or ingest ticket.');
      return;
    }

    const verification = coordinator.verifyAndConsumeWsTicket({sessionId, ticket});
    if (!verification.ok) {
      rejectUpgradeSocket(socket, '401 Unauthorized', verification.reason);
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, {sessionId, userId: verification.userId});
    });
  });

  wss.on(
    'connection',
    (
      ws: WebSocket,
      _req: IncomingMessage,
      context: {sessionId: string; userId: string}
    ) => {
      const {sessionId} = context;
      const relayManager = coordinator.getRelayManager();
      let chunkCount = 0;

      logger.info('Live ingest WebSocket connected', {sessionId});
      sendWsJson(ws, {
        type: 'connected',
        sessionId,
        timestamp: new Date().toISOString(),
      });

      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          return;
        }
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data as ArrayBuffer);

        if (buf.byteLength === 0) {
          return;
        }

        const wrote = relayManager.writeChunk(sessionId, buf);
        if (!wrote) {
          sendWsJson(ws, {
            type: 'relay_error',
            sessionId,
            message: 'FFmpeg RTMPS relay is not accepting media frames.',
          });
          ws.close(1011, 'Relay stopped');
          return;
        }

        chunkCount += 1;
        coordinator.markRelayChunkReceived(sessionId);

        if (chunkCount === 1 || chunkCount % 10 === 0) {
          const metrics = relayManager.getRelayMetrics(sessionId);
          sendWsJson(ws, {
            type: 'chunk_ack',
            sessionId,
            chunksReceived: metrics?.chunksReceived ?? chunkCount,
            bytesReceived: metrics?.bytesReceived ?? buf.byteLength,
          });
        }
      });

      ws.on('close', () => {
        logger.info('Live ingest WebSocket closed', {sessionId, chunkCount});
      });

      ws.on('error', (error) => {
        logger.warn('Live ingest WebSocket error', {
          sessionId,
          error: error.message,
        });
      });
    }
  );

  return wss;
}
