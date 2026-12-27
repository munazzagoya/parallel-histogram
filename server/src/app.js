import os from 'node:os';
import express from 'express';
import { HttpError } from './experiment-manager.js';
import { validateExperimentRequest } from './validation.js';

function csvCell(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

function experimentCsv(record) {
  if (!record.result) {
    throw new HttpError(409, 'experiment has no completed result to export');
  }
  const metrics = record.result.metrics;
  const columns = [
    'id',
    'status',
    'createdAt',
    'items',
    'bins',
    'distribution',
    'variant',
    'selected_variant',
    'threads_requested',
    'threads_used_samples',
    'seed',
    'warmups',
    'repeats',
    'private_memory_bytes',
    'verified'
  ];
  const values = [
    record.id,
    record.status,
    record.createdAt,
    record.result.items,
    record.result.bins,
    record.result.distribution,
    record.result.variant,
    record.result.selected_variant,
    record.result.threads_requested,
    record.result.threads_used_samples,
    record.result.seed,
    record.result.warmups,
    record.result.repeats,
    record.result.private_memory_bytes,
    record.result.verified
  ];
  for (const name of [
    'validation_ms',
    'selection_ms',
    'allocation_ms',
    'count_ms',
    'merge_ms',
    'total_ms',
    'throughput_mitems_per_second'
  ]) {
    for (const statistic of ['min', 'median', 'max', 'samples']) {
      columns.push(`${name}_${statistic}`);
      values.push(metrics[name][statistic]);
    }
  }
  return `${columns.join(',')}\r\n${values.map(csvCell).join(',')}\r\n`;
}

function sendEvent(response, event) {
  response.write(`id: ${event.id}\n`);
  response.write(`event: ${event.type}\n`);
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function createApp(manager, { uiDirectory } = {}) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/api/system', (_request, response) => {
    const processors = os.cpus();
    response.json({
      platform: process.platform,
      release: os.release(),
      architecture: os.arch(),
      cpuModel: processors[0]?.model ?? 'unknown',
      logicalCores: processors.length,
      totalMemoryBytes: os.totalmem(),
      availableMemoryBytes: os.freemem(),
      threadBinding: { OMP_PROC_BIND: 'close', OMP_PLACES: 'cores' }
    });
  });

  app.get('/api/experiments', async (_request, response, next) => {
    try {
      response.json(await manager.listExperiments());
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/experiments', async (request, response, next) => {
    try {
      const config = validateExperimentRequest(request.body);
      response.status(202).json(await manager.start(config));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/experiments/:id/events', async (request, response, next) => {
    let unsubscribe = () => {};
    let heartbeat;
    try {
      const experiment = await manager.getExperiment(request.params.id);
      if (!experiment) {
        throw new HttpError(404, 'experiment not found');
      }

      response.status(200);
      response.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      response.flushHeaders();
      let lastSentId = Number(request.get('Last-Event-ID')) || 0;
      let ended = false;
      const send = (event) => {
        if (ended || event.id <= lastSentId) {
          return;
        }
        lastSentId = event.id;
        sendEvent(response, event);
        if (['completed', 'cancelled', 'failed'].includes(event.type)) {
          ended = true;
          response.end();
        }
      };

      unsubscribe = manager.subscribe(request.params.id, send);
      request.on('close', () => {
        ended = true;
        unsubscribe();
        clearInterval(heartbeat);
      });
      heartbeat = setInterval(() => {
        if (!ended) {
          response.write(': keep-alive\n\n');
        }
      }, 15_000);

      const history = await manager.eventsFor(request.params.id);
      if (!history) {
        throw new HttpError(404, 'experiment not found');
      }
      for (const event of history) {
        send(event);
      }
      if (!ended && ['completed', 'cancelled', 'failed'].includes(experiment.status)) {
        ended = true;
        response.end();
      }
    } catch (error) {
      unsubscribe();
      clearInterval(heartbeat);
      if (response.headersSent) {
        response.end();
      } else {
        next(error);
      }
    }
  });

  app.delete('/api/experiments/:id', async (request, response, next) => {
    try {
      response.status(202).json(await manager.cancel(request.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/experiments/:id/export', async (request, response, next) => {
    try {
      const experiment = await manager.getExperiment(request.params.id);
      if (!experiment) {
        throw new HttpError(404, 'experiment not found');
      }
      const format = request.query.format ?? 'json';
      if (format === 'json') {
        response.type('application/json')
          .attachment(`experiment-${experiment.id}.json`)
          .send(JSON.stringify(experiment, null, 2));
      } else if (format === 'csv') {
        response.type('text/csv')
          .attachment(`experiment-${experiment.id}.csv`)
          .send(experimentCsv(experiment));
      } else {
        throw new HttpError(400, 'format must be json or csv');
      }
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/experiments/:id', async (request, response, next) => {
    try {
      const experiment = await manager.getExperiment(request.params.id);
      if (!experiment) {
        throw new HttpError(404, 'experiment not found');
      }
      response.json(experiment);
    } catch (error) {
      next(error);
    }
  });

  if (uiDirectory) {
    app.use(express.static(uiDirectory, { index: false }));
    app.use((request, response, next) => {
      if (request.method !== 'GET' ||
          request.path === '/api' ||
          request.path.startsWith('/api/')) {
        next();
        return;
      }
      response.sendFile('index.html', { root: uiDirectory }, (error) => {
        if (error) {
          next(error);
        }
      });
    });
  }

  app.use((error, _request, response, _next) => {
    if (response.headersSent) {
      return;
    }
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) {
      console.error('API request failed:', error);
    }
    response.status(status).json({ error: error.message || 'internal server error' });
  });

  return app;
}
