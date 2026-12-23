'use strict';

const { runExecFile } = require('./platform');

const TASK_NAME = 'PCCleanerPro_AutoClean';

async function syncScheduledTask(schedule, execPath, appPath) {
  if (!schedule || !schedule.enabled) {
    await runExecFile('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'], { timeout: 10000 });
    return { ok: true, enabled: false };
  }

  const freqMap = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY' };
  const sc = freqMap[schedule.frequency] || 'WEEKLY';
  const time = /^\d{2}:\d{2}$/.test(schedule.time || '') ? schedule.time : '09:00';

  // Build safe command line for either packaged exe or electron dev launch
  const isElectronDev = /electron\.exe$/i.test(execPath || '');
  const taskRun = isElectronDev && appPath
    ? `"${execPath}" "${appPath}" --scheduled-clean`
    : `"${execPath}" --scheduled-clean`;

  const args = ['/Create', '/F', '/TN', TASK_NAME, '/TR', taskRun, '/SC', sc, '/ST', time];

  if (sc === 'WEEKLY') {
    const validDays = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
    const day = validDays.includes(schedule.dayOfWeek) ? schedule.dayOfWeek : 'MON';
    args.push('/D', day);
  } else if (sc === 'MONTHLY') {
    const dom = Math.min(28, Math.max(1, parseInt(schedule.dayOfMonth, 10) || 1));
    args.push('/D', String(dom));
  }

  const res = await runExecFile('schtasks.exe', args, { timeout: 15000 });
  return {
    ok: res.ok,
    enabled: res.ok,
    taskName: TASK_NAME,
    error: res.ok ? null : (res.stderr || res.stdout || res.error)
  };
}

async function getScheduledTaskStatus() {
  const res = await runExecFile('schtasks.exe', ['/Query', '/TN', TASK_NAME, '/FO', 'LIST'], { timeout: 10000 });
  if (!res.ok) {
    return { registered: false, nextRun: null, status: null };
  }
  let nextRun = null;
  let status = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (/^Next Run Time:/i.test(line)) nextRun = line.replace(/^Next Run Time:\s*/i, '').trim();
    if (/^Status:/i.test(line)) status = line.replace(/^Status:\s*/i, '').trim();
  }
  return { registered: true, taskName: TASK_NAME, nextRun, status };
}

module.exports = {
  TASK_NAME,
  syncScheduledTask,
  getScheduledTaskStatus
};
