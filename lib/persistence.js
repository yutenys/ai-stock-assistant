const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const writes = new Map();

function serialize(filePath, task) {
  const resolved = path.resolve(String(filePath || ''));
  const lockKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const previous = writes.get(lockKey) || Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  const tracked = current.finally(() => {
    if (writes.get(lockKey) === tracked) writes.delete(lockKey);
  });
  writes.set(lockKey, tracked);
  return tracked;
}

const WIN_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

async function atomicWriteJson(filePath, value, options = {}) {
  return serialize(filePath, async () => {
    await fs.promises.mkdir(path.dirname(filePath), {recursive:true});
    const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const backup = `${filePath}.bak`;
    const payload = options?.compact ? `${JSON.stringify(value)}\n` : `${JSON.stringify(value, null, 2)}\n`;
    const backoff = [50, 100, 200, 300, 400, 500, 600];
    try {
      await fs.promises.writeFile(temporary, payload, 'utf8');
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await readJson(filePath);
            break;
          } catch (error) {
            if (error.code === 'ENOENT' || error instanceof SyntaxError) throw error;
            if (!WIN_LOCK_CODES.has(error.code)) throw error;
            if (attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, backoff[attempt]));
            } else {
              throw Object.assign(new Error(`Backup skipped due to lock: ${error.code}`), { code: 'BACKUP_SKIP_LOCK' });
            }
          }
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await fs.promises.copyFile(filePath, backup);
            break;
          } catch (error) {
            if (!WIN_LOCK_CODES.has(error.code)) throw error;
            if (attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, backoff[attempt]));
            }
          }
        }
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'BACKUP_SKIP_LOCK' && !(error instanceof SyntaxError)) throw error;
      }
      let renamed = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        try {
          await fs.promises.rename(temporary, filePath);
          renamed = true;
          break;
        } catch (error) {
          if (!WIN_LOCK_CODES.has(error.code)) throw error;
          if (attempt < 7) {
            await new Promise(resolve => setTimeout(resolve, backoff[Math.min(attempt, backoff.length - 1)]));
          }
        }
      }
      if (!renamed) {
        const copyBackoff = [100, 200, 300];
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            await fs.promises.copyFile(temporary, filePath);
            break;
          } catch (error) {
            if (attempt === 3 || !WIN_LOCK_CODES.has(error.code)) throw error;
            await new Promise(resolve => setTimeout(resolve, copyBackoff[attempt]));
          }
        }
      }
      return value;
    } finally {
      await fs.promises.rm(temporary, {force:true}).catch(() => {});
    }
  });
}

async function readJson(filePath) {
  return JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
}

async function readJsonWithBackup(filePath, fallback = null) {
  try {
    return {value:await readJson(filePath), recoveredFromBackup:false};
  } catch (primaryError) {
    try {
      return {value:await readJson(`${filePath}.bak`), recoveredFromBackup:true, primaryError:primaryError.message};
    } catch {
      return {value:fallback, recoveredFromBackup:false, primaryError:primaryError.message};
    }
  }
}

class ResearchJobStore {
  constructor(root) {
    this.root = root;
    this.locks = new Map();
  }

  safeJobDir(jobId) {
    const clean = String(jobId || '');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(clean) || clean === '.' || clean === '..') {
      throw new Error(`任务ID无效：${clean}`);
    }
    const root = path.resolve(this.root);
    const dir = path.resolve(root, clean);
    if (!dir.startsWith(root + path.sep)) throw new Error(`任务路径越界：${clean}`);
    return dir;
  }

  withJobLock(jobId, task) {
    const key = String(jobId || '');
    const run = (this.locks.get(key) || Promise.resolve()).catch(() => {}).then(task);
    this.locks.set(key, run);
    return run.finally(() => {
      if (this.locks.get(key) === run) this.locks.delete(key);
    });
  }

  manifest(jobId) {
    return path.join(this.safeJobDir(jobId), 'manifest.json');
  }

  results(jobId) {
    return path.join(this.safeJobDir(jobId), 'results.json');
  }

  async start(input) {
    return this.withJobLock(input?.jobId, async () => {
      const now = new Date().toISOString();
      const manifest = {...input, state:'running', cursor:0, completed:0, valid:0, failed:0, createdAt:now, updatedAt:now};
      await atomicWriteJson(this.results(input.jobId), []);
      await atomicWriteJson(this.manifest(input.jobId), manifest);
      return manifest;
    });
  }

  async status(jobId) {
    return (await readJsonWithBackup(this.manifest(jobId), null)).value;
  }

  async readResults(jobId) {
    return (await readJsonWithBackup(this.results(jobId), [])).value || [];
  }

  async recordBatch(jobId, rows) {
    return this.withJobLock(jobId, async () => {
      const manifest = await this.status(jobId);
      if (!manifest) throw new Error(`任务不存在：${jobId}`);
      const current = (await readJsonWithBackup(this.results(jobId), [])).value || [];
      const byCode = new Map(current.map(item => [String(item.code), item]));
      for (const row of rows || []) if (row?.code) byCode.set(String(row.code), row);
      const results = [...byCode.values()];
      await atomicWriteJson(this.results(jobId), results);
      const latest = await this.status(jobId) || manifest;
      const valid = results.filter(item => item?.factor && !item?.error).length;
      const failed = results.filter(item => item?.error || !item?.factor).length;
      const next = {...latest, cursor:results.length, completed:results.length, valid, failed, updatedAt:new Date().toISOString()};
      await atomicWriteJson(this.manifest(jobId), next);
      return next;
    });
  }

  async cancel(jobId) {
    return this.setState(jobId, 'cancelled');
  }

  async resume(jobId) {
    return this.setState(jobId, 'running');
  }

  async complete(jobId) {
    return this.setState(jobId, 'completed');
  }

  async setState(jobId, state) {
    return this.withJobLock(jobId, async () => {
      const manifest = await this.status(jobId);
      if (!manifest) throw new Error(`任务不存在：${jobId}`);
      const next = {...manifest, state, updatedAt:new Date().toISOString()};
      await atomicWriteJson(this.manifest(jobId), next);
      return next;
    });
  }
}

