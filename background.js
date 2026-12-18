const CHECKIN_API = 'https://glados.cloud/api/user/checkin';
const STATUS_API = 'https://glados.cloud/api/user/status';
const CHECKIN_PAGE_URL = 'https://glados.cloud/console/checkin';
const AUTO_CHECKIN_HASH = '#glados-auto-checkin';

const ALARM_DAILY = 'glados-daily-checkin';
const ALARM_WATCHDOG = 'glados-watchdog-check';
const ALARM_STARTUP_DELAY = 'glados-startup-delay';
const ALARM_RETRY = 'glados-fast-retry';

// 断网 / 校园网未认证等临时失败时的快速重试间隔（分钟）
const RETRY_DELAYS_MINUTES = [1, 2, 3, 5, 5];

const DEFAULT_SETTINGS = {
  autoEnabled: true,
  notifyEnabled: true
};

let isCheckingIn = false;

/**
 * 获取北京时间 (Asia/Shanghai) 的日期字符串 YYYY-MM-DD
 * GLaDOS 每日签到以北京时间 00:00 重置
 */
function getBeijingDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

/**
 * 格式化本地时间用于展示
 */
function formatLocalTime(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);
}

/**
 * 计算下一个北京时间 00:05:00 的时间戳 (ms)
 */
function getNextMidnightPlus5Min() {
  const now = new Date();
  const todayBJ = getBeijingDateString(now);
  const [y, m, d] = todayBJ.split('-').map(Number);

  // 今天北京时间 00:05:00 对应的 UTC 时间戳
  let target = Date.UTC(y, m - 1, d, 0, 5, 0) - 8 * 60 * 60 * 1000;
  if (target <= now.getTime()) {
    // 已经过了今天 00:05，则定到明天 00:05
    target += 24 * 60 * 60 * 1000;
  }
  return target;
}

/**
 * 设置/刷新定时任务
 */
async function setupAlarms() {
  const nextRun = getNextMidnightPlus5Min();
  await chrome.alarms.create(ALARM_DAILY, { when: nextRun });
  // 每 30 分钟巡检一次，用于电脑休眠唤醒或网络恢复后的自动补签
  await chrome.alarms.create(ALARM_WATCHDOG, { periodInMinutes: 30 });
  await chrome.storage.local.set({ nextScheduledTime: nextRun });
}

async function getState() {
  const data = await chrome.storage.local.get([
    'autoEnabled',
    'notifyEnabled',
    'lastSuccessDate',
    'lastAttemptTime',
    'lastStatus',
    'lastMessage',
    'lastPoints',
    'leftDays',
    'nextScheduledTime',
    'retryCount',
    'retryDate'
  ]);
  return {
    ...DEFAULT_SETTINGS,
    ...data
  };
}

/**
 * 失败后安排短周期快速重试（应对开机后尚未认证校园网/Wi-Fi 的场景）
 */
async function scheduleFastRetry(today) {
  const data = await chrome.storage.local.get(['retryCount', 'retryDate']);
  const count = data.retryDate === today ? (data.retryCount || 0) : 0;
  if (count >= RETRY_DELAYS_MINUTES.length) {
    return null;
  }
  const delayMin = RETRY_DELAYS_MINUTES[count];
  await chrome.alarms.create(ALARM_RETRY, { when: Date.now() + delayMin * 60 * 1000 });
  await chrome.storage.local.set({ retryCount: count + 1, retryDate: today });
  return delayMin;
}

async function clearFastRetry() {
  await chrome.alarms.clear(ALARM_RETRY);
  await chrome.storage.local.set({ retryCount: 0 });
}

function sendNotification(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title,
    message
  });
}

