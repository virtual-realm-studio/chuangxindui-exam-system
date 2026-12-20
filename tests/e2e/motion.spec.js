'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir,
  readData,
  launchApp,
  closeApp,
  setOpenPath,
  pushMessageResponses
} = require('./helpers/app');

function seedExams(dir, count) {
  const exams = [];
  for (let i = 1; i <= count; i += 1) {
    exams.push({
      id: `motion-exam-${i}`,
      name: `动效考试 ${String(i).padStart(2, '0')}`,
      url: `https://motion-${i}.example.com/`,
      icon: '',
      group: i % 2 === 1 ? '高一年级' : '高二年级',
      tags: [i % 3 === 0 ? '数学' : '英语'],
      favorite: i === 2,
      notes: '',
      createdAt: 100 + i
    });
  }
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify(
      {
        version: 1,
        theme: 'light',
        accentColor: 'blue',
        autoBackup: true,
        closeBehavior: 'tray',
        exams
      },
      null,
      2
    ),
    'utf8'
  );
}

let app;
let page;
let dataDir;

async function closeEverything() {
  await closeApp(app);
  app = null;
  page = null;
  if (dataDir) {
    removeDir(dataDir);
    dataDir = null;
  }
}

async function readCardEntranceState(targetPage) {
  return targetPage.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.exam-card'));
    return {
      cardCount: cards.length,
      enterCount: document.querySelectorAll('.exam-card.card-enter').length,
      cardInCount: cards.reduce(
        (sum, node) => sum + node.getAnimations().filter((item) => item.animationName === 'card-in').length,
        0
      ),
      minOpacity: cards.length
        ? Math.min(...cards.map((node) => Number(getComputedStyle(node).opacity)))
        : 1
    };
  });
}

async function expectNoCardEntrance(targetPage, expectedCount) {
  const state = await readCardEntranceState(targetPage);
  expect(state).toEqual({
    cardCount: expectedCount,
    enterCount: 0,
    cardInCount: 0,
    minOpacity: 1
  });
}

