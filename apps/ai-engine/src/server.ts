import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { handleAgentWorkflow, handleAgentWorkflowResume } from './agents/http';
import { handleAiGenerate } from './chat/http';
import {
  handleWorkspaceFileApply,
  handleWorkspaceFilePropose,
  handleWorkspaceFileRead,
  handleWorkspaceFileRollback,
} from './filesystem/http';
import { getHealthResponse } from './health';
import {
  handleEmbedTexts,
  handleIndexChunkFile,
  handleIndexEnumerate,
} from './indexing/http';
import { handleCodebaseAsk } from './rag/http';
import { handleWorkspaceScan } from './scanner/http';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function notFound(res: ServerResponse): void {
  sendJson(res, 404, {
    status: 'error',
    service: 'ai-engine',
    timestamp: new Date().toISOString(),
    message: 'Not found',
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  if (method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, getHealthResponse());
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/scan') {
    await handleWorkspaceScan(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/index/enumerate') {
    await handleIndexEnumerate(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/index/chunk-file') {
    await handleIndexChunkFile(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/file/read') {
    await handleWorkspaceFileRead(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/file/propose') {
    await handleWorkspaceFilePropose(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/file/apply') {
    await handleWorkspaceFileApply(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/workspace/file/rollback') {
    await handleWorkspaceFileRollback(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/embeddings') {
    await handleEmbedTexts(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/ai/generate') {
    await handleAiGenerate(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/ai/codebase-ask') {
    await handleCodebaseAsk(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/agent/plan-run') {
    await handleAgentWorkflow(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/internal/agent/plan-run/resume') {
    await handleAgentWorkflowResume(req, res);
    return;
  }

  notFound(res);
}

export function createAiEngineServer(): Server {
  return createServer((req, res) => {
    handleRequest(req, res).catch((_error: unknown) => {
      console.error('[ai-engine] request error');
      sendJson(res, 500, {
        status: 'error',
        service: 'ai-engine',
        timestamp: new Date().toISOString(),
        message: 'Internal server error',
      });
    });
  });
}