function updateBadge(status) {
  if (status === 'success' || status === 'already') {
    chrome.action.setBadgeText({ text: '✓' });
    chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
  } else if (status === 'need_login' || status === 'error') {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

/**
 * 尝试获取账号剩余天数（非关键，失败不影响签到结果）
 */
async function fetchAccountStatus() {
  try {
    const res = await fetch(STATUS_API, {
      method: 'GET',
      credentials: 'include'
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json && json.code === 0 && json.data) {
      const leftDays = json.data.leftDays != null ? Math.floor(Number(json.data.leftDays)) : null;
      return { leftDays };
    }
  } catch (_) {
    // 忽略状态查询异常
  }
  return null;
}

/**
 * 方案 A：后台直接调用签到接口
 */
async function checkinViaApi() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      needFallback: false,
      status: 'error',
      message: '当前处于离线状态，联网后将自动补签'
    };
  }

  const response = await fetch(CHECKIN_API, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json;charset=UTF-8',
      'Accept': 'application/json, text/plain, */*'
    },
    body: JSON.stringify({ token: 'glados.cloud' })
  });

  // 校园网 / 公共 Wi-Fi 未认证时通常会把请求重定向到认证页，不应进入页面点击兜底
  if (response.url && !response.url.startsWith('https://glados.cloud/')) {
    return {
      ok: false,
      needFallback: false,
      status: 'error',
      message: '检测到网络被重定向（可能尚未完成校园网/Wi-Fi 认证），稍后将自动补签'
    };
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      needFallback: true,
      status: 'error',
      message: `接口返回非 JSON (HTTP ${response.status})，尝试页面兜底`
    };
  }

  const data = await response.json();
  const code = data?.code;
  const rawMsg = String(data?.message || '');
  const lowerMsg = rawMsg.toLowerCase();

  // 判断未登录
  if (code === -2 || response.status === 401 || lowerMsg.includes('login') || lowerMsg.includes('unauthorized')) {
    return {
      ok: false,
      needFallback: false,
      status: 'need_login',
      message: '未登录或登录已过期，请先打开 GLaDOS 网页登录'
    };
  }

  // 判断已签到
  if (
    code === 1 ||
    lowerMsg.includes('try tomorrow') ||
    lowerMsg.includes('already') ||
    lowerMsg.includes('repeats')
  ) {
    return {
      ok: true,
      status: 'already',
      message: rawMsg || '今日已完成签到'
    };
  }

  // 判断签到成功
  if (code === 0) {
    let pointsText = '';
    if (data?.points != null) {
      pointsText = `+${data.points} 积分`;
    } else if (Array.isArray(data?.list) && data.list[0]?.change != null) {
      const change = Number(data.list[0].change);
      if (!Number.isNaN(change) && change > 0) {
        pointsText = `+${change} 积分`;
      }
    }
    return {
      ok: true,
      status: 'success',
      points: pointsText,
      message: rawMsg || '签到成功'
    };
  }

  return {
    ok: false,
    needFallback: response.status === 403,
    status: 'error',
    message: rawMsg || `未知响应 (code: ${code})`
  };
}

/**
 * 方案 B（兜底）：后台打开签到页，由 content.js 模拟点击 Checkin 按钮后关闭标签页
 */
function checkinViaPageTab() {
  return new Promise((resolve) => {
    let tabId = null;
    let settled = false;

    const cleanup = () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      clearTimeout(timer);
      if (tabId !== null) {
        chrome.tabs.remove(tabId).catch(() => {});
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onMessage = (msg, sender) => {
      if (msg?.type === 'PAGE_CHECKIN_RESULT' && sender?.tab?.id === tabId) {
        finish(msg.result);
      }
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        status: 'error',
        message: '页面模拟签到超时，请手动打开网页检查登录状态'
      });
    }, 25000);

    chrome.runtime.onMessage.addListener(onMessage);

    chrome.tabs.create({
      url: `${CHECKIN_PAGE_URL}${AUTO_CHECKIN_HASH}`,
      active: false
    }).then((tab) => {
      tabId = tab.id;
    }).catch((err) => {
      finish({
        ok: false,
        status: 'error',
        message: `无法打开签到页面: ${err.message}`
      });
    });
  });
}

/**
 * 执行一次签到流程
 * @param {object} options
 * @param {boolean} options.manual 是否由用户手动点击触发
 */
