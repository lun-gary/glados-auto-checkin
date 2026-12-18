/**
 * 1. 平时你手动打开 GLaDOS 任意页面时，如果今天尚未签到，会通知后台立刻补签（应对连完校园网后打开网页的场景）。
 * 2. 当后台脚本主动打开带 #glados-auto-checkin 锚点的签到页时，执行兜底模拟点击 Checkin 按钮。
 */
(function () {
  const AUTO_HASH = '#glados-auto-checkin';
  if (window.location.hash !== AUTO_HASH) {
    chrome.runtime.sendMessage({ type: 'PAGE_VISITED' }).catch(() => {});
    return;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function findCheckinButton() {
    const buttons = Array.from(document.querySelectorAll('button'));
    return buttons.find((btn) => {
      const text = (btn.textContent || '').trim().toLowerCase();
      return text.includes('checkin') || text.includes('check in') || text.includes('签到');
    });
  }

  async function runPageCheckin() {
    // 等待 SPA 页面渲染完成（最多等 12 秒）
    for (let i = 0; i < 24; i++) {
      // 如果被重定向到登录页
      if (window.location.pathname.includes('/login')) {
        chrome.runtime.sendMessage({
          type: 'PAGE_CHECKIN_RESULT',
          result: {
            ok: false,
            status: 'need_login',
            message: '页面已跳转至登录页，请先登录 GLaDOS'
          }
        });
        return;
      }

      const btn = findCheckinButton();
      if (btn) {
        const text = (btn.textContent || '').trim();
        const isDisabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true';

        if (isDisabled || /checked/i.test(text)) {
          chrome.runtime.sendMessage({
            type: 'PAGE_CHECKIN_RESULT',
            result: {
              ok: true,
              status: 'already',
              message: `今日已签到 (${text})`
            }
          });
          return;
        }

        // 点击签到按钮
        btn.click();
        await sleep(3000);

        const afterText = (btn.textContent || '').trim();
        chrome.runtime.sendMessage({
          type: 'PAGE_CHECKIN_RESULT',
          result: {
            ok: true,
            status: 'success',
            message: `页面自动点击签到完成 (${afterText || 'Checkin'})`
          }
        });
        return;
      }

      await sleep(500);
    }

    chrome.runtime.sendMessage({
      type: 'PAGE_CHECKIN_RESULT',
      result: {
        ok: false,
        status: 'error',
        message: '未找到 Checkin 按钮，可能未登录或页面结构已变化'
      }
    });
  }

  runPageCheckin();
})();
