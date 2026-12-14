const statusBadge = document.getElementById('statusBadge');
const lastDateEl = document.getElementById('lastDate');
const lastTimeEl = document.getElementById('lastTime');
const leftDaysEl = document.getElementById('leftDays');
const nextRunEl = document.getElementById('nextRun');
const lastMsgEl = document.getElementById('lastMsg');
const autoEnabledEl = document.getElementById('autoEnabled');
const notifyEnabledEl = document.getElementById('notifyEnabled');
const checkinBtn = document.getElementById('checkinBtn');
const openPageBtn = document.getElementById('openPageBtn');

function formatScheduledTime(ts) {
  if (!ts) return '次日 00:05';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ts));
}

function renderState(state) {
  const isDoneToday = state.lastSuccessDate && state.lastSuccessDate === state.today;

  statusBadge.className = 'badge';
  if (state.isCheckingIn) {
    statusBadge.textContent = '签到中...';
  } else if (isDoneToday) {
    statusBadge.textContent = '今日已签到';
    statusBadge.classList.add('ok');
  } else if (state.lastStatus === 'need_login') {
    statusBadge.textContent = '需要登录';
    statusBadge.classList.add('warn');
  } else if (state.lastStatus === 'error') {
    statusBadge.textContent = '上次失败';
    statusBadge.classList.add('warn');
  } else {
    statusBadge.textContent = '今日未签到';
  }

  lastDateEl.textContent = state.lastSuccessDate || '暂无记录';
  lastTimeEl.textContent = state.lastAttemptTime || '-';
  leftDaysEl.textContent = state.leftDays != null ? `${state.leftDays} 天` : '-';
  nextRunEl.textContent = formatScheduledTime(state.nextScheduledTime);

  const pointsSuffix = state.lastPoints && isDoneToday ? ` (${state.lastPoints})` : '';
  lastMsgEl.textContent = state.lastMessage
    ? `${state.lastMessage}${pointsSuffix}`
    : '尚未执行签到，可点击下方“立即签到”测试';

  autoEnabledEl.checked = state.autoEnabled !== false;
  notifyEnabledEl.checked = state.notifyEnabled !== false;
  checkinBtn.disabled = Boolean(state.isCheckingIn);
  checkinBtn.textContent = state.isCheckingIn ? '签到中...' : '立即签到';
}

function loadState() {
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (state) => {
    if (chrome.runtime.lastError || !state) return;
    renderState(state);
  });
}

checkinBtn.addEventListener('click', () => {
  checkinBtn.disabled = true;
  checkinBtn.textContent = '签到中...';
  statusBadge.className = 'badge';
  statusBadge.textContent = '签到中...';

  chrome.runtime.sendMessage({ type: 'MANUAL_CHECKIN' }, () => {
    loadState();
  });
});

openPageBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://glados.cloud/console/checkin' });
});

autoEnabledEl.addEventListener('change', () => {
  chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { autoEnabled: autoEnabledEl.checked }
  });
});

notifyEnabledEl.addEventListener('change', () => {
  chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { notifyEnabled: notifyEnabledEl.checked }
  });
});

loadState();
