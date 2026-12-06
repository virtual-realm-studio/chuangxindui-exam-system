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
    form: { mode: 'create', id: null, submitting: false },
    confirmId: null,
    confirmSubmitting: false,
    updateChecking: false,
    startingExamId: null,
    themeBusy: false,
    closeBehavior: 'tray',
    closeBusy: false,
    importing: false,
    exportingId: null,
    lastFocused: null
  };

  var dom = {};

  /* =========================================================
     启动
     ========================================================= */

  function boot() {
    cacheDom();
    if (!dom.examGrid || !dom.toastStack) {
      return;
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
    refreshState();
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
      'emptyState',
      'emptyTitle',
      'emptyDesc',
      'btnCreateExam',
      'btnImportExam',
      'btnBack',
      'segmented',
      'themeLight',
      'themeDark',
      'closeSegmented',
      'closeTray',
      'closeQuit',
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
      'errorName',
      'errorUrl',
      'errorIcon',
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
        if (view === 'settings') {
          openSettings();
        } else if (view === 'home') {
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

  function subscribeImportResult() {
    if (!api || typeof api.onImportResult !== 'function') {
      return;
    }

    try {
      var unsubscribe = api.onImportResult(function (payload) {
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

    return {
      id: id,
      name: name,
      url: typeof raw.url === 'string' ? raw.url : '',
      icon: typeof raw.icon === 'string' ? raw.icon.trim() : '',
      createdAt: createdAt,
      builtin: raw.builtin === true || id === BUILTIN_ID
    };
  }

  function normalizeExams(list) {
    var source = Array.isArray(list) ? list : [];
    var result = [];
    var seen = Object.create(null);

    for (var i = 0; i < source.length; i += 1) {
      var exam = normalizeExam(source[i]);
      if (exam && !seen[exam.id]) {
        seen[exam.id] = true;
        result.push(exam);
      }
    }

    result.sort(function (a, b) {
      if (a.builtin !== b.builtin) {
        return a.builtin ? -1 : 1;
      }
      return b.createdAt - a.createdAt;
    });

    return result;
  }

  function refreshState() {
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
        applySnapshot(snapshot);
      })
      .catch(function () {
        toast('读取考试列表失败，请重试', 'error');
        renderExams();
      });
  }

  function applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') {
      return;
    }

    if (snapshot.theme === 'light' || snapshot.theme === 'dark') {
      applyTheme(snapshot.theme);
    }

    if (snapshot.closeBehavior === 'tray' || snapshot.closeBehavior === 'quit') {
      applyCloseBehavior(snapshot.closeBehavior);
    }

    state.exams = normalizeExams(snapshot.exams);
    renderExams();
  }

  /* =========================================================
     渲染
     ========================================================= */

  function renderExams() {
    var frag = document.createDocumentFragment();

    for (var i = 0; i < state.exams.length; i += 1) {
      frag.appendChild(createExamCard(state.exams[i]));
    }

    dom.examGrid.replaceChildren(frag);

    var total = state.exams.length;
    var custom = 0;

    for (var j = 0; j < state.exams.length; j += 1) {
      if (!state.exams[j].builtin) {
        custom += 1;
      }
    }

    if (dom.examCount) {
      dom.examCount.textContent = '共 ' + total + ' 个考试';
    }

    if (dom.emptyState) {
      dom.emptyState.hidden = custom > 0;
    }

    if (dom.emptyTitle && dom.emptyDesc) {
      if (total === 0) {
        dom.emptyTitle.textContent = '暂时没有考试数据';
        dom.emptyDesc.textContent = '请点击「新建考试」添加，或稍后重新打开应用。';
      } else {
        dom.emptyTitle.textContent = '还没有自定义考试';
        dom.emptyDesc.textContent = '点击右上角「新建考试」添加考试网页。';
      }
    }
  }

  function createExamCard(exam) {
    var card = document.createElement('article');
    card.className = exam.builtin ? 'exam-card is-builtin' : 'exam-card';
    card.dataset.id = exam.id;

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

    main.appendChild(text);

    if (!exam.builtin) {
      var actions = document.createElement('div');
      actions.className = 'card-actions';

      var exportBtn = createIconButton('导出 ' + exam.name, '导出', 'export', iconDownload());
      var editBtn = createIconButton('编辑 ' + exam.name, '编辑', 'edit', iconPencil());
      var deleteBtn = createIconButton('删除 ' + exam.name, '删除', 'delete', iconTrash());
      deleteBtn.classList.add('is-danger');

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

    [dom.btnCreateExam, dom.btnImportExam, dom.btnAbout, dom.btnCheckUpdate].forEach(function (btn) {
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

  /* =========================================================
     主题
     ========================================================= */

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';

    var root = document.documentElement;
    root.setAttribute('data-theme', state.theme);
    root.style.colorScheme = state.theme;

    [dom.themeLight, dom.themeDark].forEach(function (btn) {
      if (!btn) {
        return;
      }
      var active = btn.dataset.themeValue === state.theme;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function changeTheme(next) {
    var target = next === 'dark' ? 'dark' : 'light';

    if (state.themeBusy || target === state.theme) {
      return;
    }

    var previous = state.theme;
    state.themeBusy = true;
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
        if (res && (res.theme === 'light' || res.theme === 'dark') && res.theme !== target) {
          applyTheme(res.theme);
        }
        announce(target === 'dark' ? '已切换为深色外观' : '已切换为浅色外观');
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

    if (focusTarget) {
      window.requestAnimationFrame(function () {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch (err) {
          focusTarget.focus();
        }
      });
    }
  }

  function openSettings(focusTarget) {
    switchView('settings', focusTarget);
    announce('已切换到设置');
  }

  function openHome(focusTarget) {
    switchView('home', focusTarget);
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

    if (dom.examGrid) {
      dom.examGrid.addEventListener('click', handleGridClick);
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

    if (dom.btnCheckUpdate) {
      dom.btnCheckUpdate.addEventListener('click', handleCheckUpdate);
    }

    if (dom.btnAbout) {
      dom.btnAbout.addEventListener('click', handleAbout);
    }

    if (dom.examForm) {
      dom.examForm.addEventListener('submit', handleFormSubmit);
    }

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
    }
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
      if (layer === dom.formModal) {
        closeForm();
      } else {
        closeConfirm();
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
    if (dom.formModal && !dom.formModal.hidden) {
      return dom.formModal;
    }
    if (dom.confirmModal && !dom.confirmModal.hidden) {
      return dom.confirmModal;
    }
    return null;
  }

  function showModal(layer, focusTarget) {
    if (!layer) {
      return;
    }
    state.lastFocused = document.activeElement && document.activeElement.nodeType === 1
      ? document.activeElement
      : null;
    layer.hidden = false;

    if (focusTarget) {
      window.requestAnimationFrame(function () {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch (err) {
          focusTarget.focus();
        }
      });
    }
  }

  function hideModal(layer) {
    if (!layer) {
      return;
    }
    layer.hidden = true;

    var previous = state.lastFocused;
    state.lastFocused = null;

    if (previous && document.contains(previous) && !previous.disabled) {
      try {
        previous.focus({ preventScroll: true });
      } catch (err) {
        /* 忽略焦点恢复失败 */
      }
    }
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
          var status = res.status === 'updated' ? 'updated' : 'imported';
          var name = typeof res.name === 'string' ? res.name : '';
          return refreshState().then(function () {
            toast(buildImportMessage(status, name), 'success');
          });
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
    dom.fieldIcon.value = exam && exam.icon ? exam.icon : '';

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

    [dom.fieldName, dom.fieldUrl, dom.fieldIcon].forEach(function (input) {
      if (input) {
        input.disabled = flag;
      }
    });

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
      icon: dom.fieldIcon.value.trim()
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
