'use strict';

/*
 * 创新队考试系统 · 主界面渲染进程脚本
 * 约束：不使用 Node 能力与 IPC 渲染接口，仅通过 window.homeAPI 通信；
 *      所有用户数据一律使用 textContent 写入，禁止用字符串拼接 DOM。
 */
(function () {
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var BRAND_ICON_SRC = './favicon.ico';
  var BUILTIN_ID = 'builtin-chuangxindui-test';
  var NAME_MAX = 50;
  var FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), [href], select, textarea, [tabindex]:not([tabindex="-1"])';

  var api = window.homeAPI && typeof window.homeAPI === 'object' ? window.homeAPI : null;

  var state = {
    theme: 'light',
    exams: [],
    view: 'home',
    form: {
      mode: 'create',
      id: null,
      submitting: false,
      patrolPolicy: 'inherit',
      keyboardPolicy: 'inherit',
      originalPatrol: null,
      originalKeyboard: null,
      checkingUrl: false,
      urlCheckSeq: 0
    },
    confirmId: null,
    confirmSubmitting: false,
    updateChecking: false,
    startingExamId: null,
    themeBusy: false,
    closeBehavior: 'tray',
    closeBusy: false,
    uiScale: 100,
    scaleBusy: false,
    updateCheckMode: 'auto',
    updateCheckBusy: false,
    notifications: {
      hideToTray: true,
      examExit: true,
      updateDoneSound: false,
      examExitSound: false,
      silent: false
    },
    notificationBusy: {},
    trayAction: 'openApp',
    trayBusy: false,
    launchOnBoot: false,
    launchOnBootBusy: false,
    startMinimized: false,
    startMinimizedBusy: false,
    startMaximized: false,
    startMaximizedBusy: false,
    rememberWindow: true,
    rememberWindowBusy: false,
    examSort: 'custom',
    examSortBusy: false,
    examView: 'grid',
    examViewBusy: false,
    accentColor: 'blue',
    accentBusy: false,
    compactMode: false,
    compactModeBusy: false,
    highContrast: false,
    highContrastBusy: false,
    skipExamConfirm: false,
    skipExamConfirmBusy: false,
    exitExamAction: 'hide',
    exitExamBusy: false,
    autoDownloadUpdate: false,
    autoDownloadUpdateBusy: false,
    autoInstallOnQuit: false,
    autoInstallOnQuitBusy: false,
    patrolEnabled: true,
    patrolBusy: false,
    keyboardLockEnabled: true,
    keyboardLockBusy: false,
    filterGroup: '',
    filterTag: '',
    securityPending: null,
    auditLoading: false,
    auditList: [],
    diagnosticsBusy: false,
    autoBackup: true,
    autoBackupBusy: false,
    backupLimit: 10,
    backupLimitBusy: false,
    lastView: 'home',
    bootstrapped: false,
    pendingView: null,
    systemAppearance: null,
    draggingId: null,
    searchQuery: '',
    settingsQuery: '',
    importing: false,
    importingBatch: false,
    exportingId: null,
    favoriteBusyId: null,
    shortcutId: null,
    backupLoading: false,
    backupRestoring: false,
    backupList: [],
    resetSubmitting: false,
    profileBusy: false,
    packageBusy: false,
    packageExporting: false,
    packageCloseAfterCancel: false,
    packageLastPayload: null,
    packageSelected: [],
    packageWindows: {},
    diagnosticBusy: false,
    diagnosticTrigger: 'settings',
    diagnosticCategory: '',
    diagnosticCloseAfterCancel: false,
    diagnosticScreenshot: false,
    diagnosticBundlePath: '',
    diagnosticNotice: null,
    runtimeLogs: [],
    runtimeLogCategory: '',
    runtimeLogLoading: false,
    lastFocused: null,
    settingsIntroPlayed: false,
    pendingGridViewAnim: false,
    examOrder: [],
    preflightExamId: '',
    preflightRunning: false,
    preflightResult: null,
    preflightSeq: 0,
    practiceRecord: null,
    practiceExamId: '',
    practiceRunning: false,
    practiceResult: null,
    practiceSeq: 0,
    practiceStarting: false,
    practiceSummary: null
  };

  var dom = {};
  var systemDarkQuery = null;
  var reducedMotionQuery = null;
  var gridViewAnimTimer = 0;
  var settingsQuickTimer = 0;
  var settingsRevealTimer = 0;
  var lastSettingsSearchAt = 0;
  var localUpdateTimer = 0;
  var modalCloseStates = new WeakMap();
  var modalReturnFocus = new WeakMap();

  function prefersReducedMotion() {
    if (!reducedMotionQuery && window.matchMedia) {
      reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    }
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  /* =========================================================
     启动
     ========================================================= */

  function boot() {
    cacheDom();
    if (!dom.examGrid || !dom.toastStack) {
      return;
    }

    systemDarkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    clearStaticIntro();
    if (systemDarkQuery) {
      var onSystemThemeChange = function () {
        state.systemAppearance = systemDarkQuery.matches ? 'dark' : 'light';
        if (state.theme === 'system') {
          applyTheme('system');
        }
      };
      if (typeof systemDarkQuery.addEventListener === 'function') {
        systemDarkQuery.addEventListener('change', onSystemThemeChange);
      } else if (typeof systemDarkQuery.addListener === 'function') {
        systemDarkQuery.addListener(onSystemThemeChange);
      }
    }

    bindEvents();
    installGuards();
    applyTheme('light');
    loadBrandIcon();

    if (!api) {
      showFatal();
      renderExams();
      return;
    }

    subscribeNavigate();
    subscribeImportResult();
    subscribeUpdateAvailable();
    subscribeThemeAppearance();
    subscribeRefreshState();
    subscribeExamPackageProgress();
    subscribeDiagnosticBundleProgress();
    subscribeOpenDiagnosticBundle();
    subscribeDiagnosticNotice();
    subscribeClearDiagnosticNotice();
    subscribePracticeSummary();
    subscribePracticeNotice();
    setDiagnosticModalVisible(false);
    refreshState();
    refreshPracticeRecord();
  }

  function clearStaticIntro() {
    var nodes = document.querySelectorAll('.topbar.is-intro, .toolbar.is-intro');
    if (!nodes.length) {
      return;
    }
    if (prefersReducedMotion()) {
      Array.prototype.forEach.call(nodes, function (node) {
        node.classList.remove('is-intro');
      });
      return;
    }
    window.setTimeout(function () {
      Array.prototype.forEach.call(nodes, function (node) {
        node.classList.remove('is-intro');
      });
    }, 240);
  }

  function cacheDom() {
    var ids = [
      'brandIcon',
      'btnSettings',
      'viewHome',
      'viewSettings',
      'fatalBanner',
      'fatalText',
      'examGrid',
      'examCount',
      'examSortHint',
      'filterGroup',
      'filterTag',
      'btnImportBatch',
      'btnPreflight',
      'preflightModal',
      'preflightExam',
      'btnRunPreflight',
      'preflightStatus',
      'preflightList',
      'preflightEmpty',
      'btnPreflightClose',
      'btnPreflightCloseFoot',
      'btnPreflightEnter',
      'btnPractice',
      'btnPracticeFromSettings',
      'btnClearPracticeData',
      'practiceCardRecent',
      'practiceModal',
      'practiceExam',
      'btnRunPracticeCheck',
      'practiceStatus',
      'practiceList',
      'practiceEmpty',
      'practiceRecent',
      'btnPracticeClose',
      'btnPracticeCloseFoot',
      'btnPracticeClearFoot',
      'btnPracticeStart',
      'practiceSummaryModal',
      'practiceSummaryTitle',
      'practiceSummaryBody',
      'btnPracticeSummaryClose',
      'btnPracticeSummaryDiagnostic',
      'btnPracticeSummaryDone',
      'examSearch',
      'btnClearExamSearch',
      'settingsSearch',
      'settingsEmpty',
      'emptyState',
      'emptyTitle',
      'emptyDesc',
      'btnCreateExam',
      'btnImportExam',
      'btnBack',
      'segmented',
      'themeLight',
      'themeDark',
      'themeSystem',
      'accentSegmented',
      'accentBlue',
      'accentGreen',
      'accentPurple',
      'scaleSegmented',
      'scale100',
      'scale110',
      'scale125',
      'toggleCompactMode',
      'toggleHighContrast',
      'toggleRememberWindow',
      'toggleStartMinimized',
      'toggleStartMaximized',
      'toggleLaunchOnBoot',
      'closeSegmented',
      'closeTray',
      'closeQuit',
      'sortSegmented',
      'sortCustom',
      'sortRecent',
      'sortName',
      'viewSegmented',
      'viewGrid',
      'viewList',
      'exitSegmented',
      'exitHide',
      'exitHome',
      'toggleSkipExamConfirm',
      'traySegmented',
      'trayOpenApp',
      'trayOpenSettings',
      'trayNone',
      'toggleNotifyHide',
      'toggleNotifyExamExit',
      'toggleNotifySilent',
      'toggleExamExitSound',
      'toggleSoundUpdateDone',
      'updateCheckSegmented',
      'updateCheckAuto',
      'updateCheckNotify',
      'updateCheckManual',
      'toggleAutoDownloadUpdate',
      'toggleAutoInstallOnQuit',
      'togglePatrolEnabled',
      'toggleKeyboardLockEnabled',
      'toggleAutoBackup',
      'backupLimitSegmented',
      'backupLimit5',
      'backupLimit10',
      'backupLimit20',
      'btnOpenBackups',
      'btnExportProfile',
      'btnImportProfile',
      'btnExportExamPackage',
      'packageExportModal',
      'packageExportFormView',
      'packageExportProgressView',
      'packageExportSuccessView',
      'packageExamList',
      'packageExamEmpty',
      'packageExamLimitHint',
      'packageDescription',
      'packageDescriptionCount',
      'packageWindowList',
      'packageWindowError',
      'strictWindowHint',
      'examTimeWindowHint',
      'confirmWindowWarning',
      'packageExportFormError',
      'btnPackageExportCancel',
      'btnPackageExportSubmit',
      'packageExportStage',
      'packageExportProgress',
      'packageExportBar',
      'packageExportDetail',
      'packageExportProgressError',
      'btnPackageExportAbort',
      'btnPackageExportRetry',
      'btnPackageExportDone',
      'packageExportSuccessName',
      'packageExportSuccessDetail',
      'btnPackageExportSuccessClose',
      'btnResetSettings',
      'btnOpenAuditLogs',
      'btnExportDiagnostics',
      'btnGenerateDiagnosticBundle',
      'diagnosticNotice',
      'diagnosticNoticeTitle',
      'diagnosticNoticeDetail',
      'btnDiagnosticNoticeGenerate',
      'btnDiagnosticNoticeIgnore',
      'diagnosticBundleModal',
      'diagnosticBundleTitle',
      'diagnosticBundleFormView',
      'diagnosticRiskView',
      'diagnosticBundleProgressView',
      'diagnosticBundleSuccessView',
      'diagnosticBundleFailureView',
      'includeScreenshot',
      'diagnosticScreenshotRisk',
      'diagnosticFormError',
      'btnDiagnosticCancel',
      'btnDiagnosticSubmit',
      'btnDiagnosticRiskCancel',
      'btnDiagnosticRiskConfirm',
      'diagnosticStage',
      'diagnosticProgress',
      'diagnosticBar',
      'diagnosticDetail',
      'btnDiagnosticAbort',
      'diagnosticSuccessName',
      'diagnosticSuccessDetail',
      'diagnosticSuccessWarning',
      'btnDiagnosticOpenFolder',
      'btnDiagnosticSuccessClose',
      'diagnosticFailureMessage',
      'btnDiagnosticFailureClose',
      'btnDiagnosticFailureRetry',
      'backupModal',
      'backupList',
      'backupEmpty',
      'btnBackupClose',
      'resetModal',
      'btnResetCancel',
      'btnResetOk',
      'securityModal',
      'securityTitle',
      'securityMessage',
      'securityDetail',
      'btnSecurityCancel',
      'btnSecurityOk',
      'auditModal',
      'auditList',
      'auditEmpty',
      'btnAuditClose',
      'btnOpenRuntimeLogs',
      'runtimeLogModal',
      'runtimeLogList',
      'runtimeLogEmpty',
      'runtimeLogFilter',
      'runtimeLogAll',
      'runtimeLogUpdate',
      'runtimeLogStartup',
      'btnRuntimeLogClose',
      'updateVersion',
      'updateResult',
      'btnCheckUpdate',
      'btnCheckUpdateLabel',
      'btnAbout',
      'formModal',
      'examForm',
      'formTitle',
      'formError',
      'fieldName',
      'fieldUrl',
      'fieldIcon',
      'fieldGroup',
      'fieldTags',
      'fieldNotes',
      'fieldFavorite',
      'errorName',
      'errorUrl',
      'errorIcon',
      'btnCheckUrl',
      'urlCheckResult',
      'patrolPolicySegmented',
      'patrolPolicyInherit',
      'patrolPolicyOn',
      'patrolPolicyOff',
      'keyboardPolicySegmented',
      'keyboardPolicyInherit',
      'keyboardPolicyOn',
      'keyboardPolicyOff',
      'btnFormCancel',
      'btnFormSubmit',
      'confirmModal',
      'confirmName',
      'confirmError',
      'btnConfirmCancel',
      'btnConfirmOk',
      'toastStack',
      'liveRegion'
    ];

    for (var i = 0; i < ids.length; i += 1) {
      dom[ids[i]] = document.getElementById(ids[i]);
    }
  }

  function installGuards() {
    window.addEventListener('unhandledrejection', function (event) {
      event.preventDefault();
      toast('操作失败，请重试', 'error');
    });

    window.addEventListener('error', function () {
      toast('页面出现异常，请重试', 'error');
    });

    document.addEventListener('keydown', handleGlobalKeydown);
  }

  function subscribeNavigate() {
    if (typeof api.onNavigate !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onNavigate(function (view) {
        var target = view === 'settings' ? 'settings' : 'home';
        if (!state.bootstrapped) {
          state.pendingView = target;
          return;
        }
        if (target === 'settings') {
          openSettings();
        } else {
          openHome();
        }
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 导航订阅失败不影响主界面使用 */
    }
  }

  function subscribeUpdateAvailable() {
    if (!api || typeof api.onUpdateAvailable !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onUpdateAvailable(function (payload) {
        var version = payload && typeof payload.version === 'string' ? payload.version.trim() : '';
        if (!version || !dom.updateVersion) {
          return;
        }
        dom.updateVersion.textContent = '发现新版本 ' + formatVersion(version) + '，点击「检测更新」查看';
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 更新提示订阅失败不影响主界面使用 */
    }
  }

  function subscribeThemeAppearance() {
    if (!api || typeof api.onThemeAppearance !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onThemeAppearance(function (payload) {
        var appearance = payload && (payload.appearance === 'dark' || payload.appearance === 'light')
          ? payload.appearance
          : '';
        if (!appearance) {
          return;
        }
        state.systemAppearance = appearance;
        if (state.theme === 'system') {
          applyTheme('system');
        }
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 系统主题订阅失败不影响主界面使用 */
    }
  }

  function subscribeRefreshState() {
    if (!api || typeof api.onRefreshState !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onRefreshState(function () {
        refreshState();
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 状态刷新订阅失败不影响主界面使用 */
    }
  }

  function subscribeExamPackageProgress() {
    if (!api || typeof api.onExamPackageProgress !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onExamPackageProgress(function (payload) {
        handlePackageProgress(payload);
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 考试包进度订阅失败不影响主界面使用 */
    }
  }

  function subscribeDiagnosticBundleProgress() {
    if (!api || typeof api.onDiagnosticBundleProgress !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onDiagnosticBundleProgress(function (payload) {
        handleDiagnosticProgress(payload);
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 诊断包进度订阅失败不影响主界面使用 */
    }
  }

  function subscribeOpenDiagnosticBundle() {
    if (!api || typeof api.onOpenDiagnosticBundle !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onOpenDiagnosticBundle(function (payload) {
        if (state.diagnosticBusy) {
          return;
        }
        if (dom.diagnosticBundleModal && !dom.diagnosticBundleModal.hidden) {
          return;
        }
        var trigger = payload && typeof payload.trigger === 'string' ? payload.trigger : 'settings';
        var category = payload && typeof payload.category === 'string' ? payload.category : '';
        openDiagnosticBundleModal(trigger, category);
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 打开诊断包订阅失败不影响主界面使用 */
    }
  }

  function subscribeDiagnosticNotice() {
    if (!api || typeof api.onDiagnosticNotice !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onDiagnosticNotice(function (payload) {
        showDiagnosticNotice(payload);
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 崩溃提示订阅失败不影响主界面使用 */
    }
  }

  function subscribeClearDiagnosticNotice() {
    if (!api || typeof api.onClearDiagnosticNotice !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onClearDiagnosticNotice(function () {
        hideDiagnosticNotice();
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 清理提示订阅失败不影响主界面使用 */
    }
  }

  function subscribePracticeSummary() {
    if (!api || typeof api.onOpenPracticeSummary !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onOpenPracticeSummary(function (payload) {
        state.practiceSummary = payload && typeof payload === 'object' ? payload : {};
        openPracticeSummaryModal(state.practiceSummary);
        refreshPracticeRecord();
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 彩排总结订阅失败不影响主界面使用 */
    }
  }

  function subscribePracticeNotice() {
    if (!api || typeof api.onPracticeNotice !== 'function') {
      return;
    }
    try {
      var unsubscribe = api.onPracticeNotice(function (payload) {
        var message = payload && typeof payload.message === 'string' && payload.message
          ? payload.message
          : '上次设备彩排未正常结束，已清理临时数据';
        toast(message, 'info');
      });
      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 彩排提示订阅失败不影响主界面使用 */
    }
  }

  function subscribeImportResult() {
    if (!api || typeof api.onImportResult !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onImportResult(function (payload) {
        if (payload && payload.kind === 'profile') {
          var rawCount = Number(payload.examCount);
          var examCount = isFinite(rawCount) && rawCount >= 0 ? Math.floor(rawCount) : 0;
          refreshState().then(function () {
            toast('已导入考试方案（共 ' + examCount + ' 个自定义考试）', 'success');
          });
          return;
        }

        if (payload && payload.kind === 'package-cancelled') {
          refreshState().then(function () {
            toast('已取消导入考试包', 'info');
          });
          return;
        }

        var status = payload && payload.status === 'updated' ? 'updated' : 'imported';
        var name = payload && typeof payload.name === 'string' ? payload.name : '';

        refreshState().then(function () {
          toast(buildImportMessage(status, name), 'success');
        });
      });

      if (typeof unsubscribe === 'function') {
        window.addEventListener('beforeunload', unsubscribe, { once: true });
      }
    } catch (err) {
      /* 导入结果订阅失败不影响主界面使用 */
    }
  }

  /* =========================================================
     数据
     ========================================================= */

  function normalizeTags(raw) {
    var source = [];
    if (Array.isArray(raw)) {
      source = raw;
    } else if (typeof raw === 'string') {
      source = raw.split(/[,，;；|]/);
    }
    var seen = Object.create(null);
    var result = [];
    for (var i = 0; i < source.length; i += 1) {
      var tag = typeof source[i] === 'string' ? source[i].trim() : '';
      if (!tag || seen[tag]) {
        continue;
      }
      seen[tag] = true;
      result.push(tag);
      if (result.length >= 10) {
        break;
      }
    }
    return result;
  }

  function normalizeExamTimeWindow(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    var start = typeof raw.start === 'string' ? raw.start.trim() : '';
    var end = typeof raw.end === 'string' ? raw.end.trim() : '';
    var startMs = Date.parse(start);
    var endMs = Date.parse(end);
    if (!isFinite(startMs) || !isFinite(endMs) || endMs <= startMs) {
      return null;
    }
    return {
      start: start,
      end: end,
      mode: raw.mode === 'strict' ? 'strict' : 'advisory'
    };
  }

  function formatWindowTimeLabel(iso) {
    var match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(String(iso || ''));
    if (!match) {
      return String(iso || '');
    }
    var offset = match[3] === 'Z' ? '+00:00' : match[3];
    return match[1] + ' ' + match[2] + '（UTC' + offset + '）';
  }

  function formatExamWindowRange(win) {
    if (!win) {
      return '';
    }
    return formatWindowTimeLabel(win.start) + ' 至 ' + formatWindowTimeLabel(win.end);
  }

  function windowModeLabel(mode) {
    return mode === 'strict' ? '严格' : '建议';
  }

  function normalizeExam(raw) {
    if (!raw || typeof raw !== 'object') {
      return null;
    }

    var id = typeof raw.id === 'string' ? raw.id : '';
    if (!id) {
      return null;
    }

    var name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : '未命名考试';
    var createdAt = typeof raw.createdAt === 'number' && isFinite(raw.createdAt) ? raw.createdAt : 0;
    var lastUsedAt = typeof raw.lastUsedAt === 'number' && isFinite(raw.lastUsedAt) ? raw.lastUsedAt : 0;

    return {
      id: id,
      name: name,
      url: typeof raw.url === 'string' ? raw.url : '',
      icon: typeof raw.icon === 'string' ? raw.icon.trim() : '',
      createdAt: createdAt,
      lastUsedAt: lastUsedAt,
      builtin: raw.builtin === true || id === BUILTIN_ID,
      group: typeof raw.group === 'string' ? raw.group.trim() : '',
      tags: normalizeTags(raw.tags),
      favorite: raw.favorite === true,
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      patrolEnabled: typeof raw.patrolEnabled === 'boolean' ? raw.patrolEnabled : null,
      keyboardLockEnabled: typeof raw.keyboardLockEnabled === 'boolean' ? raw.keyboardLockEnabled : null,
      timeWindow: normalizeExamTimeWindow(raw.timeWindow)
    };
  }

  function normalizeExams(list) {
    var source = Array.isArray(list) ? list : [];
    var builtin = [];
    var custom = [];
    var seen = Object.create(null);

    for (var i = 0; i < source.length; i += 1) {
      var exam = normalizeExam(source[i]);
      if (exam && !seen[exam.id]) {
        seen[exam.id] = true;
        if (exam.builtin) {
          builtin.push(exam);
        } else {
          custom.push(exam);
        }
      }
    }

    // 后端已按设置排好序，这里只保证内置考试固定在最前
    return builtin.concat(custom);
  }

  function buildCustomExamOrder(rawOrder, exams) {
    var existing = Object.create(null);
    var seen = Object.create(null);
    var result = [];

    exams.forEach(function (exam) {
      existing[exam.id] = true;
    });
    if (Array.isArray(rawOrder)) {
      rawOrder.forEach(function (id) {
        if (typeof id === 'string' && existing[id] && !seen[id]) {
          seen[id] = true;
          result.push(id);
        }
      });
    }
    exams
      .filter(function (exam) {
        return !seen[exam.id];
      })
      .slice()
      .sort(function (a, b) {
        return (b.createdAt || 0) - (a.createdAt || 0);
      })
      .forEach(function (exam) {
        result.push(exam.id);
      });
    return result;
  }

  // 与 store.sortCustomExams 保持一致：收藏收藏项只做稳定置顶，其余顺序不变
  function sortCustomExamsForState(list) {
    var custom = list.slice();

    if (state.examSort === 'name') {
      custom.sort(function (a, b) {
        var byName = a.name.localeCompare(b.name, 'zh-CN');
        return byName !== 0 ? byName : (b.createdAt || 0) - (a.createdAt || 0);
      });
    } else if (state.examSort === 'recent') {
      custom.sort(function (a, b) {
        var byRecent = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
        return byRecent !== 0 ? byRecent : (b.createdAt || 0) - (a.createdAt || 0);
      });
    } else {
      var order = buildCustomExamOrder(state.examOrder, custom);
      var index = Object.create(null);
      order.forEach(function (id, position) {
        index[id] = position;
      });
      custom.sort(function (a, b) {
        var left = index[a.id] !== undefined ? index[a.id] : Number.MAX_SAFE_INTEGER;
        var right = index[b.id] !== undefined ? index[b.id] : Number.MAX_SAFE_INTEGER;
        if (left !== right) {
          return left - right;
        }
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
    }

    var favorites = [];
    var normal = [];
    custom.forEach(function (exam) {
      if (exam.favorite === true) {
        favorites.push(exam);
      } else {
        normal.push(exam);
      }
    });
    return favorites.concat(normal);
  }

  function refreshState(options) {
    if (!api || typeof api.getState !== 'function') {
      showFatal();
      renderExams();
      return Promise.resolve();
    }

    return Promise.resolve()
      .then(function () {
        return api.getState();
      })
      .then(function (snapshot) {
        applySnapshot(snapshot, options);
      })
      .catch(function () {
        toast('读取考试列表失败，请重试', 'error');
        renderExams();
      });
  }

  function applySnapshot(snapshot, options) {
    if (!snapshot || typeof snapshot !== 'object') {
      return;
    }

    var animateList = !state.bootstrapped || Boolean(options && options.animateList);

    applyTheme(snapshot.theme);
    applyAccentColor(snapshot.accentColor);
    applyCompactMode(snapshot.compactMode);
    applyHighContrast(snapshot.highContrast);
    applyCloseBehavior(snapshot.closeBehavior);
    applyUiScale(snapshot.uiScale);
    applyUpdateCheckMode(snapshot.updateCheckMode);
    applyAutoDownloadUpdate(snapshot.autoDownloadUpdate);
    applyAutoInstallOnQuit(snapshot.autoInstallOnQuit);
    applyPatrolEnabled(snapshot.patrolEnabled);
    applyKeyboardLockEnabled(snapshot.keyboardLockEnabled);
    applyTrayAction(snapshot.trayAction);
    applyExamView(snapshot.examView, true);
    applyRememberWindow(snapshot.rememberWindow);
    applyLaunchOnBoot(snapshot.launchOnBoot);
    applyStartMinimized(snapshot.startMinimized);
    applyStartMaximized(snapshot.startMaximized);
    applySkipExamConfirm(snapshot.skipExamConfirm);
    applyExitExamAction(snapshot.exitExamAction);
    applyAutoBackup(snapshot.autoBackup);
    applyBackupLimit(snapshot.backupLimit);
    applyNotifications(snapshot.notifications);
    state.lastView = snapshot.lastView === 'settings' ? 'settings' : 'home';

    state.examOrder = Array.isArray(snapshot.examOrder) ? snapshot.examOrder.slice() : [];
    state.exams = normalizeExams(snapshot.exams);
    applyExamSort(snapshot.examSort);
    syncFilterOptions();
    renderExams(animateList ? 'refresh' : 'none');

    if (!state.bootstrapped) {
      state.bootstrapped = true;
      var initial = state.pendingView;
      state.pendingView = null;
      if (!initial && snapshot.rememberWindow !== false && snapshot.lastView === 'settings') {
        initial = 'settings';
      }
      if (initial === 'settings') {
        switchView('settings');
      } else if (initial === 'home' && state.view !== 'home') {
        switchView('home');
      }
    }
  }

  /* =========================================================
     渲染
     ========================================================= */

  function syncFilterOptions() {
    var groups = [];
    var tags = [];
    var groupSeen = Object.create(null);
    var tagSeen = Object.create(null);

    for (var i = 0; i < state.exams.length; i += 1) {
      var exam = state.exams[i];
      if (exam.builtin) {
        continue;
      }
      if (exam.group && !groupSeen[exam.group]) {
        groupSeen[exam.group] = true;
        groups.push(exam.group);
      }
      for (var j = 0; j < exam.tags.length; j += 1) {
        var tag = exam.tags[j];
        if (tag && !tagSeen[tag]) {
          tagSeen[tag] = true;
          tags.push(tag);
        }
      }
    }

    groups.sort(function (a, b) {
      return a.localeCompare(b, 'zh-CN');
    });
    tags.sort(function (a, b) {
      return a.localeCompare(b, 'zh-CN');
    });

    if (state.filterGroup && !groupSeen[state.filterGroup]) {
      state.filterGroup = '';
    }
    if (state.filterTag && !tagSeen[state.filterTag]) {
      state.filterTag = '';
    }

    fillFilterSelect(dom.filterGroup, '全部分组', groups, state.filterGroup);
    fillFilterSelect(dom.filterTag, '全部标签', tags, state.filterTag);
  }

  function fillFilterSelect(select, allLabel, values, current) {
    if (!select) {
      return;
    }
    select.replaceChildren();

    var all = document.createElement('option');
    all.value = '';
    all.textContent = allLabel;
    select.appendChild(all);

    values.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });

    select.value = current && values.indexOf(current) !== -1 ? current : '';
  }

  function examMatchesFilters(exam, query) {
    if (query) {
      var matches =
        exam.name.toLowerCase().indexOf(query) !== -1 ||
        exam.url.toLowerCase().indexOf(query) !== -1;
      if (!matches) {
        return false;
      }
    }
    if (state.filterGroup && exam.group !== state.filterGroup) {
      return false;
    }
    if (state.filterTag && exam.tags.indexOf(state.filterTag) === -1) {
      return false;
    }
    return true;
  }

  function renderExams(options) {
    var mode = typeof options === 'string' ? options : options && options.mode ? options.mode : 'none';
    var frag = document.createDocumentFragment();
    var query = state.searchQuery ? state.searchQuery.toLowerCase() : '';
    var visible = [];

    for (var i = 0; i < state.exams.length; i += 1) {
      var exam = state.exams[i];
      if (!examMatchesFilters(exam, query)) {
        continue;
      }
      visible.push(exam);
      frag.appendChild(createExamCard(exam));
    }

    dom.examGrid.replaceChildren(frag);
    applyCardEntrance(mode);

    var total = state.exams.length;
    var custom = 0;

    for (var j = 0; j < state.exams.length; j += 1) {
      if (!state.exams[j].builtin) {
        custom += 1;
      }
    }

    var hasFilter = Boolean(query || state.filterGroup || state.filterTag);

    if (dom.examCount) {
      dom.examCount.textContent = hasFilter
        ? '显示 ' + visible.length + ' / ' + total + ' 个考试'
        : '共 ' + total + ' 个考试';
    }

    if (dom.btnClearExamSearch) {
      dom.btnClearExamSearch.hidden = !query;
    }

    if (dom.examSortHint) {
      dom.examSortHint.hidden = !(state.examSort === 'custom' && custom > 1 && !hasFilter);
    }

    if (dom.examGrid) {
      dom.examGrid.classList.toggle('is-list', state.examView === 'list');
    }

    var showEmpty = hasFilter ? visible.length === 0 : custom === 0;
    if (dom.emptyState) {
      dom.emptyState.hidden = !showEmpty;
    }

    if (dom.emptyTitle && dom.emptyDesc) {
      if (hasFilter && visible.length === 0) {
        dom.emptyTitle.textContent = '没有匹配的考试';
        dom.emptyDesc.textContent = '请调整搜索关键词、分组或标签筛选后重试。';
      } else if (total === 0) {
        dom.emptyTitle.textContent = '暂时没有考试数据';
        dom.emptyDesc.textContent = '请点击「新建考试」添加，或稍后重新打开应用。';
      } else {
        dom.emptyTitle.textContent = '还没有自定义考试';
        dom.emptyDesc.textContent = '点击右上角「新建考试」添加考试网页。';
      }
    }
  }

  function applyCardEntrance(mode) {
    if (!dom.examGrid || prefersReducedMotion()) {
      return;
    }
    if (mode === 'search' || mode === 'drop' || mode === 'none') {
      return;
    }

    var cards = dom.examGrid.children;
    var count = cards.length;
    // 控制同时动画节点数，避免一次刷新对大量卡片做动画
    if (!count || count > 17) {
      return;
    }
    // 视图切换时网格容器本身也在动画，保留节点预算
    if (mode === 'view' && count > 16) {
      return;
    }

    var stagger = count <= 12;
    for (var i = 0; i < count; i += 1) {
      var card = cards[i];
      card.classList.add('card-enter');
      if (stagger && i < 8) {
        card.style.animationDelay = i * 20 + 'ms';
      }
    }
  }

  function createExamCard(exam) {
    var card = document.createElement('article');
    card.className = exam.builtin ? 'exam-card is-builtin' : 'exam-card';
    card.dataset.id = exam.id;

    var hasFilter = Boolean(state.searchQuery || state.filterGroup || state.filterTag);
    if (!exam.builtin && state.examSort === 'custom' && !hasFilter) {
      card.draggable = true;
      card.classList.add('is-draggable');
    }
    if (exam.favorite) {
      card.classList.add('is-favorite');
    }

    var main = document.createElement('div');
    main.className = 'card-main';

    main.appendChild(createExamIcon(exam));

    var text = document.createElement('div');
    text.className = 'exam-text';

    var nameRow = document.createElement('h3');
    nameRow.className = 'exam-name';

    var nameText = document.createElement('span');
    nameText.className = 'exam-name-text';
    nameText.textContent = exam.name;
    nameText.title = exam.name;
    nameRow.appendChild(nameText);

    if (exam.builtin) {
      var badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '内置';
      nameRow.appendChild(badge);
    }

    text.appendChild(nameRow);

    var url = document.createElement('p');
    url.className = 'exam-url';
    url.textContent = exam.url || '未设置地址';
    if (exam.url) {
      url.title = exam.url;
    }
    text.appendChild(url);

    if (exam.timeWindow) {
      var windowBadge = document.createElement('p');
      windowBadge.className = 'exam-window-badge' + (exam.timeWindow.mode === 'strict' ? ' is-strict' : '');
      windowBadge.dataset.mode = exam.timeWindow.mode;
      windowBadge.textContent =
        (exam.timeWindow.mode === 'strict' ? '严格时间窗' : '建议时间窗') +
        '：' + formatExamWindowRange(exam.timeWindow);
      windowBadge.title =
        '时间窗口：' + windowModeLabel(exam.timeWindow.mode) + '（' +
        exam.timeWindow.start + ' 至 ' + exam.timeWindow.end + '）';
      text.appendChild(windowBadge);
    }

    if (exam.group || exam.tags.length > 0) {
      var tagsBox = document.createElement('div');
      tagsBox.className = 'exam-tags';

      if (exam.group) {
        var groupChip = document.createElement('span');
        groupChip.className = 'tag-chip is-group';
        groupChip.textContent = exam.group;
        groupChip.title = '分组：' + exam.group;
        tagsBox.appendChild(groupChip);
      }

      exam.tags.forEach(function (tag) {
        var chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = tag;
        chip.title = '标签：' + tag;
        tagsBox.appendChild(chip);
      });

      text.appendChild(tagsBox);
    }

    if (exam.notes) {
      var note = document.createElement('p');
      note.className = 'exam-note';
      note.textContent = '考前须知：' + exam.notes;
      note.title = exam.notes;
      text.appendChild(note);
    }

    main.appendChild(text);

    if (!exam.builtin) {
      var actions = document.createElement('div');
      actions.className = 'card-actions';

      var favoriteBtn = createIconButton(
        (exam.favorite ? '取消收藏 ' : '收藏置顶 ') + exam.name,
        exam.favorite ? '取消收藏' : '收藏并置顶',
        'favorite',
        iconStar(exam.favorite)
      );
      favoriteBtn.setAttribute('aria-pressed', exam.favorite ? 'true' : 'false');
      if (exam.favorite) {
        favoriteBtn.classList.add('is-favorite');
      }

      var shortcutBtn = createIconButton(
        '创建桌面快捷方式 ' + exam.name,
        '创建桌面快捷方式',
        'shortcut',
        iconShortcut()
      );
      var exportBtn = createIconButton('导出 ' + exam.name, '导出', 'export', iconDownload());
      var editBtn = createIconButton('编辑 ' + exam.name, '编辑', 'edit', iconPencil());
      var deleteBtn = createIconButton('删除 ' + exam.name, '删除', 'delete', iconTrash());
      deleteBtn.classList.add('is-danger');

      actions.appendChild(favoriteBtn);
      actions.appendChild(shortcutBtn);
      actions.appendChild(exportBtn);
      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);
      main.appendChild(actions);
    }

    card.appendChild(main);

    var foot = document.createElement('div');
    foot.className = 'card-foot';

    var enterBtn = document.createElement('button');
    enterBtn.type = 'button';
    enterBtn.className = 'btn btn-primary btn-enter';
    enterBtn.dataset.action = 'enter';
    enterBtn.setAttribute('aria-label', '进入考试 ' + exam.name);
    enterBtn.title = '进入考试';
    enterBtn.appendChild(iconArrowRight());

    var enterLabel = document.createElement('span');
    enterLabel.className = 'btn-label';
    enterLabel.textContent = '进入考试';
    enterBtn.appendChild(enterLabel);

    foot.appendChild(enterBtn);
    card.appendChild(foot);

    return card;
  }

  function createIconButton(label, title, action, svg) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'icon-btn';
    btn.dataset.action = action;
    btn.setAttribute('aria-label', label);
    btn.title = title;
    btn.appendChild(svg);
    return btn;
  }

  function createExamIcon(exam) {
    var box = document.createElement('div');
    box.className = 'exam-icon';

    var src = '';

    if (exam.builtin) {
      src = BRAND_ICON_SRC;
    } else if (exam.icon && /^https?:\/\//i.test(exam.icon)) {
      src = exam.icon;
    }

    if (!src) {
      box.appendChild(iconScreen());
      return box;
    }

    var img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.width = 26;
    img.height = 26;

    img.addEventListener(
      'error',
      function () {
        img.remove();
        box.replaceChildren(iconScreen());
      },
      { once: true }
    );

    img.src = src;
    box.appendChild(img);

    return box;
  }

  function loadBrandIcon() {
    var box = dom.brandIcon;
    if (!box) {
      return;
    }

    var img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.width = 24;
    img.height = 24;

    img.addEventListener(
      'load',
      function () {
        box.replaceChildren(img);
      },
      { once: true }
    );

    img.addEventListener(
      'error',
      function () {
        img.remove();
      },
      { once: true }
    );

    img.src = BRAND_ICON_SRC;
  }

  function showFatal() {
    if (dom.fatalBanner) {
      dom.fatalBanner.hidden = false;
    }

    if (dom.fatalText) {
      dom.fatalText.textContent = '无法连接应用主进程，请重新启动应用后重试。';
    }

    [
      dom.btnCreateExam,
      dom.btnImportExam,
      dom.btnImportBatch,
      dom.btnOpenAuditLogs,
      dom.btnOpenRuntimeLogs,
      dom.btnExportDiagnostics,
      dom.btnGenerateDiagnosticBundle,
      dom.btnAbout,
      dom.btnCheckUpdate
    ].forEach(function (btn) {
      if (btn) {
        btn.disabled = true;
      }
    });
  }

  /* =========================================================
     SVG 图标（全部本地内联绘制）
     ========================================================= */

  function createSvg() {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  }

  function addPath(svg, d) {
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return path;
  }

  function addRect(svg, x, y, width, height, radius) {
    var rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', String(y));
    rect.setAttribute('width', String(width));
    rect.setAttribute('height', String(height));
    rect.setAttribute('rx', String(radius));
    svg.appendChild(rect);
    return rect;
  }

  function iconScreen() {
    var svg = createSvg();
    addRect(svg, 2.6, 4, 18.8, 13, 2.4);
    addPath(svg, 'M9 10.6l2.1 2.1 4.4-4.4');
    addPath(svg, 'M8.6 20.8h6.8');
    addPath(svg, 'M12 17.4v3.4');
    return svg;
  }

  function iconPencil() {
    var svg = createSvg();
    addPath(svg, 'M16.6 3.6a2.6 2.6 0 0 1 3.8 3.8L7.4 20.4 3 21.6l1.2-4.4L16.6 3.6z');
    addPath(svg, 'M14.6 5.6l3.8 3.8');
    return svg;
  }

  function iconTrash() {
    var svg = createSvg();
    addPath(svg, 'M4 6.6h16');
    addPath(svg, 'M9.2 6.6V5.2c0-.7.56-1.2 1.24-1.2h3.12c.68 0 1.24.5 1.24 1.2v1.4');
    addPath(svg, 'M6.4 6.6l.76 12.3c.05.75.68 1.34 1.44 1.34h6.8c.76 0 1.39-.59 1.44-1.34L17.6 6.6');
    addPath(svg, 'M10.2 10.6v5.8');
    addPath(svg, 'M13.8 10.6v5.8');
    return svg;
  }

  function iconArrowRight() {
    var svg = createSvg();
    svg.setAttribute('stroke-width', '2');
    addPath(svg, 'M5 12h14');
    addPath(svg, 'M13 5.5l6.5 6.5-6.5 6.5');
    return svg;
  }

  function iconDownload() {
    var svg = createSvg();
    addPath(svg, 'M12 4.4v10.4');
    addPath(svg, 'M7.6 10.4L12 14.8l4.4-4.4');
    addPath(svg, 'M4.8 19.4h14.4');
    return svg;
  }

  function iconUpload() {
    var svg = createSvg();
    addPath(svg, 'M12 15.4V5');
    addPath(svg, 'M7.6 9.4L12 5l4.4 4.4');
    addPath(svg, 'M4.8 19.4h14.4');
    return svg;
  }

  function iconStar(filled) {
    var svg = createSvg();
    addPath(svg, 'M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z');
    if (filled) {
      svg.setAttribute('fill', 'currentColor');
    }
    return svg;
  }

  function iconShortcut() {
    var svg = createSvg();
    addPath(svg, 'M13.4 4.6h6v6');
    addPath(svg, 'M19.4 4.6l-8 8');
    addPath(svg, 'M10 6.4H6.2a1.6 1.6 0 0 0-1.6 1.6v9.8a1.6 1.6 0 0 0 1.6 1.6H16a1.6 1.6 0 0 0 1.6-1.6V14');
    return svg;
  }

  /* =========================================================
     主题
     ========================================================= */

  function resolveThemeAppearance(theme) {
    if (theme === 'dark') {
      return 'dark';
    }
    if (theme === 'light') {
      return 'light';
    }
    if (state.systemAppearance === 'dark' || state.systemAppearance === 'light') {
      return state.systemAppearance;
    }
    return systemDarkQuery && systemDarkQuery.matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : theme === 'system' ? 'system' : 'light';

    var resolved = resolveThemeAppearance(state.theme);
    var root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.style.colorScheme = resolved;

    [dom.themeLight, dom.themeDark, dom.themeSystem].forEach(function (btn) {
      if (!btn) {
        return;
      }
      var active = btn.dataset.themeValue === state.theme;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function themeAnnouncement(theme) {
    if (theme === 'dark') {
      return '已切换为深色外观';
    }
    if (theme === 'system') {
      return '已切换为跟随系统外观';
    }
    return '已切换为浅色外观';
  }

  function changeTheme(next) {
    var target = next === 'dark' ? 'dark' : next === 'system' ? 'system' : 'light';

    if (state.themeBusy || target === state.theme) {
      return;
    }

    var previous = state.theme;
    state.themeBusy = true;
    state.systemAppearance = null;
    applyTheme(target);

    if (!api || typeof api.setTheme !== 'function') {
      state.themeBusy = false;
      return;
    }

    Promise.resolve()
      .then(function () {
        return api.setTheme(target);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error('set-theme-failed');
        }
        if (res && (res.theme === 'light' || res.theme === 'dark' || res.theme === 'system') && res.theme !== target) {
          applyTheme(res.theme);
        }
        announce(themeAnnouncement(target));
      })
      .catch(function () {
        applyTheme(previous);
        toast('主题切换失败，已恢复原外观', 'error');
      })
      .then(function () {
        state.themeBusy = false;
      });
  }

  /* =========================================================
     关闭窗口行为
     ========================================================= */

  function applyCloseBehavior(value) {
    state.closeBehavior = value === 'quit' ? 'quit' : 'tray';

    [dom.closeTray, dom.closeQuit].forEach(function (btn) {
      if (!btn) {
        return;
      }
      var active = btn.dataset.closeValue === state.closeBehavior;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function changeCloseBehavior(next) {
    var target = next === 'quit' ? 'quit' : 'tray';

    if (state.closeBusy || target === state.closeBehavior) {
      return;
    }

    var previous = state.closeBehavior;
    state.closeBusy = true;
    applyCloseBehavior(target);

    if (!api || typeof api.setCloseBehavior !== 'function') {
      state.closeBusy = false;
      return;
    }

    Promise.resolve()
      .then(function () {
        return api.setCloseBehavior(target);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error('set-close-behavior-failed');
        }
        if (res && (res.closeBehavior === 'tray' || res.closeBehavior === 'quit') && res.closeBehavior !== target) {
          applyCloseBehavior(res.closeBehavior);
        }
        announce(target === 'quit' ? '关闭窗口时直接退出应用' : '关闭窗口时最小化到托盘');
      })
      .catch(function () {
        applyCloseBehavior(previous);
        toast('关闭行为设置失败，已恢复原设置', 'error');
      })
      .then(function () {
        state.closeBusy = false;
      });
  }

  /* =========================================================
     个性化设置项
     ========================================================= */

  var NOTIFICATION_CONTROLS = {
    hideToTray: 'toggleNotifyHide',
    examExit: 'toggleNotifyExamExit',
    updateDoneSound: 'toggleSoundUpdateDone',
    examExitSound: 'toggleExamExitSound',
    silent: 'toggleNotifySilent'
  };

  function applyAccentColor(color) {
    state.accentColor = color === 'green' || color === 'purple' ? color : 'blue';
    document.documentElement.setAttribute('data-accent', state.accentColor);
    setSegmentedActive(
      [dom.accentBlue, dom.accentGreen, dom.accentPurple],
      'accentValue',
      state.accentColor
    );
  }

  function changeAccentColor(raw) {
    persistPreference(
      {
        key: 'accentColor',
        busyKey: 'accentBusy',
        api: 'setAccentColor',
        resultKey: 'accentColor',
        normalize: function (value) {
          return value === 'green' || value === 'purple' ? value : 'blue';
        },
        apply: applyAccentColor,
        announce: function (value) {
          if (value === 'green') {
            return '强调色已切换为绿色';
          }
          if (value === 'purple') {
            return '强调色已切换为紫色';
          }
          return '强调色已切换为蓝色';
        },
        error: '强调色设置失败，已恢复原设置'
      },
      raw
    );
  }

  function applyCompactMode(value) {
    state.compactMode = value === true;
    document.documentElement.setAttribute('data-density', state.compactMode ? 'compact' : 'normal');
    if (dom.toggleCompactMode) {
      dom.toggleCompactMode.checked = state.compactMode;
    }
  }

  function applyHighContrast(value) {
    state.highContrast = value === true;
    document.documentElement.setAttribute('data-contrast', state.highContrast ? 'high' : 'normal');
    if (dom.toggleHighContrast) {
      dom.toggleHighContrast.checked = state.highContrast;
    }
  }

  function applyStartMaximized(value) {
    state.startMaximized = value === true;
    if (dom.toggleStartMaximized) {
      dom.toggleStartMaximized.checked = state.startMaximized;
    }
  }

  function applySkipExamConfirm(value) {
    state.skipExamConfirm = value === true;
    if (dom.toggleSkipExamConfirm) {
      dom.toggleSkipExamConfirm.checked = state.skipExamConfirm;
    }
  }

  function applyExitExamAction(action) {
    state.exitExamAction = action === 'home' ? 'home' : 'hide';
    setSegmentedActive([dom.exitHide, dom.exitHome], 'exitValue', state.exitExamAction);
  }

  function applyAutoDownloadUpdate(value) {
    state.autoDownloadUpdate = value === true;
    if (dom.toggleAutoDownloadUpdate) {
      dom.toggleAutoDownloadUpdate.checked = state.autoDownloadUpdate;
    }
  }

  function applyAutoInstallOnQuit(value) {
    state.autoInstallOnQuit = value === true;
    if (dom.toggleAutoInstallOnQuit) {
      dom.toggleAutoInstallOnQuit.checked = state.autoInstallOnQuit;
    }
  }

  function applyPatrolEnabled(value) {
    state.patrolEnabled = value !== false;
    if (dom.togglePatrolEnabled) {
      dom.togglePatrolEnabled.checked = state.patrolEnabled;
    }
  }

  function applyKeyboardLockEnabled(value) {
    state.keyboardLockEnabled = value !== false;
    if (dom.toggleKeyboardLockEnabled) {
      dom.toggleKeyboardLockEnabled.checked = state.keyboardLockEnabled;
    }
  }

  function applyAutoBackup(value) {
    state.autoBackup = value !== false;
    if (dom.toggleAutoBackup) {
      dom.toggleAutoBackup.checked = state.autoBackup;
    }
  }

  function applyBackupLimit(limit) {
    var num = Number(limit);
    state.backupLimit = num === 5 || num === 20 ? num : 10;
    setSegmentedActive(
      [dom.backupLimit5, dom.backupLimit10, dom.backupLimit20],
      'backupLimitValue',
      state.backupLimit
    );
  }

  function setSegmentedActive(buttons, dataKey, value) {
    buttons.forEach(function (btn) {
      if (!btn) {
        return;
      }
      var active = String(btn.dataset[dataKey]) === String(value);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyUiScale(scale) {
    state.uiScale = scale === 110 || scale === 125 ? scale : 100;
    setSegmentedActive([dom.scale100, dom.scale110, dom.scale125], 'scaleValue', state.uiScale);
  }

  function applyUpdateCheckMode(mode) {
    state.updateCheckMode = mode === 'notify' || mode === 'manual' ? mode : 'auto';
    setSegmentedActive(
      [dom.updateCheckAuto, dom.updateCheckNotify, dom.updateCheckManual],
      'updateCheckValue',
      state.updateCheckMode
    );
  }

  function applyTrayAction(action) {
    state.trayAction = action === 'openSettings' || action === 'none' ? action : 'openApp';
    setSegmentedActive(
      [dom.trayOpenApp, dom.trayOpenSettings, dom.trayNone],
      'trayValue',
      state.trayAction
    );
  }

  function applyExamSort(sort) {
    state.examSort = sort === 'recent' || sort === 'name' ? sort : 'custom';
    setSegmentedActive(
      [dom.sortCustom, dom.sortRecent, dom.sortName],
      'sortValue',
      state.examSort
    );
  }

  function applyExamView(view, silent) {
    var next = view === 'list' ? 'list' : 'grid';
    var grid = dom.examGrid;
    var wasList = grid ? grid.classList.contains('is-list') : state.examView === 'list';
    state.examView = next;
    setSegmentedActive([dom.viewGrid, dom.viewList], 'viewValue', state.examView);
    if (grid) {
      grid.classList.toggle('is-list', state.examView === 'list');
    }
    if (wasList !== (next === 'list') && !silent && state.bootstrapped) {
      animateGridView();
      renderExams('view');
    }
  }

  function animateGridView() {
    if (!dom.examGrid || prefersReducedMotion()) {
      return;
    }
    if (dom.viewHome && dom.viewHome.hidden) {
      state.pendingGridViewAnim = true;
      return;
    }
    dom.examGrid.classList.remove('is-view-anim');
    // 仅在切换列表/网格时重启动画，不在输入过程中触发
    void dom.examGrid.offsetWidth;
    dom.examGrid.classList.add('is-view-anim');
    if (gridViewAnimTimer) {
      window.clearTimeout(gridViewAnimTimer);
    }
    gridViewAnimTimer = window.setTimeout(function () {
      gridViewAnimTimer = 0;
      if (dom.examGrid) {
        dom.examGrid.classList.remove('is-view-anim');
      }
    }, 240);
  }

  function applyRememberWindow(value) {
    state.rememberWindow = value !== false;
    if (dom.toggleRememberWindow) {
      dom.toggleRememberWindow.checked = state.rememberWindow;
    }
  }

  function applyLaunchOnBoot(value) {
    state.launchOnBoot = value === true;
    if (dom.toggleLaunchOnBoot) {
      dom.toggleLaunchOnBoot.checked = state.launchOnBoot;
    }
  }

  function applyStartMinimized(value) {
    state.startMinimized = value === true;
    if (dom.toggleStartMinimized) {
      dom.toggleStartMinimized.checked = state.startMinimized;
    }
  }

  function applyNotificationToggle(key, value) {
    var domKey = NOTIFICATION_CONTROLS[key];
    var input = domKey ? dom[domKey] : null;
    if (input) {
      input.checked = value === true;
    }
  }

  function applyNotifications(notifications) {
    var source = notifications && typeof notifications === 'object' ? notifications : {};
    state.notifications = {
      hideToTray: source.hideToTray !== false,
      examExit: source.examExit !== false,
      updateDoneSound: source.updateDoneSound === true,
      examExitSound: source.examExitSound === true,
      silent: source.silent === true
    };
    Object.keys(NOTIFICATION_CONTROLS).forEach(function (key) {
      applyNotificationToggle(key, state.notifications[key]);
    });
  }

  // 统一保存逻辑：先乐观更新界面，失败时回退并提示
  function persistPreference(config, nextRaw) {
    var next = config.normalize(nextRaw);
    if (state[config.busyKey] || next === state[config.key]) {
      return;
    }

    var previous = state[config.key];
    state[config.busyKey] = true;
    state[config.key] = next;
    config.apply(next);

    var finish = function () {
      state[config.busyKey] = false;
    };

    if (!api || typeof api[config.api] !== 'function') {
      finish();
      return;
    }

    Promise.resolve()
      .then(function () {
        return api[config.api](next);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error('save-failed');
        }
        if (res && config.resultKey && res[config.resultKey] !== undefined) {
          var effective = config.normalize(res[config.resultKey]);
          if (effective !== state[config.key]) {
            state[config.key] = effective;
            config.apply(effective);
          }
        }
        if (config.announce) {
          announce(typeof config.announce === 'function' ? config.announce(next) : config.announce);
        }
        if (config.after) {
          config.after();
        }
      })
      .catch(function () {
        state[config.key] = previous;
        config.apply(previous);
        toast(config.error, 'error');
        if (config.after) {
          config.after();
        }
      })
      .then(finish);
  }

  function changeUiScale(raw) {
    persistPreference(
      {
        key: 'uiScale',
        busyKey: 'scaleBusy',
        api: 'setUiScale',
        resultKey: 'uiScale',
        normalize: function (value) {
          var num = Number(value);
          return num === 110 || num === 125 ? num : 100;
        },
        apply: applyUiScale,
        announce: function (value) {
          return '界面缩放已调整为 ' + value + '%';
        },
        error: '界面缩放设置失败，已恢复原设置'
      },
      raw
    );
  }

  function changeUpdateCheckMode(mode) {
    persistPreference(
      {
        key: 'updateCheckMode',
        busyKey: 'updateCheckBusy',
        api: 'setUpdateCheckMode',
        resultKey: 'updateCheckMode',
        normalize: function (value) {
          return value === 'notify' || value === 'manual' ? value : 'auto';
        },
        apply: applyUpdateCheckMode,
        announce: function (value) {
          if (value === 'notify') {
            return '启动时自动检测更新，仅发送通知';
          }
          if (value === 'manual') {
            return '已关闭启动自动检测，仅手动检测';
          }
          return '启动时自动检测更新并弹窗提示';
        },
        error: '更新检测方式设置失败，已恢复原设置'
      },
      mode
    );
  }

  function changeTrayAction(action) {
    persistPreference(
      {
        key: 'trayAction',
        busyKey: 'trayBusy',
        api: 'setTrayAction',
        resultKey: 'trayAction',
        normalize: function (value) {
          return value === 'openSettings' || value === 'none' ? value : 'openApp';
        },
        apply: applyTrayAction,
        announce: function (value) {
          if (value === 'openSettings') {
            return '托盘点击将打开设置';
          }
          if (value === 'none') {
            return '托盘点击不执行动作';
          }
          return '托盘点击将打开主界面';
        },
        error: '托盘交互设置失败，已恢复原设置'
      },
      action
    );
  }

  function changeExamSort(sort) {
    persistPreference(
      {
        key: 'examSort',
        busyKey: 'examSortBusy',
        api: 'setExamSort',
        resultKey: 'examSort',
        normalize: function (value) {
          return value === 'recent' || value === 'name' ? value : 'custom';
        },
        apply: applyExamSort,
        announce: function (value) {
          if (value === 'recent') {
            return '考试列表已按最近使用排序';
          }
          if (value === 'name') {
            return '考试列表已按名称排序';
          }
          return '考试列表已切换为自定义顺序';
        },
        error: '排序方式设置失败，已恢复原设置',
        after: function () {
          refreshState({ animateList: true });
        }
      },
      sort
    );
  }

  function changeExamView(view) {
    persistPreference(
      {
        key: 'examView',
        busyKey: 'examViewBusy',
        api: 'setExamView',
        resultKey: 'examView',
        normalize: function (value) {
          return value === 'list' ? 'list' : 'grid';
        },
        apply: applyExamView,
        announce: function (value) {
          return value === 'list' ? '考试列表已切换为列表视图' : '考试列表已切换为网格视图';
        },
        error: '列表视图设置失败，已恢复原设置'
      },
      view
    );
  }

  function changeRememberWindow(value) {
    persistPreference(
      {
        key: 'rememberWindow',
        busyKey: 'rememberWindowBusy',
        api: 'setRememberWindow',
        resultKey: 'rememberWindow',
        normalize: function (raw) {
          return raw === true;
        },
        apply: applyRememberWindow,
        announce: function (next) {
          return next ? '已开启窗口位置与上次页面记忆' : '已关闭窗口位置与上次页面记忆';
        },
        error: '窗口记忆设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeLaunchOnBoot(value) {
    persistPreference(
      {
        key: 'launchOnBoot',
        busyKey: 'launchOnBootBusy',
        api: 'setLaunchOnBoot',
        resultKey: 'launchOnBoot',
        normalize: function (raw) {
          return raw === true;
        },
        apply: applyLaunchOnBoot,
        announce: function (next) {
          return next ? '已开启开机自启动' : '已关闭开机自启动';
        },
        error: '开机自启动设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeStartMinimized(value) {
    persistPreference(
      {
        key: 'startMinimized',
        busyKey: 'startMinimizedBusy',
        api: 'setStartMinimized',
        resultKey: 'startMinimized',
        normalize: function (raw) {
          return raw === true;
        },
        apply: applyStartMinimized,
        announce: function (next) {
          return next ? '启动后将最小化到托盘' : '启动后将显示主界面';
        },
        error: '启动方式设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeBooleanPreference(options, value) {
    persistPreference(
      {
        key: options.key,
        busyKey: options.busyKey,
        api: options.api,
        resultKey: options.resultKey,
        normalize: function (raw) {
          return raw === true;
        },
        apply: options.apply,
        announce: function (next) {
          return next ? options.on : options.off;
        },
        error: options.error
      },
      value
    );
  }

  function changeCompactMode(value) {
    changeBooleanPreference(
      {
        key: 'compactMode',
        busyKey: 'compactModeBusy',
        api: 'setCompactMode',
        resultKey: 'compactMode',
        apply: applyCompactMode,
        on: '已开启紧凑布局',
        off: '已关闭紧凑布局',
        error: '紧凑布局设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeHighContrast(value) {
    changeBooleanPreference(
      {
        key: 'highContrast',
        busyKey: 'highContrastBusy',
        api: 'setHighContrast',
        resultKey: 'highContrast',
        apply: applyHighContrast,
        on: '已开启高对比度',
        off: '已关闭高对比度',
        error: '高对比度设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeStartMaximized(value) {
    changeBooleanPreference(
      {
        key: 'startMaximized',
        busyKey: 'startMaximizedBusy',
        api: 'setStartMaximized',
        resultKey: 'startMaximized',
        apply: applyStartMaximized,
        on: '已开启启动时最大化',
        off: '已关闭启动时最大化',
        error: '启动最大化设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeSkipExamConfirm(value) {
    changeBooleanPreference(
      {
        key: 'skipExamConfirm',
        busyKey: 'skipExamConfirmBusy',
        api: 'setSkipExamConfirm',
        resultKey: 'skipExamConfirm',
        apply: applySkipExamConfirm,
        on: '已开启跳过进入考试确认弹窗',
        off: '已关闭跳过进入考试确认弹窗',
        error: '考试确认设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeAutoDownloadUpdate(value) {
    changeBooleanPreference(
      {
        key: 'autoDownloadUpdate',
        busyKey: 'autoDownloadUpdateBusy',
        api: 'setAutoDownloadUpdate',
        resultKey: 'autoDownloadUpdate',
        apply: applyAutoDownloadUpdate,
        on: '已开启发现更新后自动下载',
        off: '已关闭发现更新后自动下载',
        error: '自动下载更新设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeAutoInstallOnQuit(value) {
    changeBooleanPreference(
      {
        key: 'autoInstallOnQuit',
        busyKey: 'autoInstallOnQuitBusy',
        api: 'setAutoInstallOnQuit',
        resultKey: 'autoInstallOnQuit',
        apply: applyAutoInstallOnQuit,
        on: '已开启退出应用时自动安装已下载更新',
        off: '已关闭退出应用时自动安装更新',
        error: '退出时自动安装设置失败，已恢复原设置'
      },
      value
    );
  }

  function changePatrolEnabled(value) {
    persistPreference(
      {
        key: 'patrolEnabled',
        busyKey: 'patrolBusy',
        api: 'setPatrolEnabled',
        resultKey: 'patrolEnabled',
        normalize: function (raw) {
          return raw !== false;
        },
        apply: applyPatrolEnabled,
        announce: function (next) {
          return next ? '已开启全局全屏置顶巡检' : '已关闭全局全屏置顶巡检，请确保已开启共享屏幕等监考措施';
        },
        error: '全屏置顶巡检设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeKeyboardLockEnabled(value) {
    persistPreference(
      {
        key: 'keyboardLockEnabled',
        busyKey: 'keyboardLockBusy',
        api: 'setKeyboardLockEnabled',
        resultKey: 'keyboardLockEnabled',
        normalize: function (raw) {
          return raw !== false;
        },
        apply: applyKeyboardLockEnabled,
        announce: function (next) {
          return next ? '已开启全局键盘锁定' : '已关闭全局键盘锁定，请确保已开启共享屏幕等监考措施';
        },
        error: '键盘锁定设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeAutoBackup(value) {
    changeBooleanPreference(
      {
        key: 'autoBackup',
        busyKey: 'autoBackupBusy',
        api: 'setAutoBackup',
        resultKey: 'autoBackup',
        apply: applyAutoBackup,
        on: '已开启自动备份',
        off: '已关闭自动备份',
        error: '自动备份设置失败，已恢复原设置'
      },
      value
    );
  }

  function changeExitExamAction(raw) {
    persistPreference(
      {
        key: 'exitExamAction',
        busyKey: 'exitExamBusy',
        api: 'setExitExamAction',
        resultKey: 'exitExamAction',
        normalize: function (value) {
          return value === 'home' ? 'home' : 'hide';
        },
        apply: applyExitExamAction,
        announce: function (value) {
          return value === 'home' ? '退出考试后将显示主界面' : '退出考试后将隐藏到托盘';
        },
        error: '退出考试行为设置失败，已恢复原设置'
      },
      raw
    );
  }

  function changeBackupLimit(raw) {
    persistPreference(
      {
        key: 'backupLimit',
        busyKey: 'backupLimitBusy',
        api: 'setBackupLimit',
        resultKey: 'backupLimit',
        normalize: function (value) {
          var num = Number(value);
          return num === 5 || num === 20 ? num : 10;
        },
        apply: applyBackupLimit,
        announce: function (value) {
          return '备份保留数量已调整为 ' + value + ' 份';
        },
        error: '备份保留数量设置失败，已恢复原设置'
      },
      raw
    );
  }

  function changeNotification(key, value) {
    if (!NOTIFICATION_CONTROLS[key]) {
      return;
    }
    if (state.notificationBusy[key]) {
      return;
    }

    var next = value === true;
    var previous = state.notifications[key] === true;
    if (next === previous) {
      return;
    }

    state.notificationBusy[key] = true;
    state.notifications[key] = next;
    applyNotificationToggle(key, next);

    var finish = function () {
      state.notificationBusy[key] = false;
    };

    if (!api || typeof api.setNotification !== 'function') {
      finish();
      return;
    }

    Promise.resolve()
      .then(function () {
        return api.setNotification(key, next);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error('save-failed');
        }
        var effective = res && res.notifications && typeof res.notifications[key] === 'boolean'
          ? res.notifications[key]
          : next;
        state.notifications[key] = effective;
        applyNotificationToggle(key, effective);
        announce('通知设置已更新');
      })
      .catch(function () {
        state.notifications[key] = previous;
        applyNotificationToggle(key, previous);
        toast('通知设置失败，已恢复原设置', 'error');
      })
      .then(finish);
  }

  function bindSegmented(container, selector, handler) {
    if (!container) {
      return;
    }
    container.addEventListener('click', function (event) {
      var btn = closestElement(event.target, selector);
      if (!btn) {
        return;
      }
      handler(btn);
    });
  }

  function bindSwitch(input, handler) {
    if (!input) {
      return;
    }
    input.addEventListener('change', function () {
      handler(input.checked === true);
    });
  }

  /* =========================================================
     防作弊设置提醒与单场策略
     ========================================================= */

  var SECURITY_WARNING_DETAIL =
    '严禁作弊！严禁任何形式的作弊行为。关闭或修改防作弊保护会降低考试环境的防护能力，请务必确保已开启共享屏幕、现场监考等保障措施，并仅用于确有必要的场景。';

  function openSecurityModal(options) {
    var config = options && typeof options === 'object' ? options : {};
    state.securityPending = config;

    if (dom.securityTitle) {
      dom.securityTitle.textContent = config.title || '防作弊设置提醒';
    }
    if (dom.securityMessage) {
      dom.securityMessage.textContent = config.message || '确认修改防作弊设置？';
    }
    if (dom.securityDetail) {
      dom.securityDetail.textContent = config.detail || SECURITY_WARNING_DETAIL;
    }
    if (dom.btnSecurityOk) {
      dom.btnSecurityOk.disabled = false;
      dom.btnSecurityOk.textContent = '确认修改';
    }

    showModal(dom.securityModal, dom.btnSecurityCancel);
  }

  function closeSecurityModal(confirmed) {
    var pending = state.securityPending;
    state.securityPending = null;
    hideModal(dom.securityModal);

    if (confirmed && pending && typeof pending.onConfirm === 'function') {
      pending.onConfirm();
    } else if (!confirmed && pending && typeof pending.onCancel === 'function') {
      pending.onCancel();
    }
  }

  function confirmSecurityModal() {
    if (!state.securityPending) {
      hideModal(dom.securityModal);
      return;
    }
    closeSecurityModal(true);
  }

  function changeSecurityGlobal(kind, next) {
    var isPatrol = kind === 'patrol';
    var current = isPatrol ? state.patrolEnabled : state.keyboardLockEnabled;
    var target = next === true;
    if (target === current) {
      return;
    }

    var label = isPatrol ? '全屏置顶巡检' : '键盘锁定';
    openSecurityModal({
      message: '确认' + (target ? '开启' : '关闭') + '全局「' + label + '」？',
      onConfirm: function () {
        if (isPatrol) {
          changePatrolEnabled(target);
        } else {
          changeKeyboardLockEnabled(target);
        }
      }
    });
  }

  var POLICY_VALUE_LABELS = {
    inherit: '跟随全局',
    on: '开启',
    off: '关闭'
  };

  function policyToValue(policy) {
    if (policy === 'on') {
      return true;
    }
    if (policy === 'off') {
      return false;
    }
    return null;
  }

  function policyFromValue(value) {
    if (value === true) {
      return 'on';
    }
    if (value === false) {
      return 'off';
    }
    return 'inherit';
  }

  function updateFormPolicyUI() {
    setSegmentedActive(
      [dom.patrolPolicyInherit, dom.patrolPolicyOn, dom.patrolPolicyOff],
      'policyValue',
      state.form.patrolPolicy
    );
    setSegmentedActive(
      [dom.keyboardPolicyInherit, dom.keyboardPolicyOn, dom.keyboardPolicyOff],
      'policyValue',
      state.form.keyboardPolicy
    );
  }

  function requestFormPolicyChange(kind, next) {
    if (next !== 'inherit' && next !== 'on' && next !== 'off') {
      return;
    }
    var key = kind === 'patrol' ? 'patrolPolicy' : 'keyboardPolicy';
    if (state.form[key] === next) {
      return;
    }

    var label = kind === 'patrol' ? '全屏置顶巡检' : '键盘锁定';
    var action = POLICY_VALUE_LABELS[next];
    openSecurityModal({
      message: '确认将本场考试的「' + label + '」设置为「' + action + '」？',
      onConfirm: function () {
        state.form[key] = next;
        updateFormPolicyUI();
        announce('本场考试' + label + '已设置为' + action);
      }
    });
  }

  /* =========================================================
     连通性检测、批量导入与筛选
     ========================================================= */

  function setUrlCheckResult(message, kind) {
    if (!dom.urlCheckResult) {
      return;
    }
    if (!message) {
      dom.urlCheckResult.textContent = '';
      dom.urlCheckResult.hidden = true;
      delete dom.urlCheckResult.dataset.kind;
      return;
    }
    dom.urlCheckResult.textContent = message;
    dom.urlCheckResult.dataset.kind = kind || 'error';
    dom.urlCheckResult.hidden = false;
  }

  function applyCheckUrlBusy() {
    if (!dom.btnCheckUrl) {
      return;
    }
    var busy = state.form.checkingUrl;
    dom.btnCheckUrl.disabled = busy || state.form.submitting;
    dom.btnCheckUrl.textContent = busy ? '检测中…' : '检测连通性';
  }

  function handleCheckUrl() {
    if (state.form.checkingUrl) {
      return;
    }
    var raw = dom.fieldUrl ? dom.fieldUrl.value.trim() : '';
    var error = checkHttpUrl(raw, true);
    if (error) {
      setFieldError(dom.fieldUrl, dom.errorUrl, error);
      setUrlCheckResult(error, 'error');
      if (dom.fieldUrl) {
        dom.fieldUrl.focus();
      }
      return;
    }
    if (!api || typeof api.checkUrl !== 'function') {
      setUrlCheckResult('操作失败，请重试', 'error');
      return;
    }

    clearFieldError(dom.fieldUrl);
    var seq = state.form.urlCheckSeq + 1;
    state.form.urlCheckSeq = seq;
    state.form.checkingUrl = true;
    applyCheckUrlBusy();
    setUrlCheckResult('正在检测网址连通性…', 'info');

    Promise.resolve()
      .then(function () {
        return api.checkUrl(raw);
      })
      .then(function (res) {
        if (seq !== state.form.urlCheckSeq) {
          return;
        }
        if (res && res.ok) {
          setUrlCheckResult(res.message || '网址可访问', 'success');
        } else {
          var message = res && (res.message || res.error);
          setUrlCheckResult(message || '无法访问该网址，请检查网址与网络连接', 'error');
        }
      })
      .catch(function () {
        if (seq !== state.form.urlCheckSeq) {
          return;
        }
        setUrlCheckResult('检测连通性失败，请稍后重试', 'error');
      })
      .then(function () {
        if (seq !== state.form.urlCheckSeq) {
          return;
        }
        state.form.checkingUrl = false;
        applyCheckUrlBusy();
      });
  }

  function handleImportBatch() {
    if (state.importingBatch) {
      return;
    }
    if (!api || typeof api.importExamsCsv !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.importingBatch = true;
    var label = dom.btnImportBatch ? dom.btnImportBatch.querySelector('span') : null;
    if (dom.btnImportBatch) {
      dom.btnImportBatch.disabled = true;
    }
    if (label) {
      label.textContent = '正在导入…';
    }

    Promise.resolve()
      .then(function () {
        return api.importExamsCsv();
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          var imported = Number(res.imported) || 0;
          var skipped = Number(res.skipped) || 0;
          var message = '已批量导入 ' + imported + ' 个考试';
          if (skipped > 0) {
            message += '，跳过 ' + skipped + ' 条';
          }
          return refreshState().then(function () {
            toast(message, 'success');
            announce(message);
          });
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('批量导入失败，请重试', 'error');
      })
      .then(function () {
        state.importingBatch = false;
        if (dom.btnImportBatch) {
          dom.btnImportBatch.disabled = false;
        }
        if (label) {
          label.textContent = '批量导入';
        }
      });
  }

  function handleFilterChange() {
    state.filterGroup = dom.filterGroup ? dom.filterGroup.value : '';
    state.filterTag = dom.filterTag ? dom.filterTag.value : '';
    renderExams('filter');
  }

  /* =========================================================
     收藏、快捷方式、操作日志与诊断
     ========================================================= */

  function findExamById(id) {
    for (var i = 0; i < state.exams.length; i += 1) {
      if (state.exams[i].id === id) {
        return state.exams[i];
      }
    }
    return null;
  }

  function findExamCard(id) {
    if (!dom.examGrid) {
      return null;
    }
    for (var i = 0; i < dom.examGrid.children.length; i += 1) {
      if (dom.examGrid.children[i].dataset.id === id) {
        return dom.examGrid.children[i];
      }
    }
    return null;
  }

  function updateFavoriteCard(card, exam) {
    if (!card || !exam) {
      return;
    }
    var favorite = exam.favorite === true;
    card.classList.toggle('is-favorite', favorite);

    var btn = card.querySelector('[data-action="favorite"]');
    if (!btn) {
      return;
    }
    btn.disabled = false;
    btn.classList.toggle('is-favorite', favorite);
    btn.setAttribute('aria-pressed', favorite ? 'true' : 'false');
    btn.setAttribute('aria-label', (favorite ? '取消收藏 ' : '收藏置顶 ') + exam.name);
    btn.title = favorite ? '取消收藏' : '收藏并置顶';
    btn.replaceChildren(iconStar(favorite));
  }

  function suppressCardMotion() {
    if (!dom.examGrid) {
      return;
    }
    // 局部更新（收藏重排）不触发任何卡片过渡或入场动画
    for (var i = 0; i < dom.examGrid.children.length; i += 1) {
      var card = dom.examGrid.children[i];
      if (card.classList.contains('card-enter')) {
        card.classList.remove('card-enter');
        card.style.animationDelay = '';
      }
    }
    dom.examGrid.classList.add('is-local-update');
    if (localUpdateTimer) {
      window.clearTimeout(localUpdateTimer);
    }
    localUpdateTimer = window.setTimeout(function () {
      localUpdateTimer = 0;
      if (dom.examGrid) {
        dom.examGrid.classList.remove('is-local-update');
      }
    }, 90);
  }

  function reorderExamCards() {
    if (!dom.examGrid) {
      return;
    }
    var query = state.searchQuery ? state.searchQuery.toLowerCase() : '';
    var desired = [];
    for (var i = 0; i < state.exams.length; i += 1) {
      if (examMatchesFilters(state.exams[i], query)) {
        desired.push(state.exams[i].id);
      }
    }

    var nodes = Object.create(null);
    var children = dom.examGrid.children;
    for (var j = 0; j < children.length; j += 1) {
      nodes[children[j].dataset.id] = children[j];
    }
    if (desired.length !== children.length) {
      renderExams('none');
      return;
    }
    for (var k = 0; k < desired.length; k += 1) {
      if (!nodes[desired[k]]) {
        renderExams('none');
        return;
      }
    }

    for (var m = 0; m < desired.length; m += 1) {
      var node = nodes[desired[m]];
      if (dom.examGrid.children[m] !== node) {
        if (node.classList.contains('card-enter')) {
          node.classList.remove('card-enter');
          node.style.animationDelay = '';
        }
        dom.examGrid.insertBefore(node, dom.examGrid.children[m] || null);
      }
    }
  }

  function applyFavoriteLocally(id, favorite) {
    var exam = findExamById(id);
    if (!exam) {
      refreshState();
      return;
    }
    exam.favorite = favorite === true;

    var builtins = [];
    var custom = [];
    state.exams.forEach(function (item) {
      if (item.builtin) {
        builtins.push(item);
      } else {
        custom.push(item);
      }
    });
    state.exams = builtins.concat(sortCustomExamsForState(custom));

    suppressCardMotion();
    var card = findExamCard(id);
    if (card) {
      updateFavoriteCard(card, exam);
    }
    reorderExamCards();
  }

  function handleToggleFavorite(id, btn) {
    if (state.favoriteBusyId) {
      return;
    }
    var exam = findExamById(id);
    if (!exam || exam.builtin) {
      return;
    }
    if (!api || typeof api.setExamFavorite !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    var next = !exam.favorite;
    state.favoriteBusyId = id;
    if (btn) {
      btn.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.setExamFavorite(id, next);
      })
      .then(function (res) {
        if (res && res.ok) {
          applyFavoriteLocally(id, next);
          var message = next ? '已收藏并置顶' : '已取消收藏';
          toast(message, 'success');
          announce(message);
          return;
        }
        toast(pickError(res), 'error');
        if (btn) {
          btn.disabled = false;
        }
      })
      .catch(function () {
        toast('收藏设置失败，请重试', 'error');
        if (btn) {
          btn.disabled = false;
        }
      })
      .then(function () {
        state.favoriteBusyId = null;
        if (btn) {
          btn.disabled = false;
        }
      });
  }

  function handleCreateShortcut(id, btn) {
    if (state.shortcutId) {
      return;
    }
    if (!api || typeof api.createExamShortcut !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.shortcutId = id;
    if (btn) {
      btn.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.createExamShortcut(id);
      })
      .then(function (res) {
        if (res && res.ok) {
          toast('已创建桌面快捷方式', 'success');
          announce('已创建桌面快捷方式');
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('创建桌面快捷方式失败，请重试', 'error');
      })
      .then(function () {
        state.shortcutId = null;
        if (btn) {
          btn.disabled = false;
        }
      });
  }

  var AUDIT_EVENT_LABELS = {
    'app-start': '启动应用',
    'exam-start': '进入考试',
    'exam-exit': '退出考试',
    'exam-emergency-exit-requested': '请求组织者应急退出',
    'exam-emergency-exit': '组织者应急退出',
    'session-reopen': '重开考试会话',
    'session-expired': '重开会话已过期',
    'preflight-check': '考前自检',
    'preflight-blocked': '自检阻断进入考试',
    'exam-crash': '考试页面异常',
    'exam-crash-recovered': '自动恢复考试页面',
    'exam-load-failed': '页面加载失败',
    'exam-reload-retry': '重试加载',
    'exam-create': '新建考试',
    'exam-update': '编辑考试',
    'exam-delete': '删除考试',
    'exam-favorite': '收藏考试',
    'exam-unfavorite': '取消收藏',
    'exam-export': '导出考试',
    'exam-import': '导入考试',
    'exam-bulk-import': '批量导入考试',
    'exam-shortcut': '创建桌面快捷方式',
    'profile-export': '导出方案',
    'profile-import': '导入方案',
    'exam-package-export': '导出考试包',
    'exam-package-import': '导入考试包',
    'exam-window-blocked': '时间窗口阻止进入',
    'settings-reset': '恢复默认设置',
    'backup-restore': '恢复备份',
    'url-check': '检测网址连通性',
    'security-global-change': '修改全局防作弊设置',
    'security-exam-change': '修改单场防作弊策略',
    'update-check': '检测更新',
    'update-auto-install-on-quit': '退出时自动安装更新',
    'diagnostics-export': '导出诊断信息',
    'diagnostic-bundle-export': '生成诊断包',
    'practice-check': '设备彩排自检',
    'practice-start': '开始设备彩排',
    'practice-end': '结束设备彩排',
    'practice-recover': '恢复未正常结束的设备彩排',
    'practice-data-clear': '清除彩排数据',
    'practice-load-failed': '彩排页面加载失败',
    'practice-reload-retry': '重试加载彩排页面',
    'practice-crash': '彩排页面异常',
    'practice-crash-recovered': '自动恢复彩排页面',
    'home-crash': '主界面异常退出',
    'app-abnormal-exit': '上次运行异常退出'
  };

  function auditEventLabel(event) {
    if (typeof event !== 'string' || !event) {
      return '未知操作';
    }
    return AUDIT_EVENT_LABELS[event] || event;
  }

  function formatAuditTime(ms) {
    var value = Number(ms);
    if (!isFinite(value) || value <= 0) {
      return '未知时间';
    }
    var date = new Date(value);
    if (!isFinite(date.getTime())) {
      return '未知时间';
    }
    try {
      return date.toLocaleString('zh-CN', { hour12: false });
    } catch (err) {
      return date.toISOString();
    }
  }

  function formatAuditDetail(detail) {
    if (!detail || typeof detail !== 'object') {
      return '';
    }
    var keys = Object.keys(detail);
    if (!keys.length) {
      return '';
    }
    try {
      return JSON.stringify(detail);
    } catch (err) {
      return '';
    }
  }

  function applyListEntrance(container, selector) {
    if (!container || prefersReducedMotion()) {
      return;
    }
    var items = container.querySelectorAll(selector);
    var limit = Math.min(items.length, 10);
    for (var i = 0; i < limit; i += 1) {
      items[i].classList.add('is-list-enter');
      items[i].style.animationDelay = i * 15 + 'ms';
    }
  }

  function renderAuditList(list) {
    state.auditList = Array.isArray(list) ? list : [];
    if (!dom.auditList) {
      return;
    }
    dom.auditList.replaceChildren();
    var frag = document.createDocumentFragment();

    state.auditList.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') {
        return;
      }
      var item = document.createElement('div');
      item.className = 'audit-item';

      var head = document.createElement('div');
      head.className = 'audit-head';

      var event = document.createElement('span');
      event.className = 'audit-event';
      event.textContent = auditEventLabel(entry.event);

      var time = document.createElement('span');
      time.className = 'audit-time';
      time.textContent = formatAuditTime(entry.time);

      head.appendChild(event);
      head.appendChild(time);
      item.appendChild(head);

      var detailText = formatAuditDetail(entry.detail);
      if (detailText) {
        var detail = document.createElement('div');
        detail.className = 'audit-detail';
        detail.textContent = detailText;
        item.appendChild(detail);
      }

      frag.appendChild(item);
    });

    dom.auditList.appendChild(frag);
    applyListEntrance(dom.auditList, '.audit-item');
    dom.auditList.hidden = state.auditList.length === 0;
    if (dom.auditEmpty) {
      dom.auditEmpty.hidden = state.auditList.length > 0;
    }
  }

  function openAuditModal() {
    if (!dom.auditModal) {
      return;
    }
    showModal(dom.auditModal, dom.btnAuditClose);
    if (dom.auditList) {
      dom.auditList.replaceChildren();
      dom.auditList.hidden = false;
    }
    if (dom.auditEmpty) {
      dom.auditEmpty.hidden = true;
    }
    if (!api || typeof api.listAuditLogs !== 'function') {
      renderAuditList([]);
      return;
    }

    state.auditLoading = true;
    Promise.resolve()
      .then(function () {
        return api.listAuditLogs(200);
      })
      .then(function (list) {
        if (dom.auditModal && !dom.auditModal.hidden) {
          renderAuditList(list);
        }
      })
      .catch(function () {
        if (dom.auditModal && !dom.auditModal.hidden) {
          renderAuditList([]);
          toast('读取操作日志失败，请重试', 'error');
        }
      })
      .then(function () {
        state.auditLoading = false;
      });
  }

  function closeAuditModal() {
    hideModal(dom.auditModal);
  }

  /* =========================================================
     更新与启动日志
     ========================================================= */

  var RUNTIME_LOG_EVENT_LABELS = {
    'app-start': '启动应用',
    'app-ready': '主界面就绪',
    'startup-cli': '应用启动参数',
    'startup-failed': '启动失败',
    'check-skipped': '跳过更新检查',
    'check-blocked': '更新检查被跳过',
    'check-failed': '检查更新失败',
    'check-latest': '已是最新版本',
    'check-available': '发现新版本',
    'download-start': '开始下载更新',
    'download-retry': '重试下载更新',
    'download-done': '更新下载完成',
    'download-cancelled': '取消下载更新',
    'download-failed': '更新下载失败',
    'download-aborted': '下载前复核未发现更新',
    'install-on-quit-armed': '退出时自动安装已就绪',
    'install-later': '稍后安装更新',
    'install-start': '开始安装更新',
    'install-skipped': '未执行安装',
    'install-failed': '安装更新失败',
    'install-timeout': '安装启动超时'
  };

  var RUNTIME_LOG_LEVEL_LABELS = {
    info: '信息',
    success: '成功',
    warn: '警告',
    error: '失败'
  };

  function runtimeLogEventLabel(event) {
    if (typeof event !== 'string' || !event) {
      return '未知记录';
    }
    return RUNTIME_LOG_EVENT_LABELS[event] || event;
  }

  function runtimeLogCategoryLabel(category) {
    return category === 'startup' ? '启动' : '更新';
  }

  function renderRuntimeLogs() {
    if (!dom.runtimeLogList) {
      return;
    }

    var category = state.runtimeLogCategory;
    var list = state.runtimeLogs.filter(function (entry) {
      if (!entry || typeof entry !== 'object') {
        return false;
      }
      return !category || entry.category === category;
    });

    dom.runtimeLogList.replaceChildren();
    var frag = document.createDocumentFragment();

    list.forEach(function (entry) {
      var item = document.createElement('div');
      item.className = 'audit-item runtime-log-item';
      item.dataset.level = entry.level || 'info';
      item.dataset.category = entry.category || 'update';

      var head = document.createElement('div');
      head.className = 'audit-head';

      var event = document.createElement('span');
      event.className = 'audit-event';
      event.textContent = runtimeLogEventLabel(entry.event);

      var meta = document.createElement('span');
      meta.className = 'runtime-log-meta';

      var categoryChip = document.createElement('span');
      categoryChip.className = entry.category === 'startup' ? 'tag-chip' : 'tag-chip is-group';
      categoryChip.textContent = runtimeLogCategoryLabel(entry.category);
      meta.appendChild(categoryChip);

      var levelChip = document.createElement('span');
      levelChip.className = 'runtime-log-level';
      levelChip.dataset.level = entry.level || 'info';
      levelChip.textContent = RUNTIME_LOG_LEVEL_LABELS[entry.level] || '信息';
      meta.appendChild(levelChip);

      var time = document.createElement('span');
      time.className = 'audit-time';
      time.textContent = formatAuditTime(entry.time);
      meta.appendChild(time);

      head.appendChild(event);
      head.appendChild(meta);
      item.appendChild(head);

      if (entry.message) {
        var message = document.createElement('p');
        message.className = 'runtime-log-message';
        message.textContent = entry.message;
        item.appendChild(message);
      }

      var detailText = formatAuditDetail(entry.detail);
      if (detailText) {
        var detail = document.createElement('div');
        detail.className = 'audit-detail';
        detail.textContent = detailText;
        item.appendChild(detail);
      }

      frag.appendChild(item);
    });

    dom.runtimeLogList.appendChild(frag);
    applyListEntrance(dom.runtimeLogList, '.audit-item');
    dom.runtimeLogList.hidden = list.length === 0;
    if (dom.runtimeLogEmpty) {
      dom.runtimeLogEmpty.hidden = list.length > 0;
      dom.runtimeLogEmpty.textContent = state.runtimeLogs.length
        ? '该类别暂无日志'
        : '暂无日志';
    }
  }

  function loadRuntimeLogs() {
    if (!api || typeof api.listRuntimeLogs !== 'function') {
      state.runtimeLogs = [];
      renderRuntimeLogs();
      return Promise.resolve();
    }

    state.runtimeLogLoading = true;
    return Promise.resolve()
      .then(function () {
        return api.listRuntimeLogs(200);
      })
      .then(function (list) {
        state.runtimeLogs = Array.isArray(list) ? list : [];
        if (dom.runtimeLogModal && !dom.runtimeLogModal.hidden) {
          renderRuntimeLogs();
        }
      })
      .catch(function () {
        state.runtimeLogs = [];
        if (dom.runtimeLogModal && !dom.runtimeLogModal.hidden) {
          renderRuntimeLogs();
          toast('读取更新与启动日志失败，请重试', 'error');
        }
      })
      .then(function () {
        state.runtimeLogLoading = false;
      });
  }

  function openRuntimeLogModal() {
    if (!dom.runtimeLogModal) {
      return;
    }
    showModal(dom.runtimeLogModal, dom.btnRuntimeLogClose);
    if (dom.runtimeLogList) {
      dom.runtimeLogList.replaceChildren();
      dom.runtimeLogList.hidden = false;
    }
    if (dom.runtimeLogEmpty) {
      dom.runtimeLogEmpty.hidden = true;
    }
    setRuntimeLogCategory('');
    loadRuntimeLogs();
  }

  function closeRuntimeLogModal() {
    hideModal(dom.runtimeLogModal);
  }

  function setRuntimeLogCategory(category) {
    state.runtimeLogCategory = category === 'update' || category === 'startup' ? category : '';
    setSegmentedActive(
      [dom.runtimeLogAll, dom.runtimeLogUpdate, dom.runtimeLogStartup],
      'logCategory',
      state.runtimeLogCategory
    );
    renderRuntimeLogs();
  }

  function handleExportDiagnostics() {
    if (state.diagnosticsBusy) {
      return;
    }
    if (!api || typeof api.exportDiagnostics !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.diagnosticsBusy = true;
    if (dom.btnExportDiagnostics) {
      dom.btnExportDiagnostics.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.exportDiagnostics();
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          toast('已导出诊断信息', 'success');
          announce('已导出诊断信息');
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('导出诊断信息失败，请重试', 'error');
      })
      .then(function () {
        state.diagnosticsBusy = false;
        if (dom.btnExportDiagnostics) {
          dom.btnExportDiagnostics.disabled = false;
        }
      });
  }

  /* =========================================================
     搜索、备份与配置方案
     ========================================================= */

  function handleExamSearch() {
    state.searchQuery = dom.examSearch ? dom.examSearch.value.trim() : '';
    renderExams('search');
  }

  function clearExamSearch() {
    if (dom.examSearch) {
      dom.examSearch.value = '';
      dom.examSearch.focus();
    }
    state.searchQuery = '';
    renderExams('search');
  }

  function handleSettingsSearch() {
    var now = Date.now();
    var continuous = lastSettingsSearchAt > 0 && now - lastSettingsSearchAt < 260;
    lastSettingsSearchAt = now;
    state.settingsQuery = dom.settingsSearch
      ? dom.settingsSearch.value.trim().toLowerCase()
      : '';
    setSettingsQuickReveal(continuous);
    applySettingsSearch();
  }

  function setSettingsQuickReveal(quick) {
    if (!dom.viewSettings) {
      return;
    }
    if (settingsQuickTimer) {
      window.clearTimeout(settingsQuickTimer);
      settingsQuickTimer = 0;
    }
    if (!quick) {
      dom.viewSettings.classList.remove('is-quick-reveal');
      return;
    }
    dom.viewSettings.classList.add('is-quick-reveal');
    settingsQuickTimer = window.setTimeout(function () {
      settingsQuickTimer = 0;
      if (dom.viewSettings) {
        dom.viewSettings.classList.remove('is-quick-reveal');
      }
    }, 180);
  }

  function scheduleSettingsRevealCleanup() {
    if (settingsRevealTimer) {
      window.clearTimeout(settingsRevealTimer);
    }
    settingsRevealTimer = window.setTimeout(function () {
      settingsRevealTimer = 0;
      if (!dom.viewSettings) {
        return;
      }
      var nodes = dom.viewSettings.querySelectorAll('.is-reveal');
      Array.prototype.forEach.call(nodes, function (node) {
        node.classList.remove('is-reveal');
      });
    }, 230);
  }

  function applySettingsSearch() {
    if (!dom.viewSettings) {
      return;
    }
    var query = state.settingsQuery;
    var groups = dom.viewSettings.querySelectorAll('.settings-group');
    var visible = 0;
    var revealNodes = [];

    Array.prototype.forEach.call(groups, function (group) {
      var wasGroupHidden = group.hidden;
      var cards = group.querySelectorAll('.setting-card');
      var groupVisible = 0;
      var cardReveals = [];

      Array.prototype.forEach.call(cards, function (card) {
        var wasHidden = card.hidden;
        var match = !query || card.textContent.toLowerCase().indexOf(query) !== -1;
        if (match) {
          card.hidden = false;
          groupVisible += 1;
          if (wasHidden) {
            cardReveals.push(card);
          }
        } else {
          card.hidden = true;
          card.classList.remove('is-reveal');
        }
      });

      var groupHidden = groupVisible === 0;
      group.hidden = groupHidden;
      if (groupHidden) {
        group.classList.remove('is-reveal');
        Array.prototype.forEach.call(cardReveals, function (card) {
          card.classList.remove('is-reveal');
        });
      } else if (wasGroupHidden) {
        Array.prototype.forEach.call(cards, function (card) {
          card.classList.remove('is-reveal');
        });
        revealNodes.push(group);
      } else {
        Array.prototype.forEach.call(cardReveals, function (card) {
          revealNodes.push(card);
        });
      }
      visible += groupVisible;
    });

    if (dom.settingsEmpty) {
      dom.settingsEmpty.hidden = visible > 0;
    }

    if (!prefersReducedMotion() && revealNodes.length) {
      revealNodes.forEach(function (node) {
        node.classList.add('is-reveal');
      });
      scheduleSettingsRevealCleanup();
    } else if (prefersReducedMotion()) {
      revealNodes.forEach(function (node) {
        node.classList.remove('is-reveal');
      });
    }
  }

  function formatBackupTime(ms) {
    var date = new Date(Number(ms));
    if (!isFinite(date.getTime())) {
      return '未知时间';
    }
    try {
      return date.toLocaleString('zh-CN', { hour12: false });
    } catch (err) {
      return date.toISOString();
    }
  }

  function formatBackupSize(bytes) {
    var num = Number(bytes);
    if (!isFinite(num) || num < 0) {
      return '';
    }
    if (num >= 1024 * 1024) {
      return (num / 1024 / 1024).toFixed(1) + ' MB';
    }
    if (num >= 1024) {
      return Math.max(1, Math.round(num / 1024)) + ' KB';
    }
    return num + ' B';
  }

  function renderBackupList(list) {
    state.backupList = Array.isArray(list) ? list : [];
    if (!dom.backupList) {
      return;
    }
    dom.backupList.replaceChildren();
    var frag = document.createDocumentFragment();

    state.backupList.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'backup-item';

      var info = document.createElement('div');
      info.className = 'backup-info';

      var time = document.createElement('div');
      time.className = 'backup-time';
      time.textContent = formatBackupTime(item && item.mtime);

      var size = document.createElement('div');
      size.className = 'backup-size';
      size.textContent = '数据文件 · ' + formatBackupSize(item && item.size);

      info.appendChild(time);
      info.appendChild(size);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-sm';
      btn.textContent = '恢复';
      btn.addEventListener('click', function () {
        restoreBackupItem(item.name, btn);
      });

      row.appendChild(info);
      row.appendChild(btn);
      frag.appendChild(row);
    });

    dom.backupList.appendChild(frag);
    applyListEntrance(dom.backupList, '.backup-item');
    dom.backupList.hidden = state.backupList.length === 0;
    if (dom.backupEmpty) {
      dom.backupEmpty.hidden = state.backupList.length > 0;
    }
  }

  function loadBackupList() {
    if (!api || typeof api.listBackups !== 'function') {
      renderBackupList([]);
      return Promise.resolve();
    }
    return Promise.resolve()
      .then(function () {
        return api.listBackups();
      })
      .then(function (list) {
        renderBackupList(list);
      })
      .catch(function () {
        renderBackupList([]);
        toast('读取备份列表失败，请重试', 'error');
      });
  }

  function openBackupModal() {
    if (!dom.backupModal) {
      return;
    }
    showModal(dom.backupModal, dom.btnBackupClose);
    if (dom.backupList) {
      dom.backupList.hidden = false;
    }
    if (dom.backupEmpty) {
      dom.backupEmpty.hidden = true;
    }
    loadBackupList();
  }

  function closeBackupModal() {
    if (state.backupRestoring) {
      return;
    }
    hideModal(dom.backupModal);
  }

  function restoreBackupItem(name, btn) {
    if (state.backupRestoring) {
      return;
    }
    if (!api || typeof api.restoreBackup !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.backupRestoring = true;
    if (btn) {
      btn.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.restoreBackup(name);
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok === false) {
          toast(pickError(res), 'error');
          return;
        }
        state.backupRestoring = false;
        closeBackupModal();
        return refreshState().then(function () {
          toast('已恢复备份', 'success');
        });
      })
      .catch(function () {
        toast('恢复备份失败，请重试', 'error');
      })
      .then(function () {
        state.backupRestoring = false;
        if (btn) {
          btn.disabled = false;
        }
      });
  }

  function openResetModal() {
    showModal(dom.resetModal, dom.btnResetCancel);
  }

  function closeResetModal() {
    if (state.resetSubmitting) {
      return;
    }
    hideModal(dom.resetModal);
  }

  function confirmResetSettings() {
    if (state.resetSubmitting) {
      return;
    }
    if (!api || typeof api.resetSettings !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.resetSubmitting = true;
    if (dom.btnResetOk) {
      dom.btnResetOk.disabled = true;
      dom.btnResetOk.textContent = '恢复中…';
    }
    if (dom.btnResetCancel) {
      dom.btnResetCancel.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.resetSettings();
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error(pickError(res));
        }
        return refreshState().then(function () {
          hideModal(dom.resetModal);
          toast('已恢复默认设置', 'success');
        });
      })
      .catch(function () {
        toast('恢复默认设置失败，请重试', 'error');
      })
      .then(function () {
        state.resetSubmitting = false;
        if (dom.btnResetOk) {
          dom.btnResetOk.disabled = false;
          dom.btnResetOk.textContent = '恢复默认';
        }
        if (dom.btnResetCancel) {
          dom.btnResetCancel.disabled = false;
        }
      });
  }

  function handleExportProfile() {
    if (state.profileBusy) {
      return;
    }
    if (!api || typeof api.exportProfile !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.profileBusy = true;
    Promise.resolve()
      .then(function () {
        return api.exportProfile();
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          toast('已导出考试方案', 'info');
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      })
      .then(function () {
        state.profileBusy = false;
      });
  }

  function handleImportProfile() {
    if (state.profileBusy) {
      return;
    }
    if (!api || typeof api.importProfile !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.profileBusy = true;
    Promise.resolve()
      .then(function () {
        return api.importProfile();
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          return refreshState().then(function () {
            toast('已导入考试方案', 'success');
          });
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      })
      .then(function () {
        state.profileBusy = false;
      });
  }

  /* =========================================================
     视图切换
     ========================================================= */

  function switchView(view, focusTarget) {
    var target = view === 'settings' ? 'settings' : 'home';
    state.view = target;

    var isSettings = target === 'settings';

    if (dom.viewHome) {
      dom.viewHome.hidden = isSettings;
    }
    if (dom.viewSettings) {
      dom.viewSettings.hidden = !isSettings;
    }
    if (dom.btnSettings) {
      dom.btnSettings.setAttribute('aria-expanded', isSettings ? 'true' : 'false');
    }

    var container = isSettings ? dom.viewSettings : dom.viewHome;
    if (container) {
      container.scrollTop = 0;
    }

    if (isSettings) {
      playSettingsIntro();
    } else if (state.pendingGridViewAnim) {
      state.pendingGridViewAnim = false;
      animateGridView();
    }

    if (focusTarget) {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch (err) {
        focusTarget.focus();
      }
    }
  }

  function playSettingsIntro() {
    if (state.settingsIntroPlayed || !dom.viewSettings) {
      return;
    }
    state.settingsIntroPlayed = true;
    if (prefersReducedMotion()) {
      return;
    }
    var nodes = dom.viewSettings.querySelectorAll('.settings-head, .settings-group');
    Array.prototype.forEach.call(nodes, function (node) {
      node.classList.add('is-intro');
    });
    window.setTimeout(function () {
      Array.prototype.forEach.call(nodes, function (node) {
        node.classList.remove('is-intro');
      });
    }, 220);
  }

  function persistLastView(view) {
    if (state.lastView === view) {
      return;
    }
    state.lastView = view;
    if (!state.rememberWindow) {
      return;
    }
    if (!api || typeof api.setLastView !== 'function') {
      return;
    }
    Promise.resolve()
      .then(function () {
        return api.setLastView(view);
      })
      .catch(function () {
        /* 页面记忆保存失败不影响当前界面 */
      });
  }

  function openSettings(focusTarget) {
    switchView('settings', focusTarget);
    persistLastView('settings');
    announce('已切换到设置');
  }

  function openHome(focusTarget) {
    switchView('home', focusTarget);
    persistLastView('home');
    announce('已返回主界面');
  }

  function announce(text) {
    if (dom.liveRegion) {
      dom.liveRegion.textContent = text;
    }
  }

  /* =========================================================
     事件绑定
     ========================================================= */

  function bindEvents() {
    if (dom.btnSettings) {
      dom.btnSettings.addEventListener('click', function () {
        openSettings(dom.btnBack);
      });
    }

    if (dom.btnBack) {
      dom.btnBack.addEventListener('click', function () {
        openHome(dom.btnSettings);
      });
    }

    if (dom.btnCreateExam) {
      dom.btnCreateExam.addEventListener('click', function () {
        openForm('create', null);
      });
    }

    if (dom.btnImportExam) {
      dom.btnImportExam.addEventListener('click', handleImport);
    }

    if (dom.btnImportBatch) {
      dom.btnImportBatch.addEventListener('click', handleImportBatch);
    }

    if (dom.btnPreflight) {
      dom.btnPreflight.addEventListener('click', openPreflightModal);
    }
    if (dom.preflightModal) {
      dom.preflightModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'preflight') {
          closePreflightModal();
        }
      });
    }
    if (dom.btnPreflightClose) {
      dom.btnPreflightClose.addEventListener('click', closePreflightModal);
    }
    if (dom.btnPreflightCloseFoot) {
      dom.btnPreflightCloseFoot.addEventListener('click', closePreflightModal);
    }
    if (dom.btnRunPreflight) {
      dom.btnRunPreflight.addEventListener('click', runPreflight);
    }
    if (dom.btnPreflightEnter) {
      dom.btnPreflightEnter.addEventListener('click', enterFromPreflight);
    }
    if (dom.preflightExam) {
      dom.preflightExam.addEventListener('change', function () {
        state.preflightExamId = dom.preflightExam.value || '';
        resetPreflightView();
      });
    }

    if (dom.btnPractice) {
      dom.btnPractice.addEventListener('click', openPracticeModal);
    }
    if (dom.btnPracticeFromSettings) {
      dom.btnPracticeFromSettings.addEventListener('click', openPracticeModal);
    }
    if (dom.btnClearPracticeData) {
      dom.btnClearPracticeData.addEventListener('click', handleClearPracticeData);
    }
    if (dom.practiceModal) {
      dom.practiceModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'practice') {
          closePracticeModal();
        }
      });
    }
    if (dom.btnPracticeClose) {
      dom.btnPracticeClose.addEventListener('click', closePracticeModal);
    }
    if (dom.btnPracticeCloseFoot) {
      dom.btnPracticeCloseFoot.addEventListener('click', closePracticeModal);
    }
    if (dom.btnPracticeClearFoot) {
      dom.btnPracticeClearFoot.addEventListener('click', handleClearPracticeData);
    }
    if (dom.btnRunPracticeCheck) {
      dom.btnRunPracticeCheck.addEventListener('click', runPracticeCheck);
    }
    if (dom.btnPracticeStart) {
      dom.btnPracticeStart.addEventListener('click', startPracticeFromModal);
    }
    if (dom.practiceExam) {
      dom.practiceExam.addEventListener('change', function () {
        state.practiceExamId = dom.practiceExam.value || '';
        state.practiceTouched = true;
        resetPracticeView();
      });
    }
    if (dom.practiceSummaryModal) {
      dom.practiceSummaryModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'practice-summary') {
          closePracticeSummaryModal();
        }
      });
    }
    if (dom.btnPracticeSummaryClose) {
      dom.btnPracticeSummaryClose.addEventListener('click', closePracticeSummaryModal);
    }
    if (dom.btnPracticeSummaryDone) {
      dom.btnPracticeSummaryDone.addEventListener('click', closePracticeSummaryModal);
    }
    if (dom.btnPracticeSummaryDiagnostic) {
      dom.btnPracticeSummaryDiagnostic.addEventListener('click', handlePracticeSummaryDiagnostic);
    }

    if (dom.filterGroup) {
      dom.filterGroup.addEventListener('change', handleFilterChange);
    }

    if (dom.filterTag) {
      dom.filterTag.addEventListener('change', handleFilterChange);
    }

    if (dom.examGrid) {
      dom.examGrid.addEventListener('click', handleGridClick);
      dom.examGrid.addEventListener('dragstart', handleDragStart);
      dom.examGrid.addEventListener('dragover', handleDragOver);
      dom.examGrid.addEventListener('dragleave', handleDragLeave);
      dom.examGrid.addEventListener('drop', handleDrop);
      dom.examGrid.addEventListener('dragend', handleDragEnd);
      dom.examGrid.addEventListener('animationend', function (event) {
        if (event.target === dom.examGrid && event.animationName === 'grid-view-in') {
          dom.examGrid.classList.remove('is-view-anim');
          if (gridViewAnimTimer) {
            window.clearTimeout(gridViewAnimTimer);
            gridViewAnimTimer = 0;
          }
          return;
        }
        if (event.animationName !== 'card-in') {
          return;
        }
        var card = closestElement(event.target, '.exam-card.card-enter');
        if (card) {
          card.classList.remove('card-enter');
          card.style.animationDelay = '';
        }
      });
    }

    if (dom.segmented) {
      dom.segmented.addEventListener('click', function (event) {
        var btn = closestElement(event.target, '[data-theme-value]');
        if (!btn) {
          return;
        }
        changeTheme(btn.dataset.themeValue);
      });
    }

    if (dom.closeSegmented) {
      dom.closeSegmented.addEventListener('click', function (event) {
        var btn = closestElement(event.target, '[data-close-value]');
        if (!btn) {
          return;
        }
        changeCloseBehavior(btn.dataset.closeValue);
      });
    }

    bindSegmented(dom.scaleSegmented, '[data-scale-value]', function (btn) {
      changeUiScale(btn.dataset.scaleValue);
    });
    bindSegmented(dom.sortSegmented, '[data-sort-value]', function (btn) {
      changeExamSort(btn.dataset.sortValue);
    });
    bindSegmented(dom.viewSegmented, '[data-view-value]', function (btn) {
      changeExamView(btn.dataset.viewValue);
    });
    bindSegmented(dom.traySegmented, '[data-tray-value]', function (btn) {
      changeTrayAction(btn.dataset.trayValue);
    });
    bindSegmented(dom.updateCheckSegmented, '[data-update-check-value]', function (btn) {
      changeUpdateCheckMode(btn.dataset.updateCheckValue);
    });
    bindSegmented(dom.accentSegmented, '[data-accent-value]', function (btn) {
      changeAccentColor(btn.dataset.accentValue);
    });
    bindSegmented(dom.exitSegmented, '[data-exit-value]', function (btn) {
      changeExitExamAction(btn.dataset.exitValue);
    });
    bindSegmented(dom.backupLimitSegmented, '[data-backup-limit-value]', function (btn) {
      changeBackupLimit(btn.dataset.backupLimitValue);
    });

    bindSwitch(dom.toggleRememberWindow, changeRememberWindow);
    bindSwitch(dom.toggleStartMinimized, changeStartMinimized);
    bindSwitch(dom.toggleStartMaximized, changeStartMaximized);
    bindSwitch(dom.toggleLaunchOnBoot, changeLaunchOnBoot);
    bindSwitch(dom.toggleCompactMode, changeCompactMode);
    bindSwitch(dom.toggleHighContrast, changeHighContrast);
    bindSwitch(dom.toggleSkipExamConfirm, changeSkipExamConfirm);
    bindSwitch(dom.toggleAutoDownloadUpdate, changeAutoDownloadUpdate);
    bindSwitch(dom.toggleAutoInstallOnQuit, changeAutoInstallOnQuit);
    bindSwitch(dom.togglePatrolEnabled, function (checked) {
      if (dom.togglePatrolEnabled) {
        dom.togglePatrolEnabled.checked = state.patrolEnabled;
      }
      changeSecurityGlobal('patrol', checked);
    });
    bindSwitch(dom.toggleKeyboardLockEnabled, function (checked) {
      if (dom.toggleKeyboardLockEnabled) {
        dom.toggleKeyboardLockEnabled.checked = state.keyboardLockEnabled;
      }
      changeSecurityGlobal('keyboard', checked);
    });
    bindSwitch(dom.toggleAutoBackup, changeAutoBackup);
    bindSwitch(dom.toggleNotifyHide, function (checked) {
      changeNotification('hideToTray', checked);
    });
    bindSwitch(dom.toggleNotifyExamExit, function (checked) {
      changeNotification('examExit', checked);
    });
    bindSwitch(dom.toggleNotifySilent, function (checked) {
      changeNotification('silent', checked);
    });
    bindSwitch(dom.toggleExamExitSound, function (checked) {
      changeNotification('examExitSound', checked);
    });
    bindSwitch(dom.toggleSoundUpdateDone, function (checked) {
      changeNotification('updateDoneSound', checked);
    });

    if (dom.examSearch) {
      dom.examSearch.addEventListener('input', handleExamSearch);
    }
    if (dom.btnClearExamSearch) {
      dom.btnClearExamSearch.addEventListener('click', clearExamSearch);
    }
    if (dom.settingsSearch) {
      dom.settingsSearch.addEventListener('input', handleSettingsSearch);
    }

    if (dom.btnOpenBackups) {
      dom.btnOpenBackups.addEventListener('click', openBackupModal);
    }
    if (dom.btnBackupClose) {
      dom.btnBackupClose.addEventListener('click', closeBackupModal);
    }
    if (dom.backupModal) {
      dom.backupModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'backup') {
          closeBackupModal();
        }
      });
    }
    if (dom.btnExportProfile) {
      dom.btnExportProfile.addEventListener('click', handleExportProfile);
    }
    if (dom.btnImportProfile) {
      dom.btnImportProfile.addEventListener('click', handleImportProfile);
    }
    if (dom.btnExportExamPackage) {
      dom.btnExportExamPackage.addEventListener('click', openPackageExportModal);
    }
    if (dom.packageExportModal) {
      dom.packageExportModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'package-export') {
          closePackageExportModal();
        }
      });
    }
    if (dom.btnPackageExportCancel) {
      dom.btnPackageExportCancel.addEventListener('click', closePackageExportModal);
    }
    if (dom.btnPackageExportSubmit) {
      dom.btnPackageExportSubmit.addEventListener('click', handlePackageSubmit);
    }
    if (dom.btnPackageExportAbort) {
      dom.btnPackageExportAbort.addEventListener('click', handlePackageAbort);
    }
    if (dom.btnPackageExportRetry) {
      dom.btnPackageExportRetry.addEventListener('click', handlePackageRetry);
    }
    if (dom.btnPackageExportDone) {
      dom.btnPackageExportDone.addEventListener('click', closePackageExportModal);
    }
    if (dom.btnPackageExportSuccessClose) {
      dom.btnPackageExportSuccessClose.addEventListener('click', closePackageExportModal);
    }
    if (dom.packageDescription) {
      dom.packageDescription.addEventListener('input', handlePackageDescriptionInput);
    }
    if (dom.packageExamList) {
      dom.packageExamList.addEventListener('change', handlePackageExamToggle);
    }
    if (dom.packageWindowList) {
      dom.packageWindowList.addEventListener('input', handlePackageWindowInput);
      dom.packageWindowList.addEventListener('change', handlePackageWindowInput);
    }
    if (dom.btnOpenAuditLogs) {
      dom.btnOpenAuditLogs.addEventListener('click', openAuditModal);
    }
    if (dom.btnOpenRuntimeLogs) {
      dom.btnOpenRuntimeLogs.addEventListener('click', openRuntimeLogModal);
    }
    if (dom.btnRuntimeLogClose) {
      dom.btnRuntimeLogClose.addEventListener('click', closeRuntimeLogModal);
    }
    if (dom.runtimeLogModal) {
      dom.runtimeLogModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'runtime-log') {
          closeRuntimeLogModal();
        }
      });
    }
    bindSegmented(dom.runtimeLogFilter, '[data-log-category]', function (btn) {
      setRuntimeLogCategory(btn.dataset.logCategory);
    });
    if (dom.btnAuditClose) {
      dom.btnAuditClose.addEventListener('click', closeAuditModal);
    }
    if (dom.auditModal) {
      dom.auditModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'audit') {
          closeAuditModal();
        }
      });
    }
    if (dom.btnExportDiagnostics) {
      dom.btnExportDiagnostics.addEventListener('click', handleExportDiagnostics);
    }
    if (dom.btnGenerateDiagnosticBundle) {
      dom.btnGenerateDiagnosticBundle.addEventListener('click', handleOpenDiagnosticBundleEntry);
    }
    if (dom.btnDiagnosticNoticeGenerate) {
      dom.btnDiagnosticNoticeGenerate.addEventListener('click', function () {
        if (state.diagnosticBusy) {
          toast('已有诊断包任务正在进行，请稍候', 'info');
          return;
        }
        var trigger = state.diagnosticNotice && state.diagnosticNotice.trigger
          ? state.diagnosticNotice.trigger
          : 'settings';
        hideDiagnosticNotice();
        openDiagnosticBundleModal(trigger, '');
      });
    }
    if (dom.btnDiagnosticNoticeIgnore) {
      dom.btnDiagnosticNoticeIgnore.addEventListener('click', hideDiagnosticNotice);
    }
    if (dom.diagnosticBundleModal) {
      dom.diagnosticBundleModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'diagnostic-bundle') {
          closeDiagnosticBundleModal();
        }
      });
    }
    if (dom.btnDiagnosticCancel) {
      dom.btnDiagnosticCancel.addEventListener('click', closeDiagnosticBundleModal);
    }
    if (dom.btnDiagnosticSubmit) {
      dom.btnDiagnosticSubmit.addEventListener('click', handleDiagnosticSubmit);
    }
    if (dom.includeScreenshot) {
      dom.includeScreenshot.addEventListener('change', syncDiagnosticScreenshotState);
    }
    if (dom.btnDiagnosticRiskCancel) {
      dom.btnDiagnosticRiskCancel.addEventListener('click', cancelDiagnosticRiskConfirm);
    }
    if (dom.btnDiagnosticRiskConfirm) {
      dom.btnDiagnosticRiskConfirm.addEventListener('click', function () {
        startDiagnosticGeneration(true);
      });
    }
    if (dom.btnDiagnosticAbort) {
      dom.btnDiagnosticAbort.addEventListener('click', handleDiagnosticAbort);
    }
    if (dom.btnDiagnosticOpenFolder) {
      dom.btnDiagnosticOpenFolder.addEventListener('click', handleOpenDiagnosticFolder);
    }
    if (dom.btnDiagnosticSuccessClose) {
      dom.btnDiagnosticSuccessClose.addEventListener('click', closeDiagnosticBundleModal);
    }
    if (dom.btnDiagnosticFailureClose) {
      dom.btnDiagnosticFailureClose.addEventListener('click', closeDiagnosticBundleModal);
    }
    if (dom.btnDiagnosticFailureRetry) {
      dom.btnDiagnosticFailureRetry.addEventListener('click', handleDiagnosticFailureRetry);
    }
    if (dom.btnSecurityCancel) {
      dom.btnSecurityCancel.addEventListener('click', function () {
        closeSecurityModal(false);
      });
    }
    if (dom.btnSecurityOk) {
      dom.btnSecurityOk.addEventListener('click', confirmSecurityModal);
    }
    if (dom.securityModal) {
      dom.securityModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'security') {
          closeSecurityModal(false);
        }
      });
    }
    if (dom.btnResetSettings) {
      dom.btnResetSettings.addEventListener('click', openResetModal);
    }
    if (dom.btnResetCancel) {
      dom.btnResetCancel.addEventListener('click', closeResetModal);
    }
    if (dom.btnResetOk) {
      dom.btnResetOk.addEventListener('click', confirmResetSettings);
    }
    if (dom.resetModal) {
      dom.resetModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'reset') {
          closeResetModal();
        }
      });
    }

    if (dom.btnCheckUpdate) {
      dom.btnCheckUpdate.addEventListener('click', handleCheckUpdate);
    }

    if (dom.btnAbout) {
      dom.btnAbout.addEventListener('click', handleAbout);
    }

    if (dom.examForm) {
      dom.examForm.addEventListener('submit', handleFormSubmit);
    }

    if (dom.btnCheckUrl) {
      dom.btnCheckUrl.addEventListener('click', handleCheckUrl);
    }

    bindSegmented(dom.patrolPolicySegmented, '[data-policy-value]', function (btn) {
      requestFormPolicyChange('patrol', btn.dataset.policyValue);
    });
    bindSegmented(dom.keyboardPolicySegmented, '[data-policy-value]', function (btn) {
      requestFormPolicyChange('keyboard', btn.dataset.policyValue);
    });

    if (dom.btnFormCancel) {
      dom.btnFormCancel.addEventListener('click', closeForm);
    }

    if (dom.formModal) {
      dom.formModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'form') {
          closeForm();
        }
      });
    }

    if (dom.btnConfirmCancel) {
      dom.btnConfirmCancel.addEventListener('click', closeConfirm);
    }

    if (dom.btnConfirmOk) {
      dom.btnConfirmOk.addEventListener('click', confirmDelete);
    }

    if (dom.confirmModal) {
      dom.confirmModal.addEventListener('click', function (event) {
        var closer = closestElement(event.target, '[data-close]');
        if (closer && closer.dataset.close === 'confirm') {
          closeConfirm();
        }
      });
    }

    [dom.fieldName, dom.fieldUrl, dom.fieldIcon].forEach(function (input) {
      if (!input) {
        return;
      }
      input.addEventListener('input', function () {
        clearFieldError(input);
        if (input === dom.fieldUrl) {
          setUrlCheckResult('');
        }
      });
    });
  }

  function handleGridClick(event) {
    var btn = closestElement(event.target, '[data-action]');
    if (!btn) {
      return;
    }

    var card = btn.closest('.exam-card');
    var id = card ? card.dataset.id : '';
    if (!id) {
      return;
    }

    var action = btn.dataset.action;

    if (action === 'enter') {
      handleStartExam(id, btn);
    } else if (action === 'edit') {
      openForm('edit', id);
    } else if (action === 'delete') {
      openConfirmDelete(id);
    } else if (action === 'export') {
      handleExport(id);
    } else if (action === 'favorite') {
      handleToggleFavorite(id, btn);
    } else if (action === 'shortcut') {
      handleCreateShortcut(id, btn);
    }
  }

  function clearDropTargets() {
    if (!dom.examGrid) {
      return;
    }
    var nodes = dom.examGrid.querySelectorAll('.is-drop-target');
    Array.prototype.forEach.call(nodes, function (node) {
      node.classList.remove('is-drop-target');
    });
  }

  function dragBlockedByFilter() {
    return Boolean(state.searchQuery || state.filterGroup || state.filterTag);
  }

  function handleDragStart(event) {
    if (state.examSort !== 'custom' || dragBlockedByFilter()) {
      return;
    }
    var card = event.target && event.target.closest ? event.target.closest('.exam-card') : null;
    if (!card || !card.classList.contains('is-draggable')) {
      event.preventDefault();
      return;
    }
    state.draggingId = card.dataset.id;
    card.classList.add('is-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      try {
        event.dataTransfer.setData('text/plain', state.draggingId);
      } catch (err) {
        /* 某些环境不允许写入 dataTransfer，忽略 */
      }
    }
  }

  function handleDragOver(event) {
    if (!state.draggingId || state.examSort !== 'custom' || dragBlockedByFilter()) {
      return;
    }
    var card = closestElement(event.target, '.exam-card');
    if (!card || card.classList.contains('is-builtin') || card.dataset.id === state.draggingId) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    clearDropTargets();
    card.classList.add('is-drop-target');
  }

  function handleDragLeave(event) {
    var card = closestElement(event.target, '.exam-card');
    if (card) {
      card.classList.remove('is-drop-target');
    }
  }

  function handleDragEnd() {
    state.draggingId = null;
    clearDropTargets();
    if (!dom.examGrid) {
      return;
    }
    var nodes = dom.examGrid.querySelectorAll('.is-dragging');
    Array.prototype.forEach.call(nodes, function (node) {
      node.classList.remove('is-dragging');
    });
  }

  function saveExamOrder(ids) {
    if (!api || typeof api.setExamOrder !== 'function') {
      return;
    }
    Promise.resolve()
      .then(function () {
        return api.setExamOrder(ids);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          throw new Error('save-failed');
        }
        state.examOrder = res && Array.isArray(res.examOrder) ? res.examOrder.slice() : ids.slice();
        announce('已调整考试顺序');
      })
      .catch(function () {
        toast('调整考试顺序失败，已恢复原顺序', 'error');
        refreshState();
      });
  }

  function handleDrop(event) {
    if (!state.draggingId || state.examSort !== 'custom' || dragBlockedByFilter()) {
      return;
    }
    var card = closestElement(event.target, '.exam-card');
    if (!card || card.classList.contains('is-builtin')) {
      return;
    }
    event.preventDefault();

    var draggedId = state.draggingId;
    var targetId = card.dataset.id;
    state.draggingId = null;
    clearDropTargets();
    if (!draggedId || draggedId === targetId) {
      return;
    }

    var custom = state.exams.filter(function (exam) {
      return !exam.builtin;
    });
    var ids = custom
      .map(function (exam) {
        return exam.id;
      })
      .filter(function (id) {
        return id !== draggedId;
      });
    var index = ids.indexOf(targetId);
    if (index === -1) {
      return;
    }
    ids.splice(index, 0, draggedId);

    var byId = {};
    custom.forEach(function (exam) {
      byId[exam.id] = exam;
    });
    var builtin = state.exams.filter(function (exam) {
      return exam.builtin;
    });
    var reordered = ids
      .map(function (id) {
        return byId[id];
      })
      .filter(Boolean);

    state.examOrder = ids.slice();
    state.exams = builtin.concat(sortCustomExamsForState(reordered));
    renderExams('drop');
    saveExamOrder(ids);
  }

  function closestElement(node, selector) {
    if (!node || node.nodeType !== 1) {
      return null;
    }
    return node.closest(selector);
  }

  function handleGlobalKeydown(event) {
    var layer = activeModal();
    if (!layer) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      if (layer === dom.practiceSummaryModal) {
        closePracticeSummaryModal();
      } else if (layer === dom.practiceModal) {
        closePracticeModal();
      } else if (layer === dom.securityModal) {
        closeSecurityModal(false);
      } else if (layer === dom.preflightModal) {
        closePreflightModal();
      } else if (layer === dom.auditModal) {
        closeAuditModal();
      } else if (layer === dom.runtimeLogModal) {
        closeRuntimeLogModal();
      } else if (layer === dom.formModal) {
        closeForm();
      } else if (layer === dom.confirmModal) {
        closeConfirm();
      } else if (layer === dom.backupModal) {
        closeBackupModal();
      } else if (layer === dom.packageExportModal) {
        closePackageExportModal();
      } else if (layer === dom.diagnosticBundleModal) {
        handleDiagnosticEscape();
      } else {
        closeResetModal();
      }
      return;
    }

    if (event.key !== 'Tab') {
      return;
    }

    var nodes = Array.prototype.filter.call(layer.querySelectorAll(FOCUSABLE), function (node) {
      return node.offsetParent !== null || node === document.activeElement;
    });

    if (!nodes.length) {
      return;
    }

    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    var active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !layer.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !layer.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function activeModal() {
    if (dom.practiceSummaryModal && !dom.practiceSummaryModal.hidden) {
      return dom.practiceSummaryModal;
    }
    if (dom.practiceModal && !dom.practiceModal.hidden) {
      return dom.practiceModal;
    }
    if (dom.preflightModal && !dom.preflightModal.hidden) {
      return dom.preflightModal;
    }
    if (dom.securityModal && !dom.securityModal.hidden) {
      return dom.securityModal;
    }
    if (dom.auditModal && !dom.auditModal.hidden) {
      return dom.auditModal;
    }
    if (dom.runtimeLogModal && !dom.runtimeLogModal.hidden) {
      return dom.runtimeLogModal;
    }
    if (dom.formModal && !dom.formModal.hidden) {
      return dom.formModal;
    }
    if (dom.confirmModal && !dom.confirmModal.hidden) {
      return dom.confirmModal;
    }
    if (dom.backupModal && !dom.backupModal.hidden) {
      return dom.backupModal;
    }
    if (dom.packageExportModal && !dom.packageExportModal.hidden) {
      return dom.packageExportModal;
    }
    if (dom.diagnosticBundleModal && !dom.diagnosticBundleModal.hidden) {
      return dom.diagnosticBundleModal;
    }
    if (dom.resetModal && !dom.resetModal.hidden) {
      return dom.resetModal;
    }
    return null;
  }

  function cancelModalClose(layer) {
    if (!layer) {
      return;
    }
    var entry = modalCloseStates.get(layer);
    if (!entry) {
      layer.classList.remove('is-closing');
      return;
    }
    if (entry.timer) {
      window.clearTimeout(entry.timer);
    }
    if (entry.handler && entry.panel) {
      entry.panel.removeEventListener('animationend', entry.handler);
    }
    modalCloseStates.delete(layer);
    layer.classList.remove('is-closing');
  }

  function restoreModalFocus(layer) {
    var previous = modalReturnFocus.get(layer);
    modalReturnFocus.delete(layer);
    if (previous && document.contains(previous) && !previous.disabled) {
      try {
        previous.focus({ preventScroll: true });
      } catch (err) {
        /* 忽略焦点恢复失败 */
      }
    }
  }

  function showModal(layer, focusTarget) {
    if (!layer) {
      return;
    }
    var wasHidden = layer.hidden;
    cancelModalClose(layer);
    if (wasHidden) {
      var previous = document.activeElement && document.activeElement.nodeType === 1
        ? document.activeElement
        : null;
      modalReturnFocus.set(layer, previous);
      state.lastFocused = previous;
    }
    layer.hidden = false;
    // 每次重新打开都回到顶部，避免沿用上次的滚动位置导致标题与首屏说明不可见
    if (wasHidden) {
      var modalPanel = layer.querySelector('.modal');
      if (modalPanel) {
        modalPanel.scrollTop = 0;
        modalPanel.scrollLeft = 0;
      }
    }
    layer.classList.remove('is-open');
    // 快速重复开关时重新触发进入动画
    void layer.offsetWidth;
    layer.classList.add('is-open');

    if (focusTarget) {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch (err) {
        focusTarget.focus();
      }
    }
  }

  function hideModal(layer) {
    if (!layer || layer.hidden || layer.classList.contains('is-closing')) {
      return;
    }

    layer.classList.remove('is-open');
    var panel = layer.querySelector('.modal');
    if (prefersReducedMotion() || !panel) {
      layer.classList.remove('is-closing');
      layer.hidden = true;
      restoreModalFocus(layer);
      return;
    }

    layer.classList.add('is-closing');
    var entry = { panel: panel, timer: 0, handler: null };
    var finish = function () {
      if (modalCloseStates.get(layer) !== entry) {
        return;
      }
      if (entry.timer) {
        window.clearTimeout(entry.timer);
      }
      if (entry.handler) {
        panel.removeEventListener('animationend', entry.handler);
      }
      modalCloseStates.delete(layer);
      layer.classList.remove('is-closing');
      layer.classList.remove('is-open');
      layer.hidden = true;
      restoreModalFocus(layer);
    };
    entry.handler = function (event) {
      if (event.target !== panel) {
        return;
      }
      if (event.animationName !== 'modal-panel-out') {
        return;
      }
      finish();
    };
    panel.addEventListener('animationend', entry.handler);
    entry.timer = window.setTimeout(finish, 220);
    modalCloseStates.set(layer, entry);
  }

  /* =========================================================
     考前自检
     ========================================================= */

  function syncPreflightExamOptions() {
    if (!dom.preflightExam) {
      return;
    }
    var current = state.preflightExamId;
    var exists = false;
    state.exams.forEach(function (exam) {
      if (exam.id === current) {
        exists = true;
      }
    });
    if (!exists) {
      current = state.exams.length ? state.exams[0].id : '';
    }

    dom.preflightExam.replaceChildren();
    if (!state.exams.length) {
      var emptyOption = document.createElement('option');
      emptyOption.value = '';
      emptyOption.textContent = '暂无考试';
      dom.preflightExam.appendChild(emptyOption);
    } else {
      state.exams.forEach(function (exam) {
        var option = document.createElement('option');
        option.value = exam.id;
        option.textContent = exam.name;
        dom.preflightExam.appendChild(option);
      });
    }
    dom.preflightExam.value = current;
    state.preflightExamId = current;
  }

  function resetPreflightView() {
    state.preflightResult = null;
    // 使进行中的旧检测请求失效，避免切换考试或重新打开弹窗后把旧结果回填到当前考试
    state.preflightSeq += 1;
    state.preflightRunning = false;
    if (dom.preflightList) {
      dom.preflightList.replaceChildren();
    }
    if (dom.preflightEmpty) {
      dom.preflightEmpty.hidden = false;
      dom.preflightEmpty.textContent = '选择考试后点击「开始检测」。';
    }
    if (dom.preflightStatus) {
      dom.preflightStatus.hidden = true;
      dom.preflightStatus.textContent = '';
      dom.preflightStatus.removeAttribute('data-kind');
    }
    if (dom.btnPreflightEnter) {
      dom.btnPreflightEnter.disabled = true;
      dom.btnPreflightEnter.title = '请先完成考前自检';
    }
    if (dom.btnRunPreflight) {
      dom.btnRunPreflight.disabled = false;
      dom.btnRunPreflight.textContent = '开始检测';
    }
  }

  function openPreflightModal() {
    if (!dom.preflightModal) {
      return;
    }
    syncPreflightExamOptions();
    resetPreflightView();
    showModal(dom.preflightModal, dom.btnPreflightClose);
  }

  function closePreflightModal() {
    hideModal(dom.preflightModal);
  }

  function preflightStatusLabel(status) {
    if (status === 'block') {
      return '阻断';
    }
    if (status === 'warn') {
      return '警告';
    }
    return '正常';
  }

  function renderPreflightResult(result) {
    var items = result && Array.isArray(result.items) ? result.items : [];
    var blocked = Boolean(result && result.blocked);
    var warnings = Number(result && result.warnings) || 0;

    if (dom.preflightList) {
      dom.preflightList.replaceChildren();
      var frag = document.createDocumentFragment();
      items.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'preflight-item';
        row.dataset.id = item.id || '';
        row.dataset.status = item.status || 'warn';

        var head = document.createElement('div');
        head.className = 'preflight-item-head';

        var label = document.createElement('span');
        label.className = 'preflight-item-label';
        label.textContent = item.label || '检查项';
        head.appendChild(label);

        var badge = document.createElement('span');
        badge.className = 'preflight-badge';
        badge.dataset.status = item.status || 'warn';
        badge.textContent = preflightStatusLabel(item.status);
        head.appendChild(badge);

        row.appendChild(head);

        var message = document.createElement('p');
        message.className = 'preflight-item-message';
        message.textContent = item.message || '';
        row.appendChild(message);

        frag.appendChild(row);
      });
      dom.preflightList.appendChild(frag);
    }

    if (dom.preflightEmpty) {
      dom.preflightEmpty.hidden = items.length > 0;
    }

    if (dom.preflightStatus) {
      dom.preflightStatus.hidden = false;
      if (blocked) {
        dom.preflightStatus.dataset.kind = 'error';
        dom.preflightStatus.textContent = '存在阻断项：检测到远程控制或远程桌面，无法进入考试。请关闭后重新检测。';
      } else if (warnings > 0) {
        dom.preflightStatus.dataset.kind = 'warn';
        dom.preflightStatus.textContent = '自检完成：' + warnings + ' 项警告，可以进入考试。';
      } else {
        dom.preflightStatus.dataset.kind = 'success';
        dom.preflightStatus.textContent = '自检通过，可以进入考试。';
      }
    }

    if (dom.btnPreflightEnter) {
      dom.btnPreflightEnter.disabled = blocked;
      dom.btnPreflightEnter.title = blocked ? '存在阻断项，无法进入考试' : '';
    }
  }

  function runPreflight() {
    if (state.preflightRunning) {
      return;
    }
    var id = dom.preflightExam && dom.preflightExam.value ? dom.preflightExam.value : state.preflightExamId;
    if (!id) {
      toast('请先选择考试', 'error');
      return;
    }
    if (!api || typeof api.runPreflight !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.preflightRunning = true;
    state.preflightExamId = id;
    var seq = (state.preflightSeq += 1);

    if (dom.btnRunPreflight) {
      dom.btnRunPreflight.disabled = true;
      dom.btnRunPreflight.textContent = '检测中…';
    }
    if (dom.preflightList) {
      dom.preflightList.replaceChildren();
    }
    if (dom.preflightEmpty) {
      dom.preflightEmpty.hidden = true;
    }
    if (dom.preflightStatus) {
      dom.preflightStatus.hidden = false;
      dom.preflightStatus.dataset.kind = 'info';
      dom.preflightStatus.textContent = '正在检测运行环境与考试站点…';
    }
    if (dom.btnPreflightEnter) {
      dom.btnPreflightEnter.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.runPreflight(id);
      })
      .then(function (res) {
        if (seq !== state.preflightSeq) {
          return;
        }
        if (!res || (res.ok === false && !Array.isArray(res.items))) {
          throw new Error(pickError(res));
        }
        state.preflightResult = res;
        renderPreflightResult(res);
      })
      .catch(function (err) {
        if (seq !== state.preflightSeq) {
          return;
        }
        state.preflightResult = null;
        if (dom.preflightList) {
          dom.preflightList.replaceChildren();
        }
        if (dom.preflightEmpty) {
          dom.preflightEmpty.hidden = false;
          dom.preflightEmpty.textContent = '自检失败，请重试。';
        }
        if (dom.preflightStatus) {
          dom.preflightStatus.hidden = false;
          dom.preflightStatus.dataset.kind = 'error';
          dom.preflightStatus.textContent = err && err.message ? err.message : '自检失败，请重试';
        }
        if (dom.btnPreflightEnter) {
          dom.btnPreflightEnter.disabled = true;
        }
      })
      .then(function () {
        if (seq !== state.preflightSeq) {
          return;
        }
        state.preflightRunning = false;
        if (dom.btnRunPreflight) {
          dom.btnRunPreflight.disabled = false;
          dom.btnRunPreflight.textContent = '重新检测';
        }
      });
  }

  function enterFromPreflight() {
    var result = state.preflightResult;
    if (!result || result.blocked) {
      return;
    }
    var id = state.preflightExamId;
    closePreflightModal();
    var card = findExamCard(id);
    var btn = card ? card.querySelector('[data-action="enter"]') : null;
    handleStartExam(id, btn);
  }

  /* =========================================================
     练习模式 / 设备彩排
     ========================================================= */

  function formatPracticeDuration(ms) {
    var total = Number(ms);
    if (!isFinite(total) || total < 0) {
      total = 0;
    }
    var seconds = Math.floor(total / 1000);
    var hours = Math.floor(seconds / 3600);
    var minutes = Math.floor((seconds % 3600) / 60);
    var secs = seconds % 60;
    var pad = function (num) {
      return num < 10 ? '0' + num : String(num);
    };
    if (hours > 0) {
      return pad(hours) + ':' + pad(minutes) + ':' + pad(secs);
    }
    return pad(minutes) + ':' + pad(secs);
  }

  function practiceRecordStatusLabel(status) {
    if (status === 'completed') {
      return '已完成';
    }
    if (status === 'interrupted') {
      return '被中断';
    }
    if (status === 'failed') {
      return '未完成';
    }
    return '未知状态';
  }

  function renderPracticeRecent() {
    var record = state.practiceRecord;
    var hasRecord = Boolean(record && record.lastPracticeAt);
    var text = '尚未进行设备彩排';
    if (hasRecord) {
      var warnings =
        record.preflight && typeof record.preflight.warnings === 'number'
          ? record.preflight.warnings
          : 0;
      text =
        '最近一次彩排：' +
        formatAuditTime(record.lastPracticeAt) +
        ' · ' +
        (record.lastExamName || '未知考试') +
        ' · ' +
        practiceRecordStatusLabel(record.status) +
        ' · 时长 ' +
        formatPracticeDuration(record.durationMs) +
        ' · 检查警告 ' +
        warnings +
        ' 项';
    }
    if (dom.practiceRecent) {
      dom.practiceRecent.textContent = text;
    }
    if (dom.practiceCardRecent) {
      dom.practiceCardRecent.textContent = text;
    }
    if (dom.btnClearPracticeData) {
      dom.btnClearPracticeData.disabled = !hasRecord;
      dom.btnClearPracticeData.title = hasRecord ? '' : '暂无可清除的彩排记录';
    }
    if (dom.btnPracticeClearFoot) {
      dom.btnPracticeClearFoot.disabled = !hasRecord;
      dom.btnPracticeClearFoot.title = hasRecord ? '' : '暂无可清除的彩排记录';
    }
  }

  function refreshPracticeRecord() {
    if (!api || typeof api.getPracticeState !== 'function') {
      renderPracticeRecent();
      return Promise.resolve();
    }
    return Promise.resolve()
      .then(function () {
        return api.getPracticeState();
      })
      .then(function (res) {
        state.practiceRecord = res && res.ok && res.record ? res.record : null;
        renderPracticeRecent();
      })
      .catch(function () {
        renderPracticeRecent();
      });
  }

  function syncPracticeExamOptions() {
    if (!dom.practiceExam) {
      return false;
    }
    var exists = function (id) {
      if (!id) {
        return false;
      }
      return state.exams.some(function (exam) {
        return exam.id === id;
      });
    };
    var current = state.practiceExamId;
    var recordId =
      state.practiceRecord && state.practiceRecord.lastExamId
        ? state.practiceRecord.lastExamId
        : '';
    if (!state.practiceTouched && exists(recordId)) {
      current = recordId;
    } else if (!exists(current)) {
      current = state.exams.length ? state.exams[0].id : '';
    }

    dom.practiceExam.replaceChildren();
    if (!state.exams.length) {
      var emptyOption = document.createElement('option');
      emptyOption.value = '';
      emptyOption.textContent = '暂无考试';
      dom.practiceExam.appendChild(emptyOption);
    } else {
      state.exams.forEach(function (exam) {
        var option = document.createElement('option');
        option.value = exam.id;
        option.textContent = exam.name;
        dom.practiceExam.appendChild(option);
      });
    }
    dom.practiceExam.value = current;
    if (dom.btnRunPracticeCheck) {
      dom.btnRunPracticeCheck.disabled = state.exams.length === 0;
    }
    var changed = state.practiceExamId !== current;
    state.practiceExamId = current;
    return changed;
  }

  function resetPracticeView() {
    state.practiceResult = null;
    state.practiceSeq += 1;
    state.practiceRunning = false;
    if (dom.practiceList) {
      dom.practiceList.replaceChildren();
    }
    if (dom.practiceEmpty) {
      dom.practiceEmpty.hidden = false;
      dom.practiceEmpty.textContent = '点击「开始检查」完成 7 项设备与网络检查。';
    }
    if (dom.practiceStatus) {
      dom.practiceStatus.hidden = true;
      dom.practiceStatus.textContent = '';
      dom.practiceStatus.removeAttribute('data-kind');
    }
    if (dom.btnPracticeStart) {
      dom.btnPracticeStart.disabled = true;
      dom.btnPracticeStart.title = '请先完成设备彩排检查';
    }
    if (dom.btnRunPracticeCheck) {
      dom.btnRunPracticeCheck.disabled = false;
      dom.btnRunPracticeCheck.textContent = '开始检查';
    }
  }

  function openPracticeModal() {
    if (!dom.practiceModal) {
      return;
    }
    state.practiceTouched = false;
    resetPracticeView();
    syncPracticeExamOptions();
    renderPracticeRecent();
    showModal(dom.practiceModal, dom.btnPracticeClose);
    refreshPracticeRecord().then(function () {
      if (!dom.practiceModal || dom.practiceModal.hidden) {
        return;
      }
      var changed = syncPracticeExamOptions();
      if (changed) {
        resetPracticeView();
      }
      renderPracticeRecent();
    });
  }

  function closePracticeModal() {
    hideModal(dom.practiceModal);
  }

  function renderPracticeResult(result) {
    var items = result && Array.isArray(result.items) ? result.items : [];
    var blocked = Boolean(result && result.blocked);
    var warnings = Number(result && result.warnings) || 0;

    if (dom.practiceList) {
      dom.practiceList.replaceChildren();
      var frag = document.createDocumentFragment();
      items.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'preflight-item';
        row.dataset.id = item.id || '';
        row.dataset.status = item.status || 'warn';

        var head = document.createElement('div');
        head.className = 'preflight-item-head';

        var label = document.createElement('span');
        label.className = 'preflight-item-label';
        label.textContent = item.label || '检查项';
        head.appendChild(label);

        var badge = document.createElement('span');
        badge.className = 'preflight-badge';
        badge.dataset.status = item.status || 'warn';
        badge.textContent = preflightStatusLabel(item.status);
        head.appendChild(badge);

        row.appendChild(head);

        var message = document.createElement('p');
        message.className = 'preflight-item-message';
        message.textContent = item.message || '';
        row.appendChild(message);

        frag.appendChild(row);
      });
      dom.practiceList.appendChild(frag);
    }

    if (dom.practiceEmpty) {
      dom.practiceEmpty.hidden = items.length > 0;
    }

    if (dom.practiceStatus) {
      dom.practiceStatus.hidden = false;
      if (blocked) {
        dom.practiceStatus.dataset.kind = 'error';
        dom.practiceStatus.textContent =
          '存在阻断项：检测到远程控制或远程桌面，无法开始设备彩排。请关闭后重新检测。';
      } else if (warnings > 0) {
        dom.practiceStatus.dataset.kind = 'warn';
        dom.practiceStatus.textContent =
          '检查完成：' +
          warnings +
          ' 项警告。警告项可能影响正式考试，建议先处理；仍可继续设备彩排。';
      } else {
        dom.practiceStatus.dataset.kind = 'success';
        dom.practiceStatus.textContent = '检查通过，可以开始设备彩排。';
      }
    }

    if (dom.btnPracticeStart) {
      dom.btnPracticeStart.disabled = blocked;
      dom.btnPracticeStart.title = blocked ? '存在阻断项，无法开始设备彩排' : '';
    }
  }

  function runPracticeCheck() {
    if (state.practiceRunning) {
      return;
    }
    var id =
      dom.practiceExam && dom.practiceExam.value ? dom.practiceExam.value : state.practiceExamId;
    if (!id) {
      toast('请先选择考试', 'error');
      return;
    }
    if (!api || typeof api.runPracticeCheck !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.practiceRunning = true;
    state.practiceExamId = id;
    var seq = (state.practiceSeq += 1);

    if (dom.btnRunPracticeCheck) {
      dom.btnRunPracticeCheck.disabled = true;
      dom.btnRunPracticeCheck.textContent = '检查中…';
    }
    if (dom.practiceList) {
      dom.practiceList.replaceChildren();
    }
    if (dom.practiceEmpty) {
      dom.practiceEmpty.hidden = true;
    }
    if (dom.practiceStatus) {
      dom.practiceStatus.hidden = false;
      dom.practiceStatus.dataset.kind = 'info';
      dom.practiceStatus.textContent = '正在检测运行环境与考试站点…';
    }
    if (dom.btnPracticeStart) {
      dom.btnPracticeStart.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.runPracticeCheck(id);
      })
      .then(function (res) {
        if (seq !== state.practiceSeq) {
          return;
        }
        if (res && res.error === '考试不存在') {
          toast('考试不存在', 'error');
          resetPracticeView();
          refreshState({ animateList: false }).then(function () {
            syncPracticeExamOptions();
          });
          return;
        }
        if (!res || (res.ok === false && !Array.isArray(res.items))) {
          throw new Error(pickError(res));
        }
        state.practiceResult = res;
        renderPracticeResult(res);
      })
      .catch(function () {
        if (seq !== state.practiceSeq) {
          return;
        }
        state.practiceResult = null;
        if (dom.practiceList) {
          dom.practiceList.replaceChildren();
        }
        if (dom.practiceEmpty) {
          dom.practiceEmpty.hidden = false;
          dom.practiceEmpty.textContent = '检查失败，请重试';
        }
        if (dom.practiceStatus) {
          dom.practiceStatus.hidden = false;
          dom.practiceStatus.dataset.kind = 'error';
          dom.practiceStatus.textContent = '检查失败，请重试';
        }
        if (dom.btnPracticeStart) {
          dom.btnPracticeStart.disabled = true;
        }
      })
      .then(function () {
        if (seq !== state.practiceSeq) {
          return;
        }
        state.practiceRunning = false;
        if (dom.btnRunPracticeCheck) {
          dom.btnRunPracticeCheck.disabled = false;
          dom.btnRunPracticeCheck.textContent = '重新检查';
        }
      });
  }

  function startPracticeFromModal() {
    if (state.practiceStarting) {
      return;
    }
    var result = state.practiceResult;
    if (!result || result.blocked) {
      return;
    }
    var id =
      dom.practiceExam && dom.practiceExam.value ? dom.practiceExam.value : state.practiceExamId;
    if (!id) {
      toast('请先选择考试', 'error');
      return;
    }
    if (!api || typeof api.startPractice !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.practiceStarting = true;
    if (dom.btnPracticeStart) {
      dom.btnPracticeStart.disabled = true;
    }

    Promise.resolve()
      .then(function () {
        return api.startPractice(id);
      })
      .then(function (res) {
        if (res && res.ok) {
          state.practiceStarting = false;
          state.practiceExamId = id;
          closePracticeModal();
          resetPracticeView();
          refreshPracticeRecord();
          return;
        }
        if (res && res.cancelled) {
          state.practiceStarting = false;
          if (dom.btnPracticeStart) {
            dom.btnPracticeStart.disabled = !(state.practiceResult && !state.practiceResult.blocked);
          }
          return;
        }
        state.practiceStarting = false;
        if (res && res.error === '考试不存在') {
          toast('考试不存在', 'error');
          resetPracticeView();
          refreshState({ animateList: false }).then(function () {
            syncPracticeExamOptions();
          });
          return;
        }
        if (dom.btnPracticeStart) {
          dom.btnPracticeStart.disabled = !(state.practiceResult && !state.practiceResult.blocked);
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        state.practiceStarting = false;
        if (dom.btnPracticeStart) {
          dom.btnPracticeStart.disabled = !(state.practiceResult && !state.practiceResult.blocked);
        }
        toast('操作失败，请重试', 'error');
      });
  }

  function handleClearPracticeData() {
    if (!state.practiceRecord || !state.practiceRecord.lastPracticeAt) {
      toast('暂无可清除的彩排记录', 'info');
      return;
    }
    if (!api || typeof api.clearPracticeData !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }
    Promise.resolve()
      .then(function () {
        return api.clearPracticeData();
      })
      .then(function (res) {
        if (!res || res.cancelled) {
          return;
        }
        if (res.ok) {
          state.practiceRecord = null;
          state.practiceResult = null;
          renderPracticeRecent();
          resetPracticeView();
          toast('已清除彩排数据', 'success');
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      });
  }

  function appendSummaryLine(text, className) {
    if (!dom.practiceSummaryBody) {
      return;
    }
    var p = document.createElement('p');
    p.className = className || 'practice-summary-line';
    p.textContent = text;
    dom.practiceSummaryBody.appendChild(p);
  }

  function renderPracticeSummary(payload) {
    var data = payload && typeof payload === 'object' ? payload : {};
    var completed = data.status === 'completed';
    if (dom.practiceSummaryTitle) {
      dom.practiceSummaryTitle.textContent = completed ? '设备彩排完成' : '设备彩排未完成';
    }
    if (!dom.practiceSummaryBody) {
      return;
    }
    dom.practiceSummaryBody.replaceChildren();

    appendSummaryLine('考试：' + (data.examName || '未知考试'));
    appendSummaryLine('网址：' + (data.examUrl || ''));

    var preflight = data.preflight && typeof data.preflight === 'object' ? data.preflight : null;
    var items = preflight && Array.isArray(preflight.items) ? preflight.items : [];
    var okCount = 0;
    var warnCount = 0;
    var blockCount = 0;
    items.forEach(function (item) {
      if (item && item.status === 'ok') {
        okCount += 1;
      } else if (item && item.status === 'block') {
        blockCount += 1;
      } else {
        warnCount += 1;
      }
    });
    if (preflight && items.length) {
      appendSummaryLine(
        '设备与网络检查：正常 ' +
          okCount +
          ' 项 / 警告 ' +
          warnCount +
          ' 项 / 阻断 ' +
          blockCount +
          ' 项（' +
          items.length +
          ' 项）'
      );
    } else {
      appendSummaryLine('设备与网络检查：未记录');
    }

    var policy =
      data.policy && typeof data.policy === 'object'
        ? data.policy
        : { patrolEnabled: true, keyboardLockEnabled: true };
    appendSummaryLine(
      '专注模式：全屏置顶巡检「' +
        (policy.patrolEnabled ? '已演练' : '当前设置已关闭') +
        '」；键盘锁定「' +
        (policy.keyboardLockEnabled ? '已演练' : '当前设置已关闭') +
        '」'
    );

    if (data.pageLoadOk) {
      appendSummaryLine('页面加载：已成功加载考试页面');
    } else {
      var reasonText = data.loadErrorDesc || '页面加载失败';
      if (data.loadErrorCode) {
        reasonText += '（' + data.loadErrorCode + '）';
      }
      appendSummaryLine('页面加载：加载失败：' + reasonText);
      var hint = data.pageLoadHint ? '（' + data.pageLoadHint + '）' : '';
      appendSummaryLine(
        '请重新检查网络后重新进行设备彩排。' + hint
      );
    }

    appendSummaryLine('本次时长：' + formatPracticeDuration(data.durationMs));
    appendSummaryLine(
      '本次为设备彩排，不计成绩，也不生成正式证书；练习使用的临时页面数据已清除，不影响正式考试。',
      'practice-summary-tip'
    );
    if (!policy.patrolEnabled || !policy.keyboardLockEnabled) {
      appendSummaryLine(
        '当前有防作弊策略处于关闭状态，彩排未模拟对应拦截；正式考试前请在设置中确认已开启全屏置顶巡检与键盘锁定。',
        'practice-summary-warn'
      );
    }
  }

  function openPracticeSummaryModal(payload) {
    if (!dom.practiceSummaryModal) {
      return;
    }
    renderPracticeSummary(payload);
    if (dom.practiceModal && !dom.practiceModal.hidden) {
      closePracticeModal();
    }
    switchView('home');
    showModal(dom.practiceSummaryModal, dom.btnPracticeSummaryDone);
  }

  function closePracticeSummaryModal() {
    hideModal(dom.practiceSummaryModal);
  }

  function handlePracticeSummaryDiagnostic() {
    closePracticeSummaryModal();
    var delay = prefersReducedMotion() ? 0 : 240;
    window.setTimeout(function () {
      if (dom.diagnosticBundleModal && !dom.diagnosticBundleModal.hidden) {
        return;
      }
      openDiagnosticBundleModal('settings', '');
    }, delay);
  }

  /* =========================================================
     进入考试
     ========================================================= */

  function handleStartExam(id, btn) {
    if (!api || typeof api.startExam !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    if (state.startingExamId) {
      return;
    }

    state.startingExamId = id;

    var label = btn ? btn.querySelector('.btn-label') : null;
    if (btn) {
      btn.disabled = true;
    }
    if (label) {
      label.textContent = '正在进入…';
    }

    Promise.resolve()
      .then(function () {
        return api.startExam(id);
      })
      .then(function (res) {
        if (res && res.ok) {
          return;
        }
        if (res && res.cancelled) {
          return;
        }
        if (res && res.windowBlocked) {
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      })
      .then(function () {
        state.startingExamId = null;
        if (btn) {
          btn.disabled = false;
        }
        if (label) {
          label.textContent = '进入考试';
        }
      });
  }

  /* =========================================================
     导入 / 导出考试
     ========================================================= */

  function handleExport(id) {
    if (state.exportingId) {
      return;
    }

    if (!api || typeof api.exportExam !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.exportingId = id;

    Promise.resolve()
      .then(function () {
        return api.exportExam(id);
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          toast('已导出考试配置文件', 'info');
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      })
      .then(function () {
        state.exportingId = null;
      });
  }

  function handleImport() {
    if (state.importing) {
      return;
    }

    if (!api || typeof api.importExam !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    state.importing = true;

    var label = dom.btnImportExam ? dom.btnImportExam.querySelector('span') : null;
    if (dom.btnImportExam) {
      dom.btnImportExam.disabled = true;
    }
    if (label) {
      label.textContent = '正在导入…';
    }

    Promise.resolve()
      .then(function () {
        return api.importExam();
      })
      .then(function (res) {
        if (res && res.cancelled) {
          return;
        }
        if (res && res.ok) {
          // 导入结果由主进程 home:import-result 广播统一刷新并提示，避免重复 toast
          return;
        }
        toast(pickError(res), 'error');
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      })
      .then(function () {
        state.importing = false;
        if (dom.btnImportExam) {
          dom.btnImportExam.disabled = false;
        }
        if (label) {
          label.textContent = '导入考试';
        }
      });
  }

  function buildImportMessage(status, name) {
    var suffix = name ? '「' + name + '」' : '';
    return status === 'updated' ? '已覆盖更新考试' + suffix : '已导入考试' + suffix;
  }

  /* =========================================================
     新建 / 编辑
     ========================================================= */

  function openForm(mode, id) {
    var exam = null;

    if (id) {
      for (var i = 0; i < state.exams.length; i += 1) {
        if (state.exams[i].id === id) {
          exam = state.exams[i];
          break;
        }
      }
    }

    if (mode === 'edit' && (!exam || exam.builtin)) {
      return;
    }

    state.form.mode = exam ? 'edit' : 'create';
    state.form.id = exam ? exam.id : null;

    if (dom.formTitle) {
      dom.formTitle.textContent = exam ? '编辑考试' : '新建考试';
    }

    dom.fieldName.value = exam ? exam.name : '';
    dom.fieldUrl.value = exam ? exam.url : '';
    applyFormTimeWindowUI(exam ? exam.timeWindow : null);
    dom.fieldIcon.value = exam && exam.icon ? exam.icon : '';
    if (dom.fieldGroup) {
      dom.fieldGroup.value = exam ? exam.group : '';
    }
    if (dom.fieldTags) {
      dom.fieldTags.value = exam && exam.tags.length ? exam.tags.join(', ') : '';
    }
    if (dom.fieldNotes) {
      dom.fieldNotes.value = exam ? exam.notes : '';
    }
    if (dom.fieldFavorite) {
      dom.fieldFavorite.checked = Boolean(exam && exam.favorite);
    }

    state.form.patrolPolicy = policyFromValue(exam ? exam.patrolEnabled : null);
    state.form.keyboardPolicy = policyFromValue(exam ? exam.keyboardLockEnabled : null);
    state.form.originalPatrol = exam ? exam.patrolEnabled : null;
    state.form.originalKeyboard = exam ? exam.keyboardLockEnabled : null;
    state.form.urlCheckSeq += 1;
    state.form.checkingUrl = false;
    updateFormPolicyUI();
    setUrlCheckResult('');

    resetFormErrors();
    setFormSubmitting(false);

    showModal(dom.formModal, dom.fieldName);

    window.requestAnimationFrame(function () {
      try {
        dom.fieldName.select();
      } catch (err) {
        /* 忽略选中失败 */
      }
    });
  }

  function applyFormTimeWindowUI(win) {
    var isStrict = Boolean(win && win.mode === 'strict');
    if (dom.fieldUrl) {
      dom.fieldUrl.readOnly = isStrict;
      if (isStrict) {
        dom.fieldUrl.setAttribute('aria-readonly', 'true');
      } else {
        dom.fieldUrl.removeAttribute('aria-readonly');
      }
    }
    if (dom.strictWindowHint) {
      dom.strictWindowHint.hidden = !isStrict;
    }
    if (dom.examTimeWindowHint) {
      if (win) {
        dom.examTimeWindowHint.textContent = isStrict
          ? '时间窗口（只读）：严格，' + formatExamWindowRange(win)
          : '时间窗口：建议，' + formatExamWindowRange(win) + '；修改网址后该时间窗口仍随本考试保留并生效。';
        dom.examTimeWindowHint.hidden = false;
      } else {
        dom.examTimeWindowHint.textContent = '';
        dom.examTimeWindowHint.hidden = true;
      }
    }
  }

  function closeForm() {
    if (state.form.submitting) {
      return;
    }
    forceCloseForm();
  }

  function forceCloseForm() {
    hideModal(dom.formModal);
    state.form.id = null;
    state.form.mode = 'create';
    state.form.urlCheckSeq += 1;
    state.form.checkingUrl = false;
    if (dom.btnCheckUrl) {
      dom.btnCheckUrl.disabled = false;
      dom.btnCheckUrl.textContent = '检测连通性';
    }
  }

  function setFormSubmitting(flag) {
    state.form.submitting = flag;

    if (dom.btnFormSubmit) {
      dom.btnFormSubmit.disabled = flag;
      dom.btnFormSubmit.textContent = flag ? '保存中…' : '保存';
    }
    if (dom.btnFormCancel) {
      dom.btnFormCancel.disabled = flag;
    }

    [
      dom.fieldName,
      dom.fieldUrl,
      dom.fieldIcon,
      dom.fieldGroup,
      dom.fieldTags,
      dom.fieldNotes,
      dom.fieldFavorite
    ].forEach(function (input) {
      if (input) {
        input.disabled = flag;
      }
    });

    [
      dom.patrolPolicyInherit,
      dom.patrolPolicyOn,
      dom.patrolPolicyOff,
      dom.keyboardPolicyInherit,
      dom.keyboardPolicyOn,
      dom.keyboardPolicyOff
    ].forEach(function (btn) {
      if (btn) {
        btn.disabled = flag;
      }
    });

    applyCheckUrlBusy();

    var closers = dom.formModal ? dom.formModal.querySelectorAll('[data-close]') : [];
    Array.prototype.forEach.call(closers, function (node) {
      node.disabled = flag;
    });
  }

  function resetFormErrors() {
    [[dom.fieldName, dom.errorName], [dom.fieldUrl, dom.errorUrl], [dom.fieldIcon, dom.errorIcon]].forEach(
      function (pair) {
        var input = pair[0];
        var error = pair[1];
        if (error) {
          error.textContent = '';
          error.hidden = true;
        }
        if (input) {
          input.removeAttribute('aria-invalid');
        }
      }
    );

    if (dom.formError) {
      dom.formError.textContent = '';
      dom.formError.hidden = true;
    }
  }

  function clearFieldError(input) {
    var error = null;

    if (input === dom.fieldName) {
      error = dom.errorName;
    } else if (input === dom.fieldUrl) {
      error = dom.errorUrl;
    } else if (input === dom.fieldIcon) {
      error = dom.errorIcon;
    }

    if (error) {
      error.textContent = '';
      error.hidden = true;
    }
    input.removeAttribute('aria-invalid');
  }

  function setFieldError(input, error, message) {
    if (!error) {
      return;
    }

    if (message) {
      error.textContent = message;
      error.hidden = false;
      if (input) {
        input.setAttribute('aria-invalid', 'true');
      }
    } else {
      error.textContent = '';
      error.hidden = true;
      if (input) {
        input.removeAttribute('aria-invalid');
      }
    }
  }

  function validateForm(values) {
    var errors = { name: '', url: '', icon: '' };

    if (!values.name) {
      errors.name = '请输入考试名称';
    } else if (values.name.length > NAME_MAX) {
      errors.name = '考试名称不能超过 ' + NAME_MAX + ' 个字符';
    }

    errors.url = checkHttpUrl(values.url, true);
    errors.icon = checkHttpUrl(values.icon, false);

    return errors;
  }

  function checkHttpUrl(value, required) {
    var raw = typeof value === 'string' ? value.trim() : '';

    if (!raw) {
      return required ? '请输入考试网页地址' : '';
    }

    var parsed = null;

    try {
      parsed = new URL(raw);
    } catch (err) {
      return '请输入完整网址，例如 https://exam.example.com';
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '仅支持 http:// 或 https:// 开头的网址';
    }

    if (!parsed.hostname) {
      return '请输入完整网址，例如 https://exam.example.com';
    }

    return '';
  }

  function parseTagsInput(raw) {
    var text = typeof raw === 'string' ? raw : '';
    var parts = text.split(/[,，;；|]/);
    var seen = Object.create(null);
    var result = [];

    for (var i = 0; i < parts.length; i += 1) {
      var tag = parts[i].trim();
      if (!tag) {
        continue;
      }
      if (tag.length > 20) {
        tag = tag.slice(0, 20);
      }
      if (seen[tag]) {
        continue;
      }
      seen[tag] = true;
      result.push(tag);
      if (result.length >= 10) {
        break;
      }
    }
    return result;
  }

  function handleFormSubmit(event) {
    if (event) {
      event.preventDefault();
    }

    if (state.form.submitting) {
      return;
    }

    var values = {
      name: dom.fieldName.value.trim(),
      url: dom.fieldUrl.value.trim(),
      icon: dom.fieldIcon.value.trim(),
      group: dom.fieldGroup ? dom.fieldGroup.value.trim() : '',
      tags: parseTagsInput(dom.fieldTags ? dom.fieldTags.value : ''),
      favorite: dom.fieldFavorite ? dom.fieldFavorite.checked === true : false,
      notes: dom.fieldNotes ? dom.fieldNotes.value.trim() : ''
    };

    var errors = validateForm(values);

    setFieldError(dom.fieldName, dom.errorName, errors.name);
    setFieldError(dom.fieldUrl, dom.errorUrl, errors.url);
    setFieldError(dom.fieldIcon, dom.errorIcon, errors.icon);

    if (errors.name || errors.url || errors.icon) {
      if (dom.formError) {
        dom.formError.textContent = '';
        dom.formError.hidden = true;
      }

      var firstInvalid = errors.name ? dom.fieldName : errors.url ? dom.fieldUrl : dom.fieldIcon;
      if (firstInvalid) {
        firstInvalid.focus();
      }
      return;
    }

    if (!api || typeof api.createExam !== 'function' || typeof api.updateExam !== 'function') {
      showFormError('操作失败，请重试');
      return;
    }

    var isEdit = state.form.mode === 'edit' && !!state.form.id;
    var id = state.form.id;
    var patrolValue = policyToValue(state.form.patrolPolicy);
    var keyboardValue = policyToValue(state.form.keyboardPolicy);

    if (!isEdit) {
      values.patrolEnabled = patrolValue;
      values.keyboardLockEnabled = keyboardValue;
    } else {
      if (patrolValue !== state.form.originalPatrol) {
        values.patrolEnabled = patrolValue;
      }
      if (keyboardValue !== state.form.originalKeyboard) {
        values.keyboardLockEnabled = keyboardValue;
      }
    }

    setFormSubmitting(true);

    var request = isEdit ? api.updateExam(id, values) : api.createExam(values);

    Promise.resolve(request)
      .then(function (res) {
        if (res && res.ok) {
          forceCloseForm();
          announce(isEdit ? '考试已更新' : '考试已创建');
          return refreshState().then(function () {
            toast(isEdit ? '已保存修改' : '已创建考试', 'success');
          });
        }
        showFormError(pickError(res));
      })
      .catch(function () {
        showFormError('操作失败，请重试');
      })
      .then(function () {
        setFormSubmitting(false);
      });
  }

  function showFormError(message) {
    if (!dom.formError) {
      toast(message, 'error');
      return;
    }
    dom.formError.textContent = message;
    dom.formError.hidden = false;
  }

  /* =========================================================
     删除
     ========================================================= */

  function openConfirmDelete(id) {
    var exam = null;

    for (var i = 0; i < state.exams.length; i += 1) {
      if (state.exams[i].id === id) {
        exam = state.exams[i];
        break;
      }
    }

    if (!exam || exam.builtin) {
      return;
    }

    state.confirmId = exam.id;
    state.confirmSubmitting = false;

    if (dom.confirmName) {
      dom.confirmName.textContent = exam.name;
    }
    if (dom.confirmError) {
      dom.confirmError.textContent = '';
      dom.confirmError.hidden = true;
    }
    if (dom.btnConfirmOk) {
      dom.btnConfirmOk.disabled = false;
      dom.btnConfirmOk.textContent = '删除';
    }
    if (dom.confirmWindowWarning) {
      dom.confirmWindowWarning.hidden = !(exam.timeWindow && exam.timeWindow.mode === 'strict');
    }

    showModal(dom.confirmModal, dom.btnConfirmCancel);
  }

  function closeConfirm() {
    if (state.confirmSubmitting) {
      return;
    }

    hideModal(dom.confirmModal);
    state.confirmId = null;

    if (dom.confirmError) {
      dom.confirmError.textContent = '';
      dom.confirmError.hidden = true;
    }
  }

  function confirmDelete() {
    if (state.confirmSubmitting || !state.confirmId) {
      return;
    }

    if (!api || typeof api.deleteExam !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    var id = state.confirmId;
    state.confirmSubmitting = true;

    if (dom.btnConfirmOk) {
      dom.btnConfirmOk.disabled = true;
      dom.btnConfirmOk.textContent = '删除中…';
    }

    Promise.resolve()
      .then(function () {
        return api.deleteExam(id);
      })
      .then(function (res) {
        if (res && res.ok) {
          hideModal(dom.confirmModal);
          state.confirmId = null;
          announce('考试已删除');
          return refreshState().then(function () {
            toast('已删除考试', 'success');
          });
        }
        showConfirmError(pickError(res));
      })
      .catch(function () {
        showConfirmError('操作失败，请重试');
      })
      .then(function () {
        state.confirmSubmitting = false;
        if (dom.btnConfirmOk) {
          dom.btnConfirmOk.disabled = false;
          dom.btnConfirmOk.textContent = '删除';
        }
      });
  }

  function showConfirmError(message) {
    if (!dom.confirmError) {
      toast(message, 'error');
      return;
    }
    dom.confirmError.textContent = message;
    dom.confirmError.hidden = false;
  }

  /* =========================================================
     更新与关于
     ========================================================= */

  function handleCheckUpdate() {
    if (state.updateChecking) {
      return;
    }

    if (!api || typeof api.checkForUpdates !== 'function') {
      showUpdateResult('操作失败，请重试', 'error');
      return;
    }

    state.updateChecking = true;

    if (dom.btnCheckUpdate) {
      dom.btnCheckUpdate.disabled = true;
    }
    if (dom.btnCheckUpdateLabel) {
      dom.btnCheckUpdateLabel.textContent = '正在检查…';
    }
    if (dom.updateResult) {
      dom.updateResult.hidden = true;
      dom.updateResult.textContent = '';
    }

    Promise.resolve()
      .then(function () {
        return api.checkForUpdates();
      })
      .then(function (res) {
        var feedback = buildUpdateMessage(res);
        showUpdateResult(feedback.text, feedback.kind);
        if (dom.runtimeLogModal && !dom.runtimeLogModal.hidden) {
          loadRuntimeLogs();
        }
      })
      .catch(function () {
        showUpdateResult('检测更新失败，请稍后重试', 'error');
      })
      .then(function () {
        state.updateChecking = false;
        if (dom.btnCheckUpdate) {
          dom.btnCheckUpdate.disabled = false;
        }
        if (dom.btnCheckUpdateLabel) {
          dom.btnCheckUpdateLabel.textContent = '检测更新';
        }
      });
  }

  function buildUpdateMessage(res) {
    var status = res && typeof res.status === 'string' ? res.status : '';
    var message = res && typeof res.message === 'string' ? res.message.trim() : '';
    var current = res && typeof res.currentVersion === 'string' ? res.currentVersion.trim() : '';
    var remote = res && typeof res.remoteVersion === 'string' ? res.remoteVersion.trim() : '';

    if (current && dom.updateVersion) {
      dom.updateVersion.textContent = '当前版本 ' + formatVersion(current);
    }

    if (status === 'latest') {
      var latestVersion = remote || current;
      return {
        text: latestVersion ? '已是最新版本 ' + formatVersion(latestVersion) : '已是最新版本',
        kind: 'success'
      };
    }

    if (status === 'available') {
      return {
        text: remote ? '发现新版本 ' + formatVersion(remote) : '发现新版本',
        kind: 'info'
      };
    }

    if (status === 'unsupported') {
      return { text: message || '当前为免安装版本，不支持自动更新', kind: 'warn' };
    }

    if (status === 'dev-skipped') {
      return { text: '开发态不检查更新', kind: 'muted' };
    }

    if (status === 'blocked') {
      return { text: message || '当前正在考试或更新中，暂时无法检测更新', kind: 'warn' };
    }

    if (status === 'error') {
      return { text: message || '检测更新失败，请稍后重试', kind: 'error' };
    }

    return { text: message || '检测完成', kind: 'muted' };
  }

  function showUpdateResult(text, kind) {
    if (!dom.updateResult) {
      return;
    }
    dom.updateResult.textContent = text;
    dom.updateResult.dataset.kind = kind || 'muted';
    dom.updateResult.hidden = false;
  }

  function formatVersion(version) {
    if (!version) {
      return '';
    }
    return version.charAt(0) === 'v' || version.charAt(0) === 'V' ? version : 'v' + version;
  }

  function handleAbout() {
    if (!api || typeof api.openAbout !== 'function') {
      toast('操作失败，请重试', 'error');
      return;
    }

    Promise.resolve()
      .then(function () {
        return api.openAbout();
      })
      .then(function (res) {
        if (res && res.ok === false) {
          toast(pickError(res), 'error');
        }
      })
      .catch(function () {
        toast('操作失败，请重试', 'error');
      });
  }

  /* =========================================================
     导出考试包
     ========================================================= */

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  // 时间窗口按 Asia/Shanghai（UTC+08:00）序列化，保证跨环境一致
  function parseLocalDateTimeInput(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || ''));
    if (!match) {
      return null;
    }
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    var hour = Number(match[4]);
    var minute = Number(match[5]);
    var second = Number(match[6] || 0);
    var utc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
    var check = new Date(utc);
    if (!isFinite(utc)) {
      return null;
    }
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day ||
      check.getUTCHours() !== hour ||
      check.getUTCMinutes() !== minute
    ) {
      return null;
    }
    var iso = year + '-' + pad2(month) + '-' + pad2(day) +
      'T' + pad2(hour) + ':' + pad2(minute) + ':' + pad2(second) + '+08:00';
    return { timestamp: utc, iso: iso };
  }

  function formatPackageBytes(value) {
    var bytes = Number(value);
    if (!isFinite(bytes) || bytes <= 0) {
      return '0 B';
    }
    if (bytes < 1024) {
      return Math.round(bytes) + ' B';
    }
    if (bytes < 1024 * 1024) {
      return (bytes / 1024).toFixed(1) + ' KB';
    }
    if (bytes < 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function handlePackageProgress(payload) {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    var stage = typeof payload.stage === 'string' ? payload.stage : '';
    var message = typeof payload.message === 'string' && payload.message ? payload.message : '正在处理…';
    var percent = Number(payload.percent);
    if (!isFinite(percent)) {
      percent = 0;
    }
    percent = Math.max(0, Math.min(100, Math.round(percent)));
    if (dom.packageExportStage) {
      dom.packageExportStage.textContent = message;
    }
    if (dom.packageExportBar) {
      dom.packageExportBar.style.width = percent + '%';
    }
    if (dom.packageExportProgress) {
      dom.packageExportProgress.setAttribute('aria-valuenow', String(percent));
    }
    if (dom.packageExportDetail) {
      if (stage === 'downloading') {
        var transferred = Number(payload.transferred) || 0;
        var total = Number(payload.total) || 0;
        dom.packageExportDetail.textContent =
          formatPackageBytes(transferred) + ' / ' + formatPackageBytes(total) + '（' + percent + '%）';
      } else {
        dom.packageExportDetail.textContent = percent + '%';
      }
    }
  }

  function setPackageExportView(view) {
    if (dom.packageExportFormView) {
      dom.packageExportFormView.hidden = view !== 'form';
    }
    if (dom.packageExportProgressView) {
      dom.packageExportProgressView.hidden = view !== 'progress';
    }
    if (dom.packageExportSuccessView) {
      dom.packageExportSuccessView.hidden = view !== 'success';
    }
  }

  function showPackageFormError(message) {
    if (!dom.packageExportFormError) {
      return;
    }
    dom.packageExportFormError.textContent = message || '';
    dom.packageExportFormError.hidden = !message;
  }

  function showPackageWindowError(message) {
    if (!dom.packageWindowError) {
      return;
    }
    dom.packageWindowError.textContent = message || '';
    dom.packageWindowError.hidden = !message;
  }

  function hidePackageWindowError() {
    showPackageWindowError('');
  }

  function resetPackageFormButtons() {
    if (dom.btnPackageExportSubmit) {
      dom.btnPackageExportSubmit.disabled = false;
      dom.btnPackageExportSubmit.textContent = '生成考试包';
    }
    if (dom.btnPackageExportCancel) {
      dom.btnPackageExportCancel.disabled = false;
    }
  }

  function getCustomPackageExams() {
    return state.exams.filter(function (exam) {
      return exam && !exam.builtin;
    });
  }

  function getSelectedPackageExams() {
    var custom = getCustomPackageExams();
    var selected = [];
    custom.forEach(function (exam) {
      if (state.packageSelected.indexOf(exam.id) !== -1) {
        selected.push(exam);
      }
    });
    state.packageSelected = selected.map(function (exam) {
      return exam.id;
    });
    return selected;
  }

  function ensurePackageWindowDraft(examId) {
    if (!state.packageWindows[examId]) {
      state.packageWindows[examId] = { start: '', end: '', mode: 'advisory' };
    }
    return state.packageWindows[examId];
  }

  function renderPackageExamList() {
    if (!dom.packageExamList) {
      return;
    }
    var custom = getCustomPackageExams();
    var selectedIds = getSelectedPackageExams().map(function (exam) {
      return exam.id;
    });
    dom.packageExamList.replaceChildren();

    if (!custom.length) {
      if (dom.packageExamEmpty) {
        dom.packageExamEmpty.hidden = false;
      }
      if (dom.packageExamLimitHint) {
        dom.packageExamLimitHint.hidden = true;
      }
      if (dom.btnPackageExportSubmit) {
        dom.btnPackageExportSubmit.disabled = true;
      }
      renderPackageWindowList();
      return;
    }

    var limitReached = selectedIds.length >= 8;
    custom.forEach(function (exam) {
      var checked = selectedIds.indexOf(exam.id) !== -1;
      var item = document.createElement('label');
      item.className = 'package-exam-item' + (checked ? ' is-selected' : '');
      item.dataset.examId = exam.id;

      var input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.packageExam = exam.id;
      input.checked = checked;
      input.disabled = !checked && limitReached;
      input.setAttribute('aria-label', '选择考试 ' + exam.name);
      item.appendChild(input);

      var body = document.createElement('span');
      body.className = 'package-exam-body';

      var name = document.createElement('span');
      name.className = 'package-exam-name';
      name.textContent = exam.name;
      body.appendChild(name);

      var url = document.createElement('span');
      url.className = 'package-exam-url';
      url.textContent = exam.url || '';
      body.appendChild(url);

      if (exam.group) {
        var group = document.createElement('span');
        group.className = 'package-exam-group';
        group.textContent = exam.group;
        body.appendChild(group);
      }

      item.appendChild(body);
      dom.packageExamList.appendChild(item);
    });

    if (dom.packageExamEmpty) {
      dom.packageExamEmpty.hidden = true;
    }
    if (dom.packageExamLimitHint) {
      dom.packageExamLimitHint.hidden = !limitReached;
    }
    if (dom.btnPackageExportSubmit) {
      dom.btnPackageExportSubmit.disabled = selectedIds.length === 0;
    }
    renderPackageWindowList();
  }

  function renderPackageWindowList() {
    if (!dom.packageWindowList) {
      return;
    }
    var selected = getSelectedPackageExams();
    dom.packageWindowList.replaceChildren();
    if (!selected.length) {
      var empty = document.createElement('p');
      empty.className = 'package-hint';
      empty.textContent = '勾选考试后可在此逐场设置时间窗口；未填写起止时间视为不设置窗口。';
      dom.packageWindowList.appendChild(empty);
      return;
    }
    selected.forEach(function (exam) {
      var draft = ensurePackageWindowDraft(exam.id);
      var row = document.createElement('div');
      row.className = 'package-window-item';
      row.dataset.examId = exam.id;

      var title = document.createElement('p');
      title.className = 'package-window-title';
      title.textContent = exam.name;
      row.appendChild(title);

      var grid = document.createElement('div');
      grid.className = 'package-time-row package-window-grid';

      var makeField = function (labelText, control) {
        var label = document.createElement('label');
        label.className = 'package-time-field';
        var span = document.createElement('span');
        span.textContent = labelText;
        label.appendChild(span);
        label.appendChild(control);
        return label;
      };

      var startInput = document.createElement('input');
      startInput.className = 'input';
      startInput.type = 'datetime-local';
      startInput.dataset.windowStart = exam.id;
      startInput.value = draft.start || '';

      var endInput = document.createElement('input');
      endInput.className = 'input';
      endInput.type = 'datetime-local';
      endInput.dataset.windowEnd = exam.id;
      endInput.value = draft.end || '';

      var modeSelect = document.createElement('select');
      modeSelect.className = 'filter-select package-mode-select';
      modeSelect.dataset.windowMode = exam.id;
      [
        ['advisory', '仅提示（时间窗外仍可进入）'],
        ['strict', '严格（时间窗外不可进入）']
      ].forEach(function (opt) {
        var option = document.createElement('option');
        option.value = opt[0];
        option.textContent = opt[1];
        modeSelect.appendChild(option);
      });
      modeSelect.value = draft.mode === 'strict' ? 'strict' : 'advisory';

      grid.appendChild(makeField('开始时间', startInput));
      grid.appendChild(makeField('结束时间', endInput));
      grid.appendChild(makeField('窗口模式', modeSelect));
      row.appendChild(grid);
      dom.packageWindowList.appendChild(row);
    });
  }

  function handlePackageExamToggle(event) {
    var target = event.target;
    var id = target && target.getAttribute ? target.getAttribute('data-package-exam') : '';
    if (!id) {
      return;
    }
    if (target.checked === true) {
      if (state.packageSelected.indexOf(id) === -1) {
        if (state.packageSelected.length >= 8) {
          target.checked = false;
          showPackageFormError('最多选择 8 场考试');
          return;
        }
        state.packageSelected.push(id);
      }
    } else {
      state.packageSelected = state.packageSelected.filter(function (item) {
        return item !== id;
      });
    }
    showPackageFormError('');
    hidePackageWindowError();
    renderPackageExamList();
  }

  function handlePackageWindowInput(event) {
    var target = event.target;
    if (!target || !target.dataset) {
      return;
    }
    var id = target.dataset.windowStart || target.dataset.windowEnd || target.dataset.windowMode || '';
    if (!id) {
      return;
    }
    var draft = ensurePackageWindowDraft(id);
    if (target.dataset.windowStart) {
      draft.start = target.value || '';
    } else if (target.dataset.windowEnd) {
      draft.end = target.value || '';
    } else if (target.dataset.windowMode) {
      draft.mode = target.value === 'strict' ? 'strict' : 'advisory';
    }
    hidePackageWindowError();
  }

  function syncPackageExamOptions() {
    renderPackageExamList();
  }

  function openPackageExportModal() {
    if (!dom.packageExportModal) {
      return;
    }
    state.packageBusy = false;
    state.packageExporting = false;
    state.packageCloseAfterCancel = false;
    state.packageLastPayload = null;
    var custom = getCustomPackageExams();
    state.packageSelected = custom.length ? [custom[0].id] : [];
    state.packageWindows = {};
    if (dom.packageDescription) {
      dom.packageDescription.value = '';
    }
    if (dom.packageDescriptionCount) {
      dom.packageDescriptionCount.textContent = '0';
    }
    showPackageFormError('');
    hidePackageWindowError();
    if (dom.packageExportProgressError) {
      dom.packageExportProgressError.hidden = true;
      dom.packageExportProgressError.textContent = '';
    }
    resetPackageFormButtons();
    setPackageExportView('form');
    syncPackageExamOptions();
    var firstCheckbox = dom.packageExamList ? dom.packageExamList.querySelector('input[type="checkbox"]') : null;
    showModal(
      dom.packageExportModal,
      firstCheckbox || dom.btnPackageExportCancel
    );
  }

  function closePackageExportModal() {
    if (!dom.packageExportModal || dom.packageExportModal.hidden) {
      return;
    }
    if (state.packageBusy) {
      state.packageCloseAfterCancel = true;
      if (api && typeof api.cancelExamPackageExport === 'function') {
        Promise.resolve().then(function () {
          return api.cancelExamPackageExport();
        }).catch(function () {
          /* 取消失败时保持窗口，等待导出自然结束 */
        });
      }
      return;
    }
    hideModal(dom.packageExportModal);
  }

  function handlePackageDescriptionInput() {
    if (!dom.packageDescriptionCount || !dom.packageDescription) {
      return;
    }
    var length = Array.from(dom.packageDescription.value || '').length;
    dom.packageDescriptionCount.textContent = String(Math.min(length, 500));
  }

  function normalizePackageUrlKey(url) {
    var text = typeof url === 'string' ? url.trim() : '';
    try {
      return new URL(text).href;
    } catch (err) {
      return text;
    }
  }

  function validatePackageForm() {
    var custom = getCustomPackageExams();
    if (!custom.length) {
      return { ok: false, error: '还没有自定义考试，请先新建考试' };
    }
    var selected = getSelectedPackageExams();
    if (!selected.length) {
      return { ok: false, error: '请至少选择一场考试' };
    }
    if (selected.length > 8) {
      return { ok: false, error: '最多选择 8 场考试' };
    }
    var description = dom.packageDescription ? dom.packageDescription.value : '';
    if (Array.from(description).length > 500) {
      return { ok: false, error: '考试说明不能超过 500 个字符' };
    }
    var seenUrls = Object.create(null);
    var sessions = [];
    for (var i = 0; i < selected.length; i += 1) {
      var exam = selected[i];
      var urlKey = normalizePackageUrlKey(exam.url);
      if (seenUrls[urlKey]) {
        return { ok: false, error: '所选考试中存在相同网址，请只保留一场' };
      }
      seenUrls[urlKey] = true;
      var draft = ensurePackageWindowDraft(exam.id);
      var startValue = String(draft.start || '').trim();
      var endValue = String(draft.end || '').trim();
      var mode = draft.mode === 'strict' ? 'strict' : 'advisory';
      if (mode === 'strict' && !startValue && !endValue) {
        return { ok: false, windowError: '严格时间窗口必须填写开始时间和结束时间' };
      }
      if ((!startValue && endValue) || (startValue && !endValue)) {
        return { ok: false, windowError: '请同时填写开始时间和结束时间' };
      }
      var startIso = '';
      var endIso = '';
      if (startValue && endValue) {
        var startInfo = parseLocalDateTimeInput(startValue);
        var endInfo = parseLocalDateTimeInput(endValue);
        if (!startInfo || !endInfo) {
          return { ok: false, windowError: '请填写有效的时间' };
        }
        if (endInfo.timestamp <= startInfo.timestamp) {
          return { ok: false, windowError: '结束时间必须晚于开始时间' };
        }
        startIso = startInfo.iso;
        endIso = endInfo.iso;
      }
      sessions.push({
        examId: exam.id,
        start: startIso,
        end: endIso,
        mode: startIso ? mode : 'advisory'
      });
    }
    return {
      ok: true,
      payload: {
        sessions: sessions,
        description: description
      }
    };
  }

  function handlePackageSubmit() {
    if (state.packageBusy) {
      return;
    }
    showPackageFormError('');
    hidePackageWindowError();
    var checked = validatePackageForm();
    if (!checked.ok) {
      if (checked.windowError) {
        showPackageWindowError(checked.windowError);
      } else {
        showPackageFormError(checked.error);
      }
      return;
    }
    if (!api || typeof api.exportExamPackage !== 'function') {
      showPackageFormError('操作失败，请重试');
      return;
    }
    state.packageLastPayload = checked.payload;
    startPackageExportRequest(checked.payload);
  }

  function restorePackageFormAfterCancel(request) {
    state.packageBusy = false;
    state.packageExporting = false;
    resetPackageFormButtons();
    setPackageExportView('form');
    if (request === 'close') {
      state.packageCloseAfterCancel = false;
      hideModal(dom.packageExportModal);
    }
  }

  function showPackageExportFailure(message) {
    if (dom.btnPackageExportAbort) {
      dom.btnPackageExportAbort.hidden = true;
    }
    if (dom.btnPackageExportDone) {
      dom.btnPackageExportDone.hidden = false;
    }
    if (dom.btnPackageExportRetry) {
      dom.btnPackageExportRetry.hidden = false;
    }
    if (dom.packageExportProgressError) {
      dom.packageExportProgressError.textContent = message;
      dom.packageExportProgressError.hidden = false;
    }
    if (state.packageCloseAfterCancel) {
      state.packageCloseAfterCancel = false;
    }
    toast(message, 'error');
  }

  function startPackageExportRequest(payload) {
    state.packageBusy = true;
    state.packageExporting = true;
    if (dom.btnPackageExportSubmit) {
      dom.btnPackageExportSubmit.disabled = true;
    }
    if (dom.btnPackageExportCancel) {
      dom.btnPackageExportCancel.disabled = true;
    }
    setPackageExportView('progress');
    if (dom.packageExportStage) {
      dom.packageExportStage.textContent = '请选择保存位置…';
    }
    if (dom.packageExportBar) {
      dom.packageExportBar.style.width = '0%';
    }
    if (dom.packageExportDetail) {
      dom.packageExportDetail.textContent = '';
    }
    if (dom.packageExportProgress) {
      dom.packageExportProgress.setAttribute('aria-valuenow', '0');
    }
    if (dom.packageExportProgressError) {
      dom.packageExportProgressError.hidden = true;
      dom.packageExportProgressError.textContent = '';
    }
    if (dom.btnPackageExportAbort) {
      dom.btnPackageExportAbort.hidden = false;
      dom.btnPackageExportAbort.disabled = false;
      dom.btnPackageExportAbort.textContent = '取消导出';
    }
    if (dom.btnPackageExportRetry) {
      dom.btnPackageExportRetry.hidden = true;
    }
    if (dom.btnPackageExportDone) {
      dom.btnPackageExportDone.hidden = true;
    }

    Promise.resolve()
      .then(function () {
        return api.exportExamPackage(payload);
      })
      .then(function (res) {
        if (res && res.cancelled && !res.error) {
          // 保存对话框取消：直接返回表单，不开始下载
          restorePackageFormAfterCancel('form');
          return;
        }
        if (res && res.cancelled) {
          state.packageBusy = false;
          state.packageExporting = false;
          resetPackageFormButtons();
          setPackageExportView('form');
          toast('已取消导出考试包', 'info');
          if (state.packageCloseAfterCancel) {
            state.packageCloseAfterCancel = false;
            hideModal(dom.packageExportModal);
          }
          return;
        }
        state.packageBusy = false;
        state.packageExporting = false;
        if (res && res.ok) {
          if (dom.packageExportSuccessName) {
            dom.packageExportSuccessName.textContent = res.fileName || '';
          }
          if (dom.packageExportSuccessDetail) {
            var sessionCount = Number(res.sessionCount) || 1;
            var examNames = Array.isArray(res.examNames) && res.examNames.length
              ? res.examNames
              : (res.examName ? [res.examName] : []);
            var detailText = '版本：v' + (res.appVersion || '') +
              '　场次：' + sessionCount + ' 场';
            if (sessionCount > 1) {
              detailText += '　保存位置：' + (res.path || '');
              if (examNames.length) {
                detailText += '\n场次：' + examNames.join('、');
              }
            } else {
              detailText += '　考试：' + (res.examName || examNames[0] || '') +
                '　保存位置：' + (res.path || '');
            }
            dom.packageExportSuccessDetail.textContent = detailText;
          }
          setPackageExportView('success');
          toast('考试包已生成：' + (res.fileName || ''), 'success');
          return;
        }
        showPackageExportFailure(res && res.error ? res.error : '导出考试包失败，请重试');
      })
      .catch(function () {
        state.packageBusy = false;
        state.packageExporting = false;
        showPackageExportFailure('导出考试包失败，请重试');
      });
  }

  function handlePackageAbort() {
    if (!state.packageBusy) {
      closePackageExportModal();
      return;
    }
    if (dom.btnPackageExportAbort) {
      dom.btnPackageExportAbort.disabled = true;
      dom.btnPackageExportAbort.textContent = '正在取消…';
    }
    if (api && typeof api.cancelExamPackageExport === 'function') {
      Promise.resolve()
        .then(function () {
          return api.cancelExamPackageExport();
        })
        .catch(function () {
          /* 取消失败时等待结果 */
        });
    }
  }

  function handlePackageRetry() {
    if (state.packageBusy || !state.packageLastPayload) {
      return;
    }
    if (dom.packageExportProgressError) {
      dom.packageExportProgressError.hidden = true;
      dom.packageExportProgressError.textContent = '';
    }
    startPackageExportRequest(state.packageLastPayload);
  }

  /* =========================================================
     诊断包 / 一键反馈
     ========================================================= */

  function setDiagnosticModalVisible(visible) {
    if (api && typeof api.setDiagnosticModalVisible === 'function') {
      Promise.resolve()
        .then(function () {
          return api.setDiagnosticModalVisible(Boolean(visible));
        })
        .catch(function () {
          /* 状态同步失败不影响界面 */
        });
    }
  }

  function setDiagnosticView(view) {
    if (dom.diagnosticBundleFormView) {
      dom.diagnosticBundleFormView.hidden = view !== 'form';
    }
    if (dom.diagnosticRiskView) {
      dom.diagnosticRiskView.hidden = view !== 'risk';
    }
    if (dom.diagnosticBundleProgressView) {
      dom.diagnosticBundleProgressView.hidden = view !== 'progress';
    }
    if (dom.diagnosticBundleSuccessView) {
      dom.diagnosticBundleSuccessView.hidden = view !== 'success';
    }
    if (dom.diagnosticBundleFailureView) {
      dom.diagnosticBundleFailureView.hidden = view !== 'failure';
    }
    if (dom.diagnosticBundleTitle) {
      dom.diagnosticBundleTitle.textContent = view === 'risk' ? '截图风险确认' : '生成诊断包';
    }
  }

  function syncDiagnosticScreenshotState() {
    var checked = Boolean(dom.includeScreenshot && dom.includeScreenshot.checked);
    state.diagnosticScreenshot = checked;
    if (dom.diagnosticScreenshotRisk) {
      dom.diagnosticScreenshotRisk.classList.toggle('is-active', checked);
      if (checked) {
        dom.diagnosticScreenshotRisk.setAttribute('role', 'alert');
      } else {
        dom.diagnosticScreenshotRisk.removeAttribute('role');
      }
    }
    if (dom.btnDiagnosticSubmit) {
      dom.btnDiagnosticSubmit.textContent = checked ? '生成诊断包（含截图）' : '生成诊断包';
    }
  }

  function resetDiagnosticForm(clearTrigger) {
    state.diagnosticBusy = false;
    state.diagnosticCloseAfterCancel = false;
    state.diagnosticScreenshot = false;
    state.diagnosticBundlePath = '';
    if (dom.includeScreenshot) {
      dom.includeScreenshot.checked = false;
    }
    syncDiagnosticScreenshotState();
    if (dom.diagnosticFormError) {
      dom.diagnosticFormError.hidden = true;
      dom.diagnosticFormError.textContent = '';
    }
    if (dom.btnDiagnosticAbort) {
      dom.btnDiagnosticAbort.disabled = false;
      dom.btnDiagnosticAbort.textContent = '取消生成';
    }
    if (clearTrigger) {
      state.diagnosticTrigger = 'settings';
      state.diagnosticCategory = '';
    }
  }

  function openDiagnosticBundleModal(trigger, category) {
    if (!dom.diagnosticBundleModal) {
      return;
    }
    if (state.diagnosticBusy) {
      toast('已有诊断包任务正在进行，请稍候', 'info');
      return;
    }
    state.diagnosticTrigger = typeof trigger === 'string' && trigger ? trigger : 'settings';
    state.diagnosticCategory = typeof category === 'string' ? category : '';
    resetDiagnosticForm(false);
    setDiagnosticView('form');
    showModal(dom.diagnosticBundleModal, dom.includeScreenshot || dom.btnDiagnosticCancel);
    setDiagnosticModalVisible(true);
  }

  function hideDiagnosticModalNow() {
    if (!dom.diagnosticBundleModal) {
      return;
    }
    setDiagnosticModalVisible(false);
    hideModal(dom.diagnosticBundleModal);
  }

  function closeDiagnosticBundleModal() {
    if (!dom.diagnosticBundleModal || dom.diagnosticBundleModal.hidden) {
      return;
    }
    if (state.diagnosticBusy) {
      state.diagnosticCloseAfterCancel = true;
      if (dom.btnDiagnosticAbort) {
        dom.btnDiagnosticAbort.disabled = true;
        dom.btnDiagnosticAbort.textContent = '正在取消…';
      }
      if (api && typeof api.cancelDiagnosticBundle === 'function') {
        Promise.resolve()
          .then(function () {
            return api.cancelDiagnosticBundle();
          })
          .catch(function () {
            /* 取消失败时等待生成结果 */
          });
      }
      return;
    }
    hideDiagnosticModalNow();
  }

  function handleDiagnosticEscape() {
    if (dom.diagnosticRiskView && !dom.diagnosticRiskView.hidden) {
      cancelDiagnosticRiskConfirm();
      return;
    }
    closeDiagnosticBundleModal();
  }

  function handleOpenDiagnosticBundleEntry() {
    if (state.diagnosticBusy || (dom.diagnosticBundleModal && !dom.diagnosticBundleModal.hidden)) {
      toast('已有诊断包任务正在进行，请稍候', 'info');
      return;
    }
    openDiagnosticBundleModal('settings', '');
  }

  function handleDiagnosticSubmit() {
    if (state.diagnosticBusy) {
      return;
    }
    if (dom.diagnosticFormError) {
      dom.diagnosticFormError.hidden = true;
      dom.diagnosticFormError.textContent = '';
    }
    if (dom.includeScreenshot && dom.includeScreenshot.checked) {
      setDiagnosticView('risk');
      if (dom.btnDiagnosticRiskCancel) {
        dom.btnDiagnosticRiskCancel.focus();
      }
      return;
    }
    startDiagnosticGeneration(false);
  }

  function cancelDiagnosticRiskConfirm() {
    if (state.diagnosticBusy) {
      return;
    }
    if (dom.includeScreenshot) {
      dom.includeScreenshot.checked = false;
    }
    syncDiagnosticScreenshotState();
    setDiagnosticView('form');
    if (dom.includeScreenshot) {
      dom.includeScreenshot.focus();
    }
  }

  function handleDiagnosticProgress(payload) {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    var message = typeof payload.message === 'string' && payload.message ? payload.message : '正在生成…';
    var percent = Number(payload.percent);
    if (!isFinite(percent)) {
      percent = 0;
    }
    percent = Math.max(0, Math.min(100, Math.round(percent)));
    var detail = typeof payload.detail === 'string' ? payload.detail : '';
    if (dom.diagnosticStage) {
      dom.diagnosticStage.textContent = message;
    }
    if (dom.diagnosticBar) {
      dom.diagnosticBar.style.width = percent + '%';
    }
    if (dom.diagnosticProgress) {
      dom.diagnosticProgress.setAttribute('aria-valuenow', String(percent));
    }
    if (dom.diagnosticDetail) {
      dom.diagnosticDetail.textContent = detail ? detail + '（' + percent + '%）' : percent + '%';
    }
  }

  function resetDiagnosticProgressView() {
    if (dom.diagnosticStage) {
      dom.diagnosticStage.textContent = '正在准备环境信息…';
    }
    if (dom.diagnosticBar) {
      dom.diagnosticBar.style.width = '0%';
    }
    if (dom.diagnosticProgress) {
      dom.diagnosticProgress.setAttribute('aria-valuenow', '0');
    }
    if (dom.diagnosticDetail) {
      dom.diagnosticDetail.textContent = '0%';
    }
    if (dom.btnDiagnosticAbort) {
      dom.btnDiagnosticAbort.disabled = false;
      dom.btnDiagnosticAbort.textContent = '取消生成';
    }
  }

  function populateDiagnosticSuccess(res) {
    state.diagnosticBundlePath = res && typeof res.path === 'string' ? res.path : '';
    if (dom.diagnosticSuccessName) {
      dom.diagnosticSuccessName.textContent = res.fileName || '';
    }
    var lines = [
      '保存位置：' + (res.path || ''),
      '文件大小：' + formatPackageBytes(res.bytes),
      '应用版本：v' + (res.appVersion || ''),
      '包含日志：' + (Number(res.includedLogEntries) || 0) + ' 条',
      res.screenshotStatus === 'captured'
        ? '截图：已包含当前应用窗口截图'
        : res.screenshotStatus === 'capture-failed'
          ? '截图：截图获取失败，未包含截图'
          : '截图：未包含截图'
    ];
    if (dom.diagnosticSuccessDetail) {
      dom.diagnosticSuccessDetail.textContent = lines.join('\n');
    }
    var warnings = [];
    if (res.logsTruncated || (Number(res.droppedEntries) || 0) > 0) {
      warnings.push(
        '日志已按时间保留最近记录（丢弃 ' + (Number(res.droppedEntries) || 0) +
        ' 条），截断信息已写入 diagnostic-manifest.json。'
      );
    }
    if (res.screenshotStatus === 'capture-failed') {
      warnings.push('截图获取失败，诊断包未包含截图（原因已写入清单）。');
    }
    if (res.logsPartialFailure) {
      warnings.push('部分日志无法读取，已在清单中标记。');
    }
    if (res.settingsReadStatus && res.settingsReadStatus !== 'ok') {
      warnings.push('部分本地配置无法读取，已在清单中标记。');
    }
    if (dom.diagnosticSuccessWarning) {
      dom.diagnosticSuccessWarning.textContent = warnings.join('\n');
      dom.diagnosticSuccessWarning.hidden = warnings.length === 0;
    }
  }

  function showDiagnosticFailure(message) {
    state.diagnosticBusy = false;
    var text = typeof message === 'string' && message ? message : '诊断包生成失败，请重试';
    if (dom.diagnosticFailureMessage) {
      dom.diagnosticFailureMessage.textContent = text;
    }
    setDiagnosticView('failure');
    toast(text, 'error');
    if (dom.btnDiagnosticFailureRetry) {
      dom.btnDiagnosticFailureRetry.focus();
    }
  }

  function startDiagnosticGeneration(includeScreenshot) {
    if (state.diagnosticBusy) {
      return;
    }
    if (!api || typeof api.generateDiagnosticBundle !== 'function') {
      showDiagnosticFailure('操作失败，请重试');
      return;
    }
    state.diagnosticBusy = true;
    state.diagnosticScreenshot = Boolean(includeScreenshot);
    resetDiagnosticProgressView();
    setDiagnosticView('progress');

    Promise.resolve()
      .then(function () {
        return api.generateDiagnosticBundle({
          includeScreenshot: Boolean(includeScreenshot),
          trigger: state.diagnosticTrigger,
          category: state.diagnosticCategory
        });
      })
      .then(function (res) {
        state.diagnosticBusy = false;
        if (res && res.cancelled && !res.error) {
          resetDiagnosticForm(false);
          setDiagnosticView('form');
          if (dom.btnDiagnosticSubmit) {
            dom.btnDiagnosticSubmit.focus();
          }
          return;
        }
        if (res && res.cancelled) {
          toast('已取消生成诊断包', 'info');
          announce('已取消生成诊断包');
          if (state.diagnosticCloseAfterCancel) {
            state.diagnosticCloseAfterCancel = false;
            hideDiagnosticModalNow();
            return;
          }
          resetDiagnosticForm(false);
          setDiagnosticView('form');
          if (dom.btnDiagnosticSubmit) {
            dom.btnDiagnosticSubmit.focus();
          }
          return;
        }
        if (res && res.ok) {
          state.diagnosticCloseAfterCancel = false;
          populateDiagnosticSuccess(res);
          setDiagnosticView('success');
          toast('已生成诊断包：' + (res.fileName || ''), 'success');
          announce('已生成诊断包：' + (res.fileName || ''));
          return;
        }
        showDiagnosticFailure(res && res.error ? res.error : '诊断包生成失败，请重试');
      })
      .catch(function () {
        if (state.diagnosticCloseAfterCancel) {
          state.diagnosticCloseAfterCancel = false;
          hideDiagnosticModalNow();
          return;
        }
        showDiagnosticFailure('诊断包生成失败，请重试');
      });
  }

  function handleDiagnosticAbort() {
    if (!state.diagnosticBusy) {
      closeDiagnosticBundleModal();
      return;
    }
    if (dom.btnDiagnosticAbort) {
      dom.btnDiagnosticAbort.disabled = true;
      dom.btnDiagnosticAbort.textContent = '正在取消…';
    }
    if (api && typeof api.cancelDiagnosticBundle === 'function') {
      Promise.resolve()
        .then(function () {
          return api.cancelDiagnosticBundle();
        })
        .catch(function () {
          /* 取消失败时等待生成结果 */
        });
    }
  }

  function handleOpenDiagnosticFolder() {
    var filePath = state.diagnosticBundlePath;
    if (!filePath) {
      toast('找不到诊断包文件，可能已被移动或删除', 'error');
      return;
    }
    if (!api || typeof api.showItemInFolder !== 'function') {
      toast('无法打开所在目录，请手动前往保存位置', 'error');
      return;
    }
    if (dom.btnDiagnosticOpenFolder) {
      dom.btnDiagnosticOpenFolder.disabled = true;
    }
    Promise.resolve()
      .then(function () {
        return api.showItemInFolder(filePath);
      })
      .then(function (res) {
        if (res && res.ok === false) {
          toast(pickError(res), 'error');
        }
      })
      .catch(function () {
        toast('无法打开所在目录，请手动前往保存位置', 'error');
      })
      .then(function () {
        if (dom.btnDiagnosticOpenFolder) {
          dom.btnDiagnosticOpenFolder.disabled = false;
        }
      });
  }

  function handleDiagnosticFailureRetry() {
    if (state.diagnosticBusy) {
      return;
    }
    resetDiagnosticForm(false);
    setDiagnosticView('form');
    if (dom.includeScreenshot) {
      dom.includeScreenshot.focus();
    }
  }

  function showDiagnosticNotice(payload) {
    if (!payload || typeof payload !== 'object' || !dom.diagnosticNotice) {
      return;
    }
    var trigger = typeof payload.trigger === 'string' && payload.trigger ? payload.trigger : 'settings';
    state.diagnosticNotice = {
      kind: typeof payload.kind === 'string' ? payload.kind : '',
      trigger: trigger,
      message: typeof payload.message === 'string' && payload.message ? payload.message : '检测到异常退出',
      detail: typeof payload.detail === 'string' ? payload.detail : ''
    };
    if (dom.diagnosticNoticeTitle) {
      dom.diagnosticNoticeTitle.textContent = state.diagnosticNotice.message;
    }
    if (dom.diagnosticNoticeDetail) {
      dom.diagnosticNoticeDetail.textContent = state.diagnosticNotice.detail;
      dom.diagnosticNoticeDetail.hidden = !state.diagnosticNotice.detail;
    }
    dom.diagnosticNotice.hidden = false;
  }

  function hideDiagnosticNotice() {
    state.diagnosticNotice = null;
    if (dom.diagnosticNotice) {
      dom.diagnosticNotice.hidden = true;
    }
    if (dom.diagnosticNoticeTitle) {
      dom.diagnosticNoticeTitle.textContent = '';
    }
    if (dom.diagnosticNoticeDetail) {
      dom.diagnosticNoticeDetail.textContent = '';
      dom.diagnosticNoticeDetail.hidden = true;
    }
  }

  /* =========================================================
     通用
     ========================================================= */

  function pickError(res) {
    if (res && typeof res.error === 'string' && res.error.trim()) {
      return res.error.trim();
    }
    return '操作失败，请重试';
  }

  function toast(message, kind) {
    if (!dom.toastStack) {
      return;
    }

    var text = typeof message === 'string' && message.trim() ? message.trim() : '操作失败，请重试';
    var node = document.createElement('div');
    node.className = 'toast';
    node.dataset.kind = kind || 'info';
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');

    var span = document.createElement('span');
    span.textContent = text;
    node.appendChild(span);

    dom.toastStack.appendChild(node);

    while (dom.toastStack.children.length > 3) {
      dom.toastStack.removeChild(dom.toastStack.firstElementChild);
    }

    window.setTimeout(function () {
      node.classList.add('is-leaving');
      window.setTimeout(function () {
        node.remove();
      }, 220);
    }, 3200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