class StockHistoryStore {
  constructor(root, maxBars = 320) {
    this.root = root;
    this.maxBars = maxBars;
    this.locks = new Map();
  }

  file(code) {
    const safeCode = String(code || '');
    if (!/^\d{6}$/.test(safeCode)) throw new Error(`股票代码无效：${safeCode}`);
    return path.join(this.root, safeCode.slice(0, 2), `${safeCode}.json`);
  }

  async read(code) {
    return (await readJsonWithBackup(this.file(code), null)).value;
  }

  async merge(code, bars = [], {source = '', tradeDate = '', fullRefresh = false, adjustment = ''} = {}) {
    const lockKey = String(code || '');
    const work = (this.locks.get(lockKey) || Promise.resolve()).catch(() => {}).then(async () => {
      const current = await this.read(code);
      const incoming = (bars || []).filter(row => {
        const date = String(row?.date || '');
        const parsed = new Date(`${date}T00:00:00Z`);
        return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(parsed.getTime())
          && parsed.toISOString().slice(0,10) === date && Number.isFinite(Number(row.close)) && Number(row.close) > 0;
      });
      const replace = fullRefresh && incoming.length > 0;
      const basisSource = replace || !current?.bars?.length ? source || incoming[0]?.source || current?.source || '' : current.source || '';
      const basisAdjustment = replace || !current?.bars?.length ? adjustment || incoming[0]?.adjustment || current?.adjustment || '' : current.adjustment || '';
      const byDate = new Map();
      const evidence = new Map((current?.finalClose || []).map(row => [JSON.stringify([row.date,row.source,row.adjustment]), row]));
      if (!replace) for (const row of current?.bars || []) byDate.set(row.date, row);
      let accepted = 0;
      for (const row of incoming) {
        const rowSource = row.source || source || basisSource;
        const rowAdjustment = row.adjustment || adjustment || basisAdjustment;
        const normalized = {...row, date:String(row.date), close:Number(row.close), source:rowSource, adjustment:rowAdjustment};
        const previous = byDate.get(normalized.date);
        // Conflicting price bases remain evidence, never an evaluation bar.
        if (rowSource !== basisSource || rowAdjustment !== basisAdjustment
          || (previous && ((previous.source || basisSource) !== rowSource || (previous.adjustment || basisAdjustment) !== rowAdjustment))) {
          const finalClose = {...normalized, tradeDate:normalized.date, comparable:false, status:'basis-mismatch'};
          evidence.set(JSON.stringify([normalized.date,rowSource,rowAdjustment]), finalClose);
          continue;
        }
        byDate.set(normalized.date, {...previous, ...normalized,
          ...(previous?.sources || row.sources ? {sources:{...previous?.sources,...row.sources}} : {})});
        accepted++;
      }
      const merged = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-this.maxBars);
      const now = new Date().toISOString();
      const value = {
        schemaVersion:1,
        code:String(code),
        source:basisSource,
        adjustment:basisAdjustment,
        tradeDate:accepted ? tradeDate || merged.at(-1)?.date || '' : current?.tradeDate || merged.at(-1)?.date || '',
        firstDate:merged[0]?.date || '',
        lastDate:merged.at(-1)?.date || '',
        bars:merged,
        finalClose:[...evidence.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-this.maxBars),
        fullFetchedAt:replace ? now : current?.fullFetchedAt || null,
        updatedAt:now
      };
      await atomicWriteJson(this.file(code), value);
      return value;
    });
    this.locks.set(lockKey, work);
    return work.finally(() => {
      if (this.locks.get(lockKey) === work) this.locks.delete(lockKey);
    });
  }
}

function readJsonWithBackupSync(filePath, fallback = null) {
  for (const candidate of [filePath, `${filePath}.bak`]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      return JSON.parse(fs.readFileSync(candidate, 'utf8'));
    } catch {}
  }
  return fallback;
}

module.exports = {atomicWriteJson, readJsonWithBackup, readJsonWithBackupSync, ResearchJobStore, StockHistoryStore};