async function performCheckin({ manual = false } = {}) {
  if (isCheckingIn) {
    return { skipped: true, reason: '正在签到中，请稍候' };
  }

  const state = await getState();
  const today = getBeijingDateString();

  if (!manual) {
    if (!state.autoEnabled) {
      return { skipped: true, reason: '自动签到已关闭' };
    }
    if (state.lastSuccessDate === today) {
      updateBadge('already');
      return { skipped: true, reason: '今日已签到' };
    }
  }

  isCheckingIn = true;
  try {
    let result;
    try {
      result = await checkinViaApi();
    } catch (err) {
      // 网络断开、DNS 失败或校园网未认证导致的连接异常，不盲目打开后台标签页，直接走快速重试
      result = {
        ok: false,
        needFallback: false,
        status: 'error',
        message: `网络未就绪或尚未完成 Wi-Fi 认证 (${err.message})`
      };
    }

    // 仅在确实连上了 glados.cloud 但被风控/拦截时，才尝试后台页面模拟点击
    if (!result.ok && result.needFallback) {
      result = await checkinViaPageTab();
    }

    const accountStatus = result.ok ? await fetchAccountStatus() : null;
    const nowText = formatLocalTime();

    let finalMessage = result.message;
    if (result.ok) {
      await clearFastRetry();
    } else if (result.status !== 'need_login' && state.autoEnabled) {
      const retryMin = await scheduleFastRetry(today);
      if (retryMin !== null) {
        finalMessage = `${result.message}，将于 ${retryMin} 分钟后自动重试`;
      } else {
        finalMessage = `${result.message}，后续每 30 分钟自动巡检补签`;
      }
    }

    const updates = {
      lastAttemptTime: nowText,
      lastStatus: result.status,
      lastMessage: finalMessage
    };

    if (result.ok) {
      updates.lastSuccessDate = today;
      if (result.points) {
        updates.lastPoints = result.points;
      }
    }
    if (accountStatus?.leftDays != null) {
      updates.leftDays = accountStatus.leftDays;
    }

    await chrome.storage.local.set(updates);
    updateBadge(result.status);

    // 发送系统通知
    if (state.notifyEnabled) {
      if (result.status === 'success') {
        const extra = result.points ? ` (${result.points})` : '';
        sendNotification('GLaDOS 签到成功', `${result.message}${extra}`);
      } else if (result.status === 'need_login') {
        sendNotification('GLaDOS 需要重新登录', result.message);
      } else if (manual && result.status === 'already') {
        sendNotification('GLaDOS 今日已签到', result.message);
      } else if (manual && !result.ok) {
        sendNotification('GLaDOS 签到失败', result.message);
      }
    }

    return { skipped: false, ...result, ...updates };
  } finally {
    isCheckingIn = false;
  }
}

// 1. 扩展安装或更新时：初始化定时任务并尝试检查补签
chrome.runtime.onInstalled.addListener(async () => {
  await setupAlarms();
  await performCheckin({ manual: false });
});

// 2. 浏览器启动时：重建定时任务，延迟 5 秒后执行补签（等待网络/代理就绪）
chrome.runtime.onStartup.addListener(async () => {
  await setupAlarms();
  await chrome.alarms.create(ALARM_STARTUP_DELAY, { when: Date.now() + 5000 });
});

// 3. 定时任务触发
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_DAILY) {
    await setupAlarms(); // 预约下一个 00:05
    await performCheckin({ manual: false });
  } else if (
    alarm.name === ALARM_WATCHDOG ||
    alarm.name === ALARM_STARTUP_DELAY ||
    alarm.name === ALARM_RETRY
  ) {
    await performCheckin({ manual: false });
  }
});

// 3.5 网络恢复在线事件（Service Worker 存活时可立即感知并补签）
self.addEventListener('online', () => {
  chrome.alarms.create(ALARM_STARTUP_DELAY, { when: Date.now() + 3000 });
});

// 4. 响应 Popup 和 Content Script 发来的消息
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'PAGE_VISITED') {
    performCheckin({ manual: false }).then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (message?.type === 'GET_STATE') {
    getState().then((state) => {
      sendResponse({
        ...state,
        today: getBeijingDateString(),
        isCheckingIn
      });
    });
    return true;
  }

  if (message?.type === 'MANUAL_CHECKIN') {
    performCheckin({ manual: true }).then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (message?.type === 'UPDATE_SETTINGS') {
    chrome.storage.local.set(message.settings || {}).then(async () => {
      await setupAlarms();
      sendResponse({ ok: true });
    });
    return true;
  }
});
