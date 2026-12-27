import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectHtmlWidthAttr, readAntigravityConversationWidth } from '@agy-dsh-collab/shared';
import { Response, SidecarApp } from 'sidecar_sdk';
import { createSidecarApi } from './sidecar-handlers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();
const api = createSidecarApi();

app.page('/', () =>
  injectHtmlWidthAttr(
    readFileSync(join(__dirname, 'index.html'), 'utf-8'),
    readAntigravityConversationWidth(),
  ),
);

app.api(
  '/styles.css',
  () =>
    new Response(readFileSync(join(__dirname, 'styles.css'), 'utf-8'), {
      contentType: 'text/css',
    }),
  'GET',
);

app.api(
  '/app.js',
  () =>
    new Response(readFileSync(join(__dirname, 'app.js'), 'utf-8'), {
      contentType: 'application/javascript',
    }),
  'GET',
);

app.api('/api/runs', async (data) => api.waitRunsSnapshot(data), 'GET');
app.api('/api/boards', async (data) => api.waitBoardsSnapshot(data), 'GET');
app.api('/api/board', async (data) => api.waitBoardSnapshot(data), 'GET');
app.api('/api/timeline', async (data) => api.waitTimelineSnapshot(data), 'GET');
app.api('/api/event', (data) => api.getEventDetail(data), 'GET');
app.api('/api/diff', async (data) => api.getDiff(data), 'GET');
app.api('/api/delete', async (data) => api.deleteRuns(data));
app.api('/api/runtime', () => api.checkRuntime(), 'POST');
app.api('/api/models', async (data) => api.getModelsSnapshot(data), 'GET');
app.api('/api/defaults', async (data) => api.setModelDefaults(data));
app.api(
  '/api/session-models',
  async (data) => {
    const res = await api.getSessionModelsSnapshot(data);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      contentType: 'application/json',
    });
  },
  'GET',
);
app.api(
  '/api/session-models',
  async (data) => {
    const res = await api.setSessionModels(data);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      contentType: 'application/json',
    });
  },
  'POST',
);
app.api(
  '/api/session-plan',
  async (data) => {
    const res = await api.getSessionPlanSnapshot(data);
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      contentType: 'application/json',
    });
  },
  'GET',
);

app.run();