test.describe('主界面与设置页动效', () => {
  test.beforeEach(async () => {
    dataDir = createTempDataDir();
    seedExams(dataDir, 6);
    const launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    // 等首屏入场动画结束，避免干扰后续样式断言
    await page.waitForTimeout(350);
  });

  test.afterEach(closeEverything);

  test('关键帧时长与缓动、卡片交错、视图切换及状态反馈一致', async () => {
    const base = await page.evaluate(() => {
      const view = getComputedStyle(document.querySelector('#viewHome'));
      const card = getComputedStyle(document.querySelector('.exam-card'));
      const empty = getComputedStyle(document.querySelector('#emptyState'));
      const btn = getComputedStyle(document.querySelector('.btn'));
      const track = getComputedStyle(document.querySelector('.switch-track'));
      return {
        viewName: view.animationName,
        viewDuration: view.animationDuration,
        viewEase: view.animationTimingFunction,
        cardTransition: card.transitionDuration,
        emptyName: empty.animationName,
        emptyDuration: empty.animationDuration,
        btnTransition: btn.transitionDuration,
        trackTransition: track.transitionDuration
      };
    });
    expect(base.viewName).toBe('view-in');
    expect(base.viewDuration).toBe('0.16s');
    expect(base.viewEase).toBe('cubic-bezier(0.2, 0, 0, 1)');
    expect(base.emptyName).toBe('empty-in');
    expect(base.emptyDuration).toBe('0.15s');
    expect(base.cardTransition).toContain('0.15s');
    expect(base.btnTransition).toContain('0.09s');
    expect(base.trackTransition).toBe('0.16s');

    // 筛选触发卡片入场与 20ms 交错（同步读取，避免动画结束）
    const cards = await page.evaluate(() => {
      const select = document.querySelector('#filterGroup');
      select.value = '高一年级';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return Array.from(document.querySelectorAll('.exam-card')).map((card, index) => ({
        index,
        hasClass: card.classList.contains('card-enter'),
        delay: card.style.animationDelay,
        animations: card.getAnimations().map((item) => ({
          name: item.animationName,
          duration: item.effect.getTiming().duration
        }))
      }));
    });
    expect(cards).toHaveLength(3);
    cards.forEach((card, index) => {
      expect(card.hasClass).toBe(true);
      expect(card.delay).toBe(index * 20 + 'ms');
      expect(card.animations.some((item) => item.name === 'card-in' && item.duration === 180)).toBe(true);
    });
    await page.selectOption('#filterGroup', '');
    await page.waitForTimeout(320);

    // 弹窗进退场
    await page.click('#btnCreateExam');
    const openModal = await page.evaluate(() => {
      const layer = document.querySelector('#formModal');
      const panel = getComputedStyle(layer.querySelector('.modal'));
      const backdrop = getComputedStyle(layer.querySelector('.modal-backdrop'));
      return {
        hidden: layer.hidden,
        cls: layer.className,
        panelName: panel.animationName,
        panelDuration: panel.animationDuration,
        panelEase: panel.animationTimingFunction,
        backdropName: backdrop.animationName,
        backdropDuration: backdrop.animationDuration,
        activeId: document.activeElement && document.activeElement.id
      };
    });
    expect(openModal).toMatchObject({
      hidden: false,
      cls: 'modal-layer is-open',
      panelName: 'modal-panel-in',
      panelDuration: '0.19s',
      panelEase: 'cubic-bezier(0.2, 0, 0, 1)',
      backdropName: 'modal-backdrop-in',
      backdropDuration: '0.15s',
      activeId: 'fieldName'
    });

    await page.keyboard.press('Escape');
    const closingModal = await page.evaluate(() => {
      const layer = document.querySelector('#formModal');
      const panel = getComputedStyle(layer.querySelector('.modal'));
      return {
        hidden: layer.hidden,
        cls: layer.className,
        panelName: panel.animationName,
        panelDuration: panel.animationDuration,
        panelEase: panel.animationTimingFunction
      };
    });
    expect(closingModal).toMatchObject({
      hidden: false,
      cls: 'modal-layer is-closing',
      panelName: 'modal-panel-out',
      panelDuration: '0.13s',
      panelEase: 'cubic-bezier(0.4, 0, 1, 1)'
    });
    await expect(page.locator('#formModal')).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('btnCreateExam');

    // Toast 入场
    await page.locator('.exam-card:not(.is-builtin) [data-action="favorite"]').first().click();
    const toast = page.locator('.toast').last();
    await expect(toast).toBeVisible();
    const toastStyle = await toast.evaluate((node) => {
      const cs = getComputedStyle(node);
      return { name: cs.animationName, duration: cs.animationDuration, ease: cs.animationTimingFunction };
    });
    expect(toastStyle).toEqual({
      name: 'toast-in',
      duration: '0.16s',
      ease: 'cubic-bezier(0.2, 0, 0, 1)'
    });
    await page.waitForTimeout(350);

    // 表单错误 / URL 检测反馈
    await page.click('#btnCreateExam');
    await page.click('#btnFormSubmit');
    const fieldError = await page.evaluate(() => {
      const node = document.querySelector('#errorName');
      const cs = getComputedStyle(node);
      return { hidden: node.hidden, name: cs.animationName, duration: cs.animationDuration };
    });
    expect(fieldError).toEqual({ hidden: false, name: 'feedback-in', duration: '0.15s' });

    await page.fill('#fieldUrl', 'not-a-url');
    await page.click('#btnCheckUrl');
    const urlResult = await page.evaluate(() => {
      const node = document.querySelector('#urlCheckResult');
      const cs = getComputedStyle(node);
      return { hidden: node.hidden, name: cs.animationName, duration: cs.animationDuration };
    });
    expect(urlResult).toEqual({ hidden: false, name: 'feedback-in', duration: '0.15s' });
    await page.click('#btnFormCancel');
    await expect(page.locator('#formModal')).toBeHidden();

    // 更新结果反馈
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await page.click('#btnCheckUpdate');
    await expect(page.locator('#updateResult')).toBeVisible();
    const updateResult = await page.locator('#updateResult').evaluate((node) => {
      const cs = getComputedStyle(node);
      return { name: cs.animationName, duration: cs.animationDuration };
    });
    expect(updateResult).toEqual({ name: 'feedback-in', duration: '0.15s' });

    // 设置搜索连续输入后回退：新显示项使用 90ms 快速淡入
    const quickReveal = await page.evaluate(() => {
      const input = document.querySelector('#settingsSearch');
      input.value = '更新与';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.value = '更新';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const view = document.querySelector('#viewSettings');
      const nodes = Array.from(view.querySelectorAll('.is-reveal'));
      return {
        quick: view.classList.contains('is-quick-reveal'),
        count: nodes.length,
        styles: nodes.map((node) => {
          const cs = getComputedStyle(node);
          return { name: cs.animationName, duration: cs.animationDuration };
        })
      };
    });
    expect(quickReveal.quick).toBe(true);
    expect(quickReveal.count).toBeGreaterThan(0);
    quickReveal.styles.forEach((style) => {
      expect(style).toEqual({ name: 'reveal-in', duration: '0.09s' });
    });
    await page.evaluate(() => {
      const input = document.querySelector('#settingsSearch');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // 列表/网格切换动画
    await page.click('#viewList');
    await expect.poll(() => readData(dataDir).examView).toBe('list');
    const viewAnim = await page.evaluate(() => {
      document.querySelector('#btnBack').click();
      const grid = document.querySelector('#examGrid');
      const cs = getComputedStyle(grid);
      return {
        cls: grid.className,
        name: cs.animationName,
        duration: cs.animationDuration,
        ease: cs.animationTimingFunction
      };
    });
    expect(viewAnim.cls).toContain('is-list');
    expect(viewAnim.cls).toContain('is-view-anim');
    expect(viewAnim).toMatchObject({
      name: 'grid-view-in',
      duration: '0.17s',
      ease: 'cubic-bezier(0.2, 0, 0, 1)'
    });
    await expect
      .poll(() => page.evaluate(() => document.querySelector('#examGrid').classList.contains('is-view-anim')))
      .toBe(false);

    // 空状态入场
    await page.evaluate(() => {
      const input = document.querySelector('#examSearch');
      input.value = '不存在的关键词';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#emptyState')).toBeVisible();
    const emptyAnim = await page.locator('#emptyState').evaluate((node) => {
      const cs = getComputedStyle(node);
      return { name: cs.animationName, duration: cs.animationDuration };
    });
    expect(emptyAnim).toEqual({ name: 'empty-in', duration: '0.15s' });
  });

  test('11 个弹窗支持按钮/遮罩/Esc 关闭，快速开关 10 次无残留，animationend 缺失时兜底隐藏', async () => {
    const goHome = async () => {
      if (await page.locator('#viewHome').isHidden()) {
        await page.click('#btnBack');
      }
    };
    const goSettings = async () => {
      if (await page.locator('#viewSettings').isHidden()) {
        await page.click('#btnSettings');
      }
    };
    const specs = [
      {
        id: 'formModal',
        open: async () => {
          await goHome();
          await page.click('#btnCreateExam');
        },
        focusId: 'fieldName',
        closeBtn: '#btnFormCancel',
        openerId: 'btnCreateExam'
      },
      {
        id: 'confirmModal',
        open: async () => {
          await goHome();
          await page.evaluate(() => {
            const btn = document.querySelector('.exam-card:not(.is-builtin) [data-action="delete"]');
            btn.focus();
            btn.click();
          });
        },
        focusId: 'btnConfirmCancel',
        closeBtn: '#btnConfirmCancel',
        openerAction: 'delete'
      },
      {
        id: 'backupModal',
        open: async () => {
          await goSettings();
          await page.click('#btnOpenBackups');
        },
        focusId: 'btnBackupClose',
        closeBtn: '#btnBackupClose',
        openerId: 'btnOpenBackups'
      },
      {
        id: 'resetModal',
        open: async () => {
          await goSettings();
          await page.click('#btnResetSettings');
        },
        focusId: 'btnResetCancel',
        closeBtn: '#btnResetCancel',
        openerId: 'btnResetSettings'
      },
      {
        id: 'securityModal',
        open: async () => {
          await goSettings();
          await page.locator('#togglePatrolEnabled').focus();
          await page.locator('#togglePatrolEnabled').evaluate((input) => {
            input.checked = false;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          });
        },
        focusId: 'btnSecurityCancel',
        closeBtn: '#btnSecurityCancel',
        openerId: 'togglePatrolEnabled'
      },
      {
        id: 'auditModal',
        open: async () => {
          await goSettings();
          await page.click('#btnOpenAuditLogs');
        },
        focusId: 'btnAuditClose',
        closeBtn: '#btnAuditClose',
        openerId: 'btnOpenAuditLogs'
      },
      {
        id: 'runtimeLogModal',
        open: async () => {
          await goSettings();
          await page.click('#btnOpenRuntimeLogs');
        },
        focusId: 'btnRuntimeLogClose',
        closeBtn: '#btnRuntimeLogClose',
        openerId: 'btnOpenRuntimeLogs'
      },
      {
        id: 'preflightModal',
        open: async () => {
          await goHome();
          await page.click('#btnPreflight');
        },
        focusId: 'btnPreflightClose',
        closeBtn: '#btnPreflightClose',
        openerId: 'btnPreflight'
      },
      {
        id: 'diagnosticBundleModal',
        open: async () => {
          await goSettings();
          await page.click('#btnGenerateDiagnosticBundle');
        },
        focusId: 'includeScreenshot',
        closeBtn: '#btnDiagnosticCancel',
        openerId: 'btnGenerateDiagnosticBundle'
      },
      {
        id: 'practiceModal',
        open: async () => {
          await goHome();
          await page.click('#btnPractice');
        },
        focusId: 'btnPracticeClose',
        closeBtn: '#btnPracticeClose',
        openerId: 'btnPractice'
      },
      {
        id: 'practiceSummaryModal',
        open: async () => {
          await goHome();
          await page.locator('#btnPractice').focus();
          await app.evaluate(() =>
            global.__examE2E.sendPracticeSummary({
              status: 'completed',
              reason: 'user',
              examName: '彩排考试',
              examUrl: 'https://practice.example.com/',
              preflight: {
                ok: true,
                blocked: false,
                warnings: 0,
                items: [
                  { id: 'os', status: 'ok' },
                  { id: 'power', status: 'ok' },
                  { id: 'display', status: 'ok' },
                  { id: 'update', status: 'ok' },
                  { id: 'connectivity', status: 'ok' },
                  { id: 'time', status: 'ok' },
                  { id: 'remote', status: 'ok' }
                ]
              },
              policy: { patrolEnabled: true, keyboardLockEnabled: true },
              pageLoadOk: true,
              loadErrorDesc: '',
              loadErrorCode: '',
              pageLoadHint: '',
              durationMs: 65000
            })
          );
        },
        focusId: 'btnPracticeSummaryDone',
        closeBtn: '#btnPracticeSummaryDone',
        openerId: 'btnPractice'
      }
    ];

    async function expectFocusRestored(spec) {
      const info = await page.evaluate(() => ({
        id: document.activeElement && document.activeElement.id,
        action: document.activeElement && document.activeElement.getAttribute
          ? document.activeElement.getAttribute('data-action')
          : null,
        insideModal: Boolean(document.activeElement && document.activeElement.closest('.modal-layer'))
      }));
      expect(info.insideModal).toBe(false);
      if (spec.openerId) {
        expect(info.id).toBe(spec.openerId);
      } else {
        expect(info.action).toBe(spec.openerAction);
      }
    }

    async function expectHidden(layerId) {
      await expect(page.locator('#' + layerId)).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.from(document.querySelectorAll('.modal-layer'))
              .filter((layer) => !layer.hidden || layer.classList.contains('is-closing') || layer.classList.contains('is-open'))
              .map((layer) => layer.id)
          )
        )
        .toEqual([]);
    }

    for (const spec of specs) {
      for (const method of ['button', 'escape', 'backdrop']) {
        await spec.open();
        await expect(page.locator('#' + spec.id)).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement.id)).toBe(spec.focusId);
        if (method === 'button') {
          await page.click(spec.closeBtn);
        } else if (method === 'escape') {
          await page.keyboard.press('Escape');
        } else {
          await page.locator('#' + spec.id + ' .modal-backdrop').click({ position: { x: 5, y: 5 } });
        }
        const closing = await page.evaluate((id) => {
          const layer = document.getElementById(id);
          return { hidden: layer.hidden, closing: layer.classList.contains('is-closing') };
        }, spec.id);
        expect(closing).toEqual({ hidden: false, closing: true });
        await expectHidden(spec.id);
        await expectFocusRestored(spec);
      }
    }

    // 快速开关 10 次（含关闭动画期间被重新打开的情况）
    await goHome();
    await page.locator('#btnCreateExam').focus();
    for (let i = 0; i < 10; i += 1) {
      await page.click('#btnCreateExam');
      await page.waitForTimeout(12);
      await page.keyboard.press('Escape');
      if (i % 2 === 0) {
        await page.waitForTimeout(20);
        await page.evaluate(() => document.getElementById('btnCreateExam').click());
        await page.waitForTimeout(12);
        await page.keyboard.press('Escape');
      }
      await expect(page.locator('#formModal')).toBeHidden();
    }
    await expect
      .poll(() =>
        page.evaluate(() => ({
          visible: Array.from(document.querySelectorAll('.modal-layer')).filter((layer) => !layer.hidden).length,
          leftover: Array.from(document.querySelectorAll('.modal-layer')).filter(
            (layer) => layer.classList.contains('is-open') || layer.classList.contains('is-closing')
          ).length,
          activeId: document.activeElement && document.activeElement.id
        }))
      )
      .toEqual({ visible: 0, leftover: 0, activeId: 'btnCreateExam' });

    // animationend 永不触发时由 220ms 定时器兜底隐藏
    await page.addStyleTag({
      content: '.modal-layer.is-closing .modal, .modal-layer.is-closing .modal-backdrop { animation: none !important; }'
    });
    await page.click('#btnSettings');
    await page.click('#btnResetSettings');
    await expect(page.locator('#resetModal')).toBeVisible();
    await page.click('#btnResetCancel');
    const fallbackClosing = await page.evaluate(() => {
      const layer = document.getElementById('resetModal');
      return { hidden: layer.hidden, closing: layer.classList.contains('is-closing') };
    });
    expect(fallbackClosing).toEqual({ hidden: false, closing: true });
    await expect(page.locator('#resetModal')).toBeHidden({ timeout: 1500 });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const layer = document.getElementById('resetModal');
          return { cls: layer.className, hidden: layer.hidden };
        })
      )
      .toEqual({ cls: 'modal-layer', hidden: true });
  });

  test('弹窗重新打开时重置内部滚动位置，标题与首屏说明保持可见', async () => {
    const panelScrollTop = (layerId) =>
      page.locator('#' + layerId + ' .modal').evaluate((el) => el.scrollTop);
    const titleInPanelView = async (layerId, titleId) => {
      const panel = await page.locator('#' + layerId + ' .modal').boundingBox();
      const title = await page.locator('#' + titleId).boundingBox();
      return Boolean(
        panel &&
          title &&
          title.y >= panel.y - 1 &&
          title.y + title.height <= panel.y + panel.height + 1
      );
    };

    // 新建考试：滚到底部后关闭，重新打开应回到顶部
    await page.click('#btnCreateExam');
    await expect(page.locator('#formModal')).toBeVisible();
    await page.locator('#formModal .modal').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect(await panelScrollTop('formModal')).toBeGreaterThan(0);
    await page.click('#btnFormCancel');
    await expect(page.locator('#formModal')).toBeHidden();

    await page.click('#btnCreateExam');
    await expect(page.locator('#formModal')).toBeVisible();
    expect(await panelScrollTop('formModal')).toBe(0);
    expect(await titleInPanelView('formModal', 'formTitle')).toBe(true);
    expect(await page.locator('#formTitle').textContent()).toBe('新建考试');
    await page.keyboard.press('Escape');
    await expect(page.locator('#formModal')).toBeHidden();

    // 编辑考试复用同一弹窗，打开时同样应回到顶部
    await page.click('#btnCreateExam');
    await expect(page.locator('#formModal')).toBeVisible();
    await page.locator('#formModal .modal').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('#formModal')).toBeHidden();

    await page.locator('.exam-card:not(.is-builtin) [data-action="edit"]').first().click();
    await expect(page.locator('#formModal')).toBeVisible();
    expect(await panelScrollTop('formModal')).toBe(0);
    expect(await titleInPanelView('formModal', 'formTitle')).toBe(true);
    expect(await page.locator('#formTitle').textContent()).toBe('编辑考试');
    await page.keyboard.press('Escape');
    await expect(page.locator('#formModal')).toBeHidden();

    // 诊断包：隐私首屏较长，滚到底部取消后再次打开不能直接停在底部
    await page.click('#btnSettings');
    await page.click('#btnGenerateDiagnosticBundle');
    await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
    await page.locator('#diagnosticBundleModal .modal').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect(await panelScrollTop('diagnosticBundleModal')).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#diagnosticBundleModal')).toBeHidden();

    await page.click('#btnGenerateDiagnosticBundle');
    await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
    expect(await panelScrollTop('diagnosticBundleModal')).toBe(0);
    expect(await titleInPanelView('diagnosticBundleModal', 'diagnosticBundleTitle')).toBe(true);
    expect(await page.locator('#diagnosticBundleTitle').textContent()).toBe('生成诊断包');
  });

  test('prefers-reduced-motion 下无可见动画且功能正常', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.exam-card').length > 0);
    await page.waitForTimeout(80);

    const reduced = await page.evaluate(() => {
      const view = getComputedStyle(document.querySelector('#viewHome'));
      const card = getComputedStyle(document.querySelector('.exam-card'));
      const btn = getComputedStyle(document.querySelector('.btn'));
      const cards = Array.from(document.querySelectorAll('.exam-card'));
      return {
        matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        introCount: document.querySelectorAll('.is-intro').length,
        cardEnterCount: document.querySelectorAll('.card-enter').length,
        cardAnimCount: cards.reduce((sum, node) => sum + node.getAnimations().length, 0),
        viewDuration: view.animationDuration,
        cardTransition: card.transitionDuration,
        btnTransition: btn.transitionDuration
      };
    });
    expect(reduced.matches).toBe(true);
    expect(reduced.introCount).toBe(0);
    expect(reduced.cardEnterCount).toBe(0);
    expect(reduced.cardAnimCount).toBe(0);
    expect(parseFloat(reduced.viewDuration)).toBeLessThan(0.001);
    expect(parseFloat(reduced.cardTransition)).toBeLessThan(0.001);
    expect(parseFloat(reduced.btnTransition)).toBeLessThan(0.001);

    // 筛选不添加卡片入场类
    const filterState = await page.evaluate(() => {
      const select = document.querySelector('#filterGroup');
      select.value = '高一年级';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        cards: document.querySelectorAll('.exam-card').length,
        enterCount: document.querySelectorAll('.card-enter').length,
        animCount: Array.from(document.querySelectorAll('.exam-card')).reduce(
          (sum, node) => sum + node.getAnimations().length,
          0
        )
      };
    });
    expect(filterState).toEqual({ cards: 3, enterCount: 0, animCount: 0 });
    await page.selectOption('#filterGroup', '');

    // 弹窗立即打开/关闭，焦点正确恢复
    await page.click('#btnCreateExam');
    const openState = await page.evaluate(() => {
      const layer = document.getElementById('formModal');
      return {
        hidden: layer.hidden,
        activeId: document.activeElement && document.activeElement.id,
        anims: layer.querySelector('.modal').getAnimations().length,
        duration: getComputedStyle(layer.querySelector('.modal')).animationDuration
      };
    });
    expect(openState.hidden).toBe(false);
    expect(openState.activeId).toBe('fieldName');
    expect(parseFloat(openState.duration)).toBeLessThan(0.001);
    await page.keyboard.press('Escape');
    const closedState = await page.evaluate(() => {
      const layer = document.getElementById('formModal');
      return {
        hidden: layer.hidden,
        cls: layer.className,
        activeId: document.activeElement && document.activeElement.id,
        visibleLayers: Array.from(document.querySelectorAll('.modal-layer')).filter((item) => !item.hidden).length
      };
    });
    expect(closedState).toEqual({
      hidden: true,
      cls: 'modal-layer',
      activeId: 'btnCreateExam',
      visibleLayers: 0
    });

    // 设置搜索不添加 reveal 类
    await page.click('#btnSettings');
    const settingsState = await page.evaluate(() => {
      const input = document.querySelector('#settingsSearch');
      input.value = '更新与';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.value = '更新';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        revealCount: document.querySelectorAll('#viewSettings .is-reveal').length,
        introCount: document.querySelectorAll('#viewSettings .is-intro').length
      };
    });
    expect(settingsState).toEqual({ revealCount: 0, introCount: 0 });
    await page.evaluate(() => {
      const input = document.querySelector('#settingsSearch');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // 视图切换无网格动画
    await page.click('#viewList');
    await expect.poll(() => readData(dataDir).examView).toBe('list');
    await page.click('#btnBack');
    const viewState = await page.evaluate(() => {
      const grid = document.querySelector('#examGrid');
      return { list: grid.classList.contains('is-list'), anim: grid.classList.contains('is-view-anim') };
    });
    expect(viewState).toEqual({ list: true, anim: false });

    // 功能仍正常：收藏切换与 Toast 反馈
    await page.locator('.exam-card:not(.is-builtin) [data-action="favorite"]').first().click();
    await expect(page.locator('.toast').last()).toContainText('已取消收藏');
    await expect.poll(() => readData(dataDir).exams.find((exam) => exam.id === 'motion-exam-2').favorite).toBe(false);
    await page.waitForTimeout(40);
    const favoriteMotion = await page.evaluate(() => ({
      enterCount: document.querySelectorAll('.exam-card.card-enter').length,
      animCount: Array.from(document.querySelectorAll('.exam-card')).reduce(
        (sum, node) => sum + node.getAnimations().length,
        0
      ),
      minOpacity: Math.min(
        ...Array.from(document.querySelectorAll('.exam-card')).map((node) => Number(getComputedStyle(node).opacity))
      )
    }));
    expect(favoriteMotion).toEqual({ enterCount: 0, animCount: 0, minOpacity: 1 });
  });

  test('收藏切换不应重播全部卡片入场动画', async () => {
    await page.locator('.exam-card:not(.is-builtin) [data-action="favorite"]').first().click();
    await page.waitForTimeout(40);
    const state = await page.evaluate(() => ({
      enterCount: document.querySelectorAll('.exam-card.card-enter').length,
      animCount: Array.from(document.querySelectorAll('.exam-card')).reduce(
        (sum, node) => sum + node.getAnimations().length,
        0
      ),
      minOpacity: Math.min(
        ...Array.from(document.querySelectorAll('.exam-card')).map((node) => Number(getComputedStyle(node).opacity))
      )
    }));
    expect(state).toEqual({ enterCount: 0, animCount: 0, minOpacity: 1 });
  });

  test('拖拽排序后切换收藏应保留拖拽顺序并与已保存状态一致', async () => {
    const readUiIds = () =>
      page.evaluate(() => Array.from(document.querySelectorAll('.exam-card')).map((card) => card.dataset.id));
    const readStoreIds = () =>
      page.evaluate(async () => {
        const state = await window.homeAPI.getState();
        return state.exams.map((exam) => exam.id);
      });

    // 把考试 01 拖到考试 06 之前，持久化自定义顺序
    await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.exam-card:not(.is-builtin)'));
      const from = cards.find((card) => card.dataset.id === 'motion-exam-1');
      const to = cards.find((card) => card.dataset.id === 'motion-exam-6');
      const dataTransfer = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
      to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
      to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
    });
    await expect
      .poll(() => (readData(dataDir).examOrder || []).join(','))
      .toBe('motion-exam-2,motion-exam-1,motion-exam-6,motion-exam-5,motion-exam-4,motion-exam-3');

    // 再收藏考试 03：应基于当前拖拽顺序置顶，界面顺序需与已保存状态一致
    await page.locator('.exam-card[data-id="motion-exam-3"] [data-action="favorite"]').click();
    await expect(page.locator('.toast').last()).toContainText('已收藏并置顶');
    await expect.poll(async () => (await readUiIds()).join(',')).toBe((await readStoreIds()).join(','));
  });

  test('刷新类操作不重播卡片入场动画', async () => {
    // 1. 删除
    await page.evaluate(() => {
      const card = document.querySelector('.exam-card:not(.is-builtin)');
      card.querySelector('[data-action="delete"]').click();
    });
    await expect(page.locator('#confirmModal')).toBeVisible();
    await page.click('#btnConfirmOk');
    await expect(page.locator('.toast').filter({ hasText: '已删除考试' }).last()).toBeVisible();
    await expectNoCardEntrance(page, 6);

    // 2. 新建
    await page.click('#btnCreateExam');
    await page.fill('#fieldName', '刷新新建考试');
    await page.fill('#fieldUrl', 'https://refresh-new.example.com/');
    await page.click('#btnFormSubmit');
    await expect(page.locator('.toast').filter({ hasText: '已创建考试' }).last()).toBeVisible();
    await expect(page.locator('.exam-card').filter({ hasText: '刷新新建考试' })).toBeVisible();
    await expectNoCardEntrance(page, 7);

    // 3. 编辑
    await page.locator('[aria-label="编辑 刷新新建考试"]').click();
    await page.fill('#fieldName', '刷新编辑考试');
    await page.click('#btnFormSubmit');
    await expect(page.locator('.toast').filter({ hasText: '已保存修改' }).last()).toBeVisible();
    await expect(page.locator('.exam-card').filter({ hasText: '刷新编辑考试' })).toBeVisible();
    await expectNoCardEntrance(page, 7);

    // 4. 批量导入
    const csvFile = path.join(dataDir, '动效批量导入.csv');
    fs.writeFileSync(
      csvFile,
      '\uFEFF' +
        [
          '名称,网址,图标,分组,标签,须知,收藏',
          '刷新批量一,https://refresh-batch-1.example.com/,,高二年级,数学,,',
          '刷新批量二,https://refresh-batch-2.example.com/,,高三年级,英语,,'
        ].join('\r\n'),
      'utf8'
    );
    await setOpenPath(app, csvFile);
    await pushMessageResponses(app, [0]);
    await page.click('#btnImportBatch');
    await expect(page.locator('.toast').filter({ hasText: '已批量导入 2 个考试' }).last()).toBeVisible();
    await expectNoCardEntrance(page, 9);

    // 5. 方案导入（设置页触发，回到主界面后也不应补播）
    const profileFile = path.join(dataDir, '动效方案.cxdprofile');
    fs.writeFileSync(
      profileFile,
      JSON.stringify(
        {
          format: 'cxdprofile',
          version: 1,
          app: '创新队考试系统',
          settings: { theme: 'light', accentColor: 'blue', uiScale: 100 },
          exams: [
            { name: '方案动效一', url: 'https://profile-motion-1.example.com/', icon: '' },
            { name: '方案动效二', url: 'https://profile-motion-2.example.com/', icon: '' }
          ]
        },
        null,
        2
      ),
      'utf8'
    );
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await setOpenPath(app, profileFile);
    await pushMessageResponses(app, [0]);
    await page.click('#btnImportProfile');
    await expect(page.locator('.toast').filter({ hasText: '已导入考试方案' }).last()).toBeVisible();
    await expectNoCardEntrance(page, 3);
    await page.click('#btnBack');
    await expect(page.locator('#viewHome')).toBeVisible();
    await expectNoCardEntrance(page, 3);

    // 6. 恢复备份
    const backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(
      path.join(backupDir, 'data-20990101-000000-000-0000.json'),
      JSON.stringify(
        {
          version: 1,
          theme: 'light',
          accentColor: 'blue',
          autoBackup: true,
          closeBehavior: 'tray',
          exams: [
            {
              id: 'backup-motion',
              name: '备份刷新考试',
              url: 'https://backup-motion.example.com/',
              icon: '',
              createdAt: 500
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await page.click('#btnOpenBackups');
    await expect(page.locator('#backupModal')).toBeVisible();
    await expect(page.locator('#backupList .backup-item').first()).toBeVisible();
    await pushMessageResponses(app, [0]);
    await page.locator('#backupList .backup-item button').first().click();
    await expect(page.locator('.toast').filter({ hasText: '已恢复备份' }).last()).toBeVisible();
    await expect(page.locator('#backupModal')).toBeHidden();
    await expectNoCardEntrance(page, 2);
    await page.click('#btnBack');
    await expect(page.locator('#viewHome')).toBeVisible();
    await expectNoCardEntrance(page, 2);

    // 7. 恢复默认设置（保留考试列表，但不应重播卡片入场）
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await page.click('#btnResetSettings');
    await expect(page.locator('#resetModal')).toBeVisible();
    await page.click('#btnResetOk');
    await expect(page.locator('.toast').filter({ hasText: '已恢复默认设置' }).last()).toBeVisible();
    await expect(page.locator('#resetModal')).toBeHidden();
    await expectNoCardEntrance(page, 2);
    await page.click('#btnBack');
    await expect(page.locator('#viewHome')).toBeVisible();
    await expectNoCardEntrance(page, 2);
  });

  test('设置页各类开关切换后不产生整页滚动漂移、分组完整且搜索过滤正常', async () => {
    const pageErrors = [];
    const onPageError = (err) => pageErrors.push(err.message);
    page.on('pageerror', onPageError);

    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await page.waitForTimeout(300);

    const snapshot = () =>
      page.evaluate(() => {
        const view = document.getElementById('viewSettings');
        const body = document.getElementById('settingsBody');
        const topbar = document.querySelector('.topbar');
        const groups = Array.from(view.querySelectorAll('.settings-group'));
        const cards = Array.from(view.querySelectorAll('.setting-card'));
        return {
          winX: window.scrollX,
          winY: window.scrollY,
          docTop: document.documentElement.scrollTop,
          docScrollHeight: document.documentElement.scrollHeight,
          innerHeight: window.innerHeight,
          viewTop: view.scrollTop,
          viewOffset: view.getBoundingClientRect().top,
          topbarBottom: topbar.getBoundingClientRect().bottom,
          viewTransform: getComputedStyle(view).transform,
          bodyTransform: getComputedStyle(body).transform,
          groupCount: groups.length,
          hiddenGroups: groups.filter((group) => group.hidden || getComputedStyle(group).display === 'none').length,
          collapsedGroups: groups.filter((group) => group.getBoundingClientRect().height <= 0).length,
          visibleCards: cards.filter((card) => !card.hidden).length,
          settingsEmptyHidden: document.getElementById('settingsEmpty').hidden,
          leftoverAnimated: view.querySelectorAll('.is-intro, .is-reveal').length
        };
      });

    const initial = await snapshot();
    expect(initial.groupCount).toBe(9);
    expect(initial.hiddenGroups).toBe(0);
    expect(initial.visibleCards).toBe(18);

    const labels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#viewSettings .switch-row')).map((row) =>
        row.textContent.trim()
      )
    );
    expect(labels).toEqual([
      '紧凑布局',
      '高对比度',
      '记住窗口位置与上次页面',
      '启动后最小化到托盘',
      '启动时最大化',
      '开机自启动',
      '跳过进入考试确认弹窗',
      '全屏置顶巡检',
      '键盘锁定',
      '关闭窗口时提示已隐藏到托盘',
      '退出考试时提示仍在托盘运行',
      '通知静音（禁用系统提示音）',
      '退出考试时播放提示音',
      '更新下载完成时播放提示音',
      '发现更新后自动下载',
      '退出应用时自动安装已下载更新',
      '自动备份'
    ]);

    for (const label of labels) {
      const row = page.locator('#viewSettings .switch-row').filter({ hasText: label }).first();
      await row.scrollIntoViewIfNeeded();
      const before = await snapshot();
      const beforeChecked = await row.locator('input[type="checkbox"]').isChecked();
      await row.click();

      const securityVisible = await page
        .locator('#securityModal')
        .evaluate((layer) => !layer.hidden)
        .catch(() => false);
      if (securityVisible) {
        await page.click('#btnSecurityOk');
        await expect(page.locator('#securityModal')).toBeHidden();
      }
      await expect.poll(() => row.locator('input[type="checkbox"]').isChecked()).toBe(!beforeChecked);
      await page.waitForTimeout(60);

      const after = await snapshot();
      expect(after.winY, `切换「${label}」后整页不应滚动`).toBe(0);
      expect(after.winX).toBe(0);
      expect(after.docTop).toBe(0);
      expect(
        after.docScrollHeight,
        `切换「${label}」后文档不应出现整页纵向溢出`
      ).toBeLessThanOrEqual(after.innerHeight + 1);
      expect(after.viewTransform, `切换「${label}」后视图不应残留 transform`).toBe('none');
      expect(after.bodyTransform).toBe('none');
      expect(
        Math.abs(after.viewOffset - after.topbarBottom),
        `切换「${label}」后视图仍应紧贴顶栏`
      ).toBeLessThanOrEqual(1);
      expect(after.groupCount).toBe(9);
      expect(after.hiddenGroups, `切换「${label}」后设置分组不应被隐藏`).toBe(0);
      expect(after.collapsedGroups, `切换「${label}」后设置分组不应折叠`).toBe(0);
      expect(after.visibleCards).toBe(18);
      expect(after.settingsEmptyHidden).toBe(true);
      if (label !== '紧凑布局' && label !== '高对比度') {
        expect(
          Math.abs(after.viewTop - before.viewTop),
          `切换「${label}」后设置页滚动位置不应跳动`
        ).toBeLessThanOrEqual(1);
      }
    }

    await page.fill('#settingsSearch', '托盘');
    await page.waitForTimeout(60);
    await expect(
      page.locator('.setting-card').filter({ has: page.locator('#trayOpenApp') })
    ).toBeVisible();
    await expect(
      page.locator('.setting-card').filter({ has: page.locator('#themeLight') })
    ).toBeHidden();
    await expect(page.locator('.settings-group').filter({ hasText: '外观与显示' })).toBeHidden();
    expect((await snapshot()).winY).toBe(0);

    await page.fill('#settingsSearch', '不存在的设置项xyz');
    await page.waitForTimeout(60);
    await expect(page.locator('#settingsEmpty')).toBeVisible();
    await expect(page.locator('.setting-card:visible')).toHaveCount(0);
    expect((await snapshot()).winY).toBe(0);

    await page.fill('#settingsSearch', '');
    await page.waitForTimeout(300);
    const restored = await snapshot();
    expect(restored.winY).toBe(0);
    expect(restored.groupCount).toBe(9);
    expect(restored.hiddenGroups).toBe(0);
    expect(restored.collapsedGroups).toBe(0);
    expect(restored.visibleCards).toBe(18);
    expect(restored.settingsEmptyHidden).toBe(true);
    expect(restored.leftoverAnimated).toBe(0);
    expect(pageErrors).toEqual([]);

    page.off('pageerror', onPageError);
  });
});

test('长列表 900×600 无横向滚动、跳过卡片入场、紧凑/高对比布局稳定且连续搜索不闪烁', async () => {
  const longDir = createTempDataDir();
  seedExams(longDir, 30);
  const launched = await launchApp({ dataDir: longDir });
  const longApp = launched.app;
  const longPage = launched.page;
  try {
    await longPage.setViewportSize({ width: 900, height: 600 });
    await longPage.waitForTimeout(350);

    const initial = await longPage.evaluate(() => {
      const root = document.documentElement;
      const view = document.querySelector('#viewHome');
      const cards = Array.from(document.querySelectorAll('.exam-card'));
      return {
        cardCount: cards.length,
        enterCount: document.querySelectorAll('.card-enter').length,
        cardInAnimCount: cards.reduce(
          (sum, node) => sum + node.getAnimations().filter((item) => item.animationName === 'card-in').length,
          0
        ),
        docOverflow: root.scrollWidth - root.clientWidth,
        viewOverflow: view.scrollWidth - view.clientWidth,
        scrollable: view.scrollHeight > view.clientHeight
      };
    });
    expect(initial).toEqual({
      cardCount: 31,
      enterCount: 0,
      cardInAnimCount: 0,
      docOverflow: 0,
      viewOverflow: 0,
      scrollable: true
    });

    // 连续搜索：只重建列表，不触发逐卡入场动画
    const searchState = await longPage.evaluate(async () => {
      const input = document.querySelector('#examSearch');
      const states = [];
      for (const value of ['动效', '动效考试', '动效考试 1', '动效考试 12', '动效考试 1', '动效']) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        states.push({
          value,
          cards: document.querySelectorAll('.exam-card').length,
          enterCount: document.querySelectorAll('.card-enter').length,
          cardInAnimCount: Array.from(document.querySelectorAll('.exam-card')).reduce(
            (sum, node) => sum + node.getAnimations().filter((item) => item.animationName === 'card-in').length,
            0
          )
        });
      }
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return states;
    });
    expect(searchState.map((item) => item.cards)).toEqual([30, 30, 10, 1, 10, 30]);
    searchState.forEach((item) => {
      expect(item.enterCount).toBe(0);
      expect(item.cardInAnimCount).toBe(0);
    });

    // 设置页切换紧凑/高对比后无横向滚动
    await longPage.click('#btnSettings');
    await expect(longPage.locator('#viewSettings')).toBeVisible();
    const row = (text) => longPage.locator('.switch-row').filter({ hasText: text });

    await row('紧凑布局').click();
    await expect.poll(() => readData(longDir).compactMode).toBe(true);
    await row('高对比度').click();
    await expect.poll(() => readData(longDir).highContrast).toBe(true);
    await longPage.waitForTimeout(200);

    const settingsLayout = await longPage.evaluate(() => {
      const root = document.documentElement;
      const view = document.querySelector('#viewSettings');
      const cards = Array.from(document.querySelectorAll('.setting-card')).filter((node) => !node.hidden);
      const widths = cards.map((node) => Math.round(node.getBoundingClientRect().width));
      return {
        docOverflow: root.scrollWidth - root.clientWidth,
        viewOverflow: view.scrollWidth - view.clientWidth,
        cardCount: cards.length,
        uniformWidth: new Set(widths).size <= 1,
        density: root.getAttribute('data-density'),
        contrast: root.getAttribute('data-contrast')
      };
    });
    expect(settingsLayout.docOverflow).toBe(0);
    expect(settingsLayout.viewOverflow).toBe(0);
    expect(settingsLayout.cardCount).toBeGreaterThan(0);
    expect(settingsLayout.uniformWidth).toBe(true);
    expect(settingsLayout.density).toBe('compact');
    expect(settingsLayout.contrast).toBe('high');

    await longPage.click('#btnBack');
    const homeLayout = await longPage.evaluate(() => {
      const root = document.documentElement;
      const view = document.querySelector('#viewHome');
      const toolbar = document.querySelector('.toolbar');
      return {
        docOverflow: root.scrollWidth - root.clientWidth,
        viewOverflow: view.scrollWidth - view.clientWidth,
        toolbarWidth: Math.round(toolbar.getBoundingClientRect().width)
      };
    });
    expect(homeLayout.docOverflow).toBe(0);
    expect(homeLayout.viewOverflow).toBe(0);
    expect(homeLayout.toolbarWidth).toBeGreaterThan(0);
  } finally {
    await closeApp(longApp);
    removeDir(longDir);
  }
});
