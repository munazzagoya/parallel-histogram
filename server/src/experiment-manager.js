import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const terminalStatuses = new Set(['completed', 'cancelled', 'failed']);
const maximumOutputBytes = 2 * 1024 * 1024;
const maximumErrorBytes = 64 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function publicRecord(record, includeFinalizing = false) {
  const { child, cancelRequested, finalizing, ...visible } = record;
  if (finalizing && !includeFinalizing) {
    visible.status = 'running';
    const lastEvent = visible.events[visible.events.length - 1];
    if (lastEvent && terminalStatuses.has(lastEvent.type)) {
      visible.events = visible.events.slice(0, -1);
    }
  }
  return structuredClone(visible);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export class ExperimentManager extends EventEmitter {
  constructor({
    projectRoot,
    enginePath,
    resultsDirectory,
    spawnProcess = spawn,
    baseEnvironment = process.env
  }) {
    super();
    this.projectRoot = projectRoot;
    this.enginePath = enginePath;
    this.resultsDirectory = resultsDirectory;
    this.spawnProcess = spawnProcess;
    this.baseEnvironment = baseEnvironment;
    this.active = null;
  }

  async start(config) {
    if (this.active) {
      throw new HttpError(409, 'another benchmark is already running');
    }

    const now = new Date().toISOString();
    const record = {
      id: randomUUID(),
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      config,
      threadSettings: {
        OMP_PROC_BIND: 'close',
        OMP_PLACES: 'cores',
        OMP_DYNAMIC: 'FALSE'
      },
      events: [],
      child: null,
      cancelRequested: false
    };
    this.active = record;
    this.publish(record, 'status', { status: 'queued' });

    try {
      await this.persist(record);
    } catch (error) {
      this.active = null;
      throw error;
    }

    void this.execute(record);
    return publicRecord(record);
  }

  async cancel(id) {
    this.validateId(id);
    if (!this.active || this.active.id !== id) {
      const record = await this.getExperiment(id);
      if (!record) {
        throw new HttpError(404, 'experiment not found');
      }
      throw new HttpError(409, `experiment is already ${record.status}`);
    }

    const record = this.active;
    if (record.cancelRequested) {
      return publicRecord(record);
    }
    if (terminalStatuses.has(record.status)) {
      throw new HttpError(409, `experiment is already ${record.status}`);
    }
    record.cancelRequested = true;
    record.status = 'cancelling';
    this.publish(record, 'status', { status: 'cancelling' });
    if (record.child) {
      record.child.kill();
    }
    return publicRecord(record);
  }

  subscribe(id, listener) {
    this.validateId(id);
    const eventName = `experiment:${id}`;
    this.on(eventName, listener);
    return () => this.off(eventName, listener);
  }

  async eventsFor(id) {
    const record = await this.getExperiment(id);
    return record?.events ?? null;
  }

  async getExperiment(id) {
    this.validateId(id);
    if (this.active?.id === id) {
      return publicRecord(this.active);
    }
    try {
      const contents = await fs.readFile(this.filePath(id), 'utf8');
      return JSON.parse(contents);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async listExperiments() {
    let names;
    try {
      names = await fs.readdir(this.resultsDirectory);
    } catch (error) {
      if (error.code === 'ENOENT') {
        names = [];
      } else {
        throw error;
      }
    }

    const records = [];
    for (const name of names) {
      if (!name.endsWith('.json') || !idPattern.test(name.slice(0, -5))) {
        continue;
      }
      if (this.active && name === `${this.active.id}.json`) {
        continue;
      }
      const contents = await fs.readFile(path.join(this.resultsDirectory, name), 'utf8');
      records.push(JSON.parse(contents));
    }
    if (this.active && !records.some((record) => record.id === this.active.id)) {
      records.push(publicRecord(this.active));
    }
    records.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return records;
  }

  validateId(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) {
      throw new HttpError(400, 'experiment id must be a UUID');
    }
  }

  filePath(id) {
    this.validateId(id);
    return path.join(this.resultsDirectory, `${id}.json`);
  }

  async persist(record, includeFinalizing = false) {
    await fs.mkdir(this.resultsDirectory, { recursive: true });
    record.updatedAt = new Date().toISOString();
    const temporaryPath = path.join(this.resultsDirectory, `.${record.id}.tmp`);
    await fs.writeFile(
      temporaryPath,
      JSON.stringify(publicRecord(record, includeFinalizing), null, 2),
      'utf8'
    );
    await fs.rename(temporaryPath, this.filePath(record.id));
  }

  publish(record, type, details) {
    const event = this.createEvent(record, type, details);
    this.emit(`experiment:${record.id}`, event);
    return event;
  }

  createEvent(record, type, details) {
    const event = {
      id: record.events.length + 1,
      type,
      at: new Date().toISOString(),
      ...details
    };
    record.events.push(event);
    record.updatedAt = event.at;
    return event;
  }

  async execute(record) {
    try {
      if (record.cancelRequested) {
        record.status = 'cancelled';
      } else {
        record.status = 'running';
        this.publish(record, 'status', { status: 'running' });
        await this.persist(record);
        if (record.cancelRequested) {
          record.status = 'cancelled';
        } else {
          record.result = await this.runEngine(record);
          record.status = 'completed';
        }
      }
    } catch (error) {
      if (record.cancelRequested) {
        record.status = 'cancelled';
      } else {
        record.status = 'failed';
        record.error = errorMessage(error);
      }
    } finally {
      record.child = null;
      record.endedAt = new Date().toISOString();
      record.finalizing = true;
      const terminalEvent = this.createEvent(
        record,
        record.status,
        { status: record.status }
      );
      try {
        await this.persist(record, true);
      } catch (error) {
        record.persistenceError = errorMessage(error);
        console.error(`Could not persist experiment ${record.id}:`, error);
      }
      record.finalizing = false;
      this.active = null;
      this.emit(`experiment:${record.id}`, terminalEvent);
    }
  }

  runEngine(record) {
    const config = record.config;
    const args = [
      '--items', String(config.items),
      '--bins', String(config.bins),
      '--distribution', config.distribution,
      '--seed', String(config.seed),
      '--variant', config.variant,
      '--threads', String(config.threads),
      '--warmups', String(config.warmups),
      '--repeats', String(config.repeats),
      '--progress'
    ];
    const msysRoot = this.baseEnvironment.HISTOGRAM_MSYS2_ROOT || 'C:\\msys64';
    const pathKey = Object.keys(this.baseEnvironment)
      .find((key) => key.toLowerCase() === 'path') || 'PATH';
    const environment = {
      ...this.baseEnvironment,
      [pathKey]: [
        path.join(msysRoot, 'ucrt64', 'bin'),
        path.join(msysRoot, 'usr', 'bin'),
        this.baseEnvironment[pathKey] || ''
      ].join(path.delimiter),
      OMP_NUM_THREADS: String(config.threads),
      OMP_PROC_BIND: 'close',
      OMP_PLACES: 'cores',
      OMP_DYNAMIC: 'FALSE'
    };
    const child = this.spawnProcess(this.enginePath, args, {
      cwd: this.projectRoot,
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    record.child = child;

    return new Promise((resolve, reject) => {
      let stdout = '';
      let stdoutBytes = 0;
      let stderr = '';
      let pendingStderr = '';
      let streamFailure = null;
      let settled = false;

      const failStream = (message) => {
        if (!streamFailure) {
          streamFailure = new Error(message);
          child.kill();
        }
      };

      const processStderrLine = (line) => {
        if (!line.startsWith('PROGRESS ')) {
          stderr += `${line}\n`;
          if (Buffer.byteLength(stderr, 'utf8') > maximumErrorBytes) {
            failStream('C++ engine wrote too much diagnostic output');
          }
          return;
        }
        try {
          const progress = JSON.parse(line.slice('PROGRESS '.length));
          if (!['warmup', 'measuring'].includes(progress.phase) ||
              !Number.isInteger(progress.completed) ||
              !Number.isInteger(progress.total)) {
            throw new Error('invalid progress event shape');
          }
          this.publish(record, 'progress', progress);
        } catch (error) {
          failStream(`invalid C++ progress record: ${errorMessage(error)}`);
        }
      };

      child.stdout.on('data', (chunk) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maximumOutputBytes) {
          failStream('C++ engine output exceeded the allowed size');
          return;
        }
        stdout += chunk.toString('utf8');
      });

      child.stderr.on('data', (chunk) => {
        pendingStderr += chunk.toString('utf8');
        let newline = pendingStderr.indexOf('\n');
        while (newline !== -1) {
          processStderrLine(pendingStderr.slice(0, newline).replace(/\r$/, ''));
          pendingStderr = pendingStderr.slice(newline + 1);
          newline = pendingStderr.indexOf('\n');
        }
        if (Buffer.byteLength(pendingStderr, 'utf8') > maximumErrorBytes) {
          failStream('C++ engine wrote an oversized diagnostic line');
        }
      });

      child.once('error', (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });

      child.once('close', (code, signal) => {
        if (pendingStderr.length > 0) {
          processStderrLine(pendingStderr.replace(/\r$/, ''));
        }
        if (settled) {
          return;
        }
        settled = true;
        if (streamFailure) {
          reject(streamFailure);
          return;
        }
        if (record.cancelRequested) {
          reject(new Error('benchmark process was cancelled'));
          return;
        }
        if (code !== 0) {
          reject(new Error(
            `C++ engine exited with code ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}: ${stderr.trim()}`
          ));
          return;
        }
        try {
          const summary = JSON.parse(stdout);
          if (summary.verified !== true ||
              summary.items !== config.items ||
              summary.bins !== config.bins ||
              summary.distribution !== config.distribution ||
              summary.variant !== config.variant ||
              summary.threads_requested !== config.threads ||
              summary.seed !== config.seed ||
              summary.warmups !== config.warmups ||
              summary.repeats !== config.repeats) {
            throw new Error('C++ result did not match the validated experiment request');
          }
          resolve(summary);
        } catch (error) {
          reject(new Error(`invalid C++ result: ${errorMessage(error)}`));
        }
      });
    });
  }
}

export function isTerminalStatus(status) {
  return terminalStatuses.has(status);
}
