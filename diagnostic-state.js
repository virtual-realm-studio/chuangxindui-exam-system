'use strict';

// 诊断包崩溃提示状态：run-state.json 记录每次运行是否正常退出；
// diagnostic-state.json 保存待提示记录与已提示 runId，均为原子写入、失败不影响启动。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RUN_STATE_FILE = 'run-state.json';
const DIAGNOSTIC_STATE_FILE = 'diagnostic-state.json';
const SHORT_RUN_MS = 10 * 1000;
const CRASH_LOOP_THRESHOLD = 3;

let currentRunState = null;

function dataDir() {
  if (process.env.EXAM_DATA_DIR) {
    return process.env.EXAM_DATA_DIR;
  }
  try {
    return require('electron').app.getPath('userData');
  } catch (err) {
    return process.cwd();
  }
}

function runStateFile() {
  return path.join(dataDir(), RUN_STATE_FILE);
}

function diagnosticStateFile() {
  return path.join(dataDir(), DIAGNOSTIC_STATE_FILE);
}

function readJsonFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, data: null, corrupt: false };
    }
    return { exists: false, data: null, corrupt: false, unreadable: true };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: null, corrupt: true };
    }
    return { exists: true, data: parsed, corrupt: false };
  } catch (err) {
    return { exists: true, data: null, corrupt: true };
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch (err2) {
      // 忽略清理失败
    }
    console.warn('[diagnostic-state] 写入状态失败：', err && err.message ? err.message : err);
    return false;
  }
}

function readDiagnosticState() {
  const result = readJsonFile(diagnosticStateFile());
  const data = result.data && typeof result.data === 'object' ? result.data : {};
  return {
    version: 1,
    pendingCrash: data.pendingCrash && typeof data.pendingCrash === 'object' ? data.pendingCrash : null,
    lastPromptedRunId: typeof data.lastPromptedRunId === 'string' ? data.lastPromptedRunId : ''
  };
}

function writeDiagnosticState(state) {
  return writeJsonAtomic(diagnosticStateFile(), {
    version: 1,
    pendingCrash: state && state.pendingCrash ? state.pendingCrash : null,
    lastPromptedRunId: state && typeof state.lastPromptedRunId === 'string' ? state.lastPromptedRunId : ''
  });
}

function initRunState(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const appVersion = typeof opts.appVersion === 'string' ? opts.appVersion : '';
  const previous = readJsonFile(runStateFile());
  const diag = readDiagnosticState();

  let abnormal = false;
  let previousRunId = '';
  let shortRunStreak = 0;
  if (
    previous.exists &&
    previous.data &&
    previous.data.version === 1 &&
    typeof previous.data.runId === 'string' &&
    previous.data.runId &&
    previous.data.cleanExit !== true
  ) {
    abnormal = true;
    previousRunId = previous.data.runId;
    const startedAt = Number(previous.data.startedAt);
    const failedFast = Number.isFinite(startedAt) && now - startedAt >= 0 && now - startedAt < SHORT_RUN_MS;
    const prevStreak = Number.isFinite(Number(previous.data.shortRunStreak))
      ? Math.max(0, Math.floor(Number(previous.data.shortRunStreak)))
      : 0;
    shortRunStreak = failedFast ? prevStreak + 1 : 1;
  }

  let pendingCrash = diag.pendingCrash;
  if (abnormal && previousRunId !== diag.lastPromptedRunId) {
    pendingCrash = {
      runId: previousRunId,
      detectedAt: now,
      appVersion: previous.data && typeof previous.data.appVersion === 'string'
        ? previous.data.appVersion
        : '',
      suppressNative: shortRunStreak >= CRASH_LOOP_THRESHOLD
    };
    writeDiagnosticState({ pendingCrash, lastPromptedRunId: diag.lastPromptedRunId });
  }

  currentRunState = {
    version: 1,
    runId: crypto.randomUUID(),
    appVersion,
    startedAt: now,
    cleanExit: false,
    ready: false,
    shortRunStreak
  };
  writeJsonAtomic(runStateFile(), currentRunState);

  return {
    abnormal,
    previousRunId,
    pendingCrash,
    shortRunStreak,
    runId: currentRunState.runId
  };
}

function updateCurrentRunState(patch) {
  if (!currentRunState) {
    return false;
  }
  currentRunState = { ...currentRunState, ...patch };
  return writeJsonAtomic(runStateFile(), currentRunState);
}

function markRunReady() {
  return updateCurrentRunState({ ready: true });
}

function markCleanExit() {
  if (!currentRunState) {
    return false;
  }
  if (currentRunState.cleanExit === true) {
    return true;
  }
  return updateCurrentRunState({ cleanExit: true });
}

function getCurrentRunState() {
  return currentRunState ? { ...currentRunState } : null;
}

function getPendingCrash() {
  const state = readDiagnosticState();
  return state.pendingCrash ? { ...state.pendingCrash } : null;
}

function consumePendingCrashPrompt() {
  const state = readDiagnosticState();
  if (!state.pendingCrash) {
    return null;
  }
  const pending = { ...state.pendingCrash };
  writeDiagnosticState({
    pendingCrash: null,
    lastPromptedRunId: typeof pending.runId === 'string' ? pending.runId : state.lastPromptedRunId
  });
  return pending;
}

function clearPendingCrash() {
  const state = readDiagnosticState();
  if (!state.pendingCrash) {
    return false;
  }
  writeDiagnosticState({ pendingCrash: null, lastPromptedRunId: state.lastPromptedRunId });
  return true;
}

module.exports = {
  RUN_STATE_FILE,
  DIAGNOSTIC_STATE_FILE,
  SHORT_RUN_MS,
  CRASH_LOOP_THRESHOLD,
  runStateFile,
  diagnosticStateFile,
  readDiagnosticState,
  initRunState,
  markRunReady,
  markCleanExit,
  getCurrentRunState,
  getPendingCrash,
  consumePendingCrashPrompt,
  clearPendingCrash
};
