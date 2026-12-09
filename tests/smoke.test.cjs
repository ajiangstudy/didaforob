const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

let nextResponse = { status: 200, text: '[]' };
let lastRequest = null;
const originalLoad = Module._load;
class StubBase { constructor() {} }
Module._load = function (request, parent, isMain) {
  if (request === 'obsidian') {
    return {
      Plugin: StubBase,
      ItemView: StubBase,
      PluginSettingTab: StubBase,
      Setting: StubBase,
      Modal: StubBase,
      FuzzySuggestModal: StubBase,
      Notice: StubBase,
      TFile: StubBase,
      normalizePath: value => String(value).replace(/\\/g, '/').replace(/\/+/g, '/'),
      requestUrl: async options => {
        lastRequest = options;
        return nextResponse;
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const Plugin = require('../main.js');
Module._load = originalLoad;
const {
  localDateString,
  parseLocalDate,
  startOfIsoWeek,
  getIsoWeek,
  toLocalIsoWithOffset,
  shiftIsoDateTime,
  taskIncludesDate,
  solarToLunar,
  solarTermDay,
  solarTermName,
  lunarDayLabel,
  formatRepeatRule,
  hashText,
  hasUnsupportedNoteMarkdown,
  sanitizeProjectColor,
  normalizeTaskTags,
  resolveSummaryDateRange,
  taskMatchesSummaryRange,
  compactProjectForCache,
  compactTaskForCache,
  DidaApiClient,
  DidaCalendarView,
} = Plugin.__test;

assert.equal(getIsoWeek(new Date(2026, 2, 30)).key, '2026-W14');
assert.equal(getIsoWeek(new Date(2027, 0, 1)).key, '2026-W53');
assert.equal(localDateString(startOfIsoWeek(new Date(2026, 11, 3))), '2026-11-30');
assert.equal(localDateString(parseLocalDate('2026-12-03T23:30:00-08:00')), '2026-12-03');
assert.match(toLocalIsoWithOffset('2026-12-03', '14:30'), /^2026-12-03T14:30:00[+-]\d{2}:\d{2}$/);
assert.equal(localDateString(parseLocalDate(shiftIsoDateTime('2026-12-03T14:30:00-08:00', 2))), '2026-12-05');
assert.equal(taskIncludesDate({ startDate: '2026-12-03T09:00:00+08:00', dueDate: '2026-12-05T17:00:00+08:00' }, '2026-12-04'), true);
assert.equal(taskIncludesDate({ startDate: '2026-12-03T09:00:00+08:00', dueDate: '2026-12-05T17:00:00+08:00' }, '2026-12-06'), false);
// 农历 / 节气 / 节日：以 2026 年 12 月滴答日历月视图截图为基准。
assert.equal(lunarDayLabel(new Date(2026, 11, 4)).text, '廿六');
assert.equal(lunarDayLabel(new Date(2026, 11, 6)).text, '廿八');
assert.equal(lunarDayLabel(new Date(2026, 11, 7)).text, '大雪');
assert.equal(lunarDayLabel(new Date(2026, 11, 7)).type, 'term');
assert.equal(lunarDayLabel(new Date(2026, 11, 8)).text, '三十');
assert.equal(lunarDayLabel(new Date(2026, 11, 9)).text, '冬月');
assert.equal(lunarDayLabel(new Date(2026, 11, 9)).type, 'month');
assert.equal(lunarDayLabel(new Date(2026, 11, 22)).text, '冬至');
assert.equal(lunarDayLabel(new Date(2026, 11, 24)).text, '平安夜');
assert.equal(lunarDayLabel(new Date(2026, 11, 25)).text, '圣诞节');
assert.equal(lunarDayLabel(new Date(2027, 0, 1)).text, '元旦');
assert.equal(lunarDayLabel(new Date(2026, 1, 17)).text, '春节');
assert.equal(lunarDayLabel(new Date(2026, 8, 25)).text, '中秋节');
assert.equal(lunarDayLabel(new Date(2025, 0, 29)).text, '春节');
assert.equal(solarTermDay(2026, 23), 7);
assert.equal(solarTermDay(2026, 24), 22);
assert.equal(solarTermName(new Date(2026, 3, 5)), '清明');
assert.deepEqual(solarToLunar(new Date(2025, 6, 25)), { year: 2025, month: 6, day: 1, isLeap: true });
assert.deepEqual(solarToLunar(new Date(2026, 11, 9)), { year: 2026, month: 11, day: 1, isLeap: false });
assert.equal(formatRepeatRule('RRULE:FREQ=DAILY;INTERVAL=1'), '每天');
assert.equal(formatRepeatRule('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'), '每周（周一、三、五）');
assert.equal(formatRepeatRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=15'), '每月（每月15日）');
assert.equal(formatRepeatRule('RRULE:FREQ=FORTNIGHTLY'), 'RRULE:FREQ=FORTNIGHTLY');
assert.equal(hashText('a\r\nb'), hashText('a\nb'));
assert.deepEqual(hasUnsupportedNoteMarkdown('普通段落\n- 列表'), []);
assert.deepEqual(hasUnsupportedNoteMarkdown('[[双链]]'), ['Obsidian 双链']);
assert.deepEqual(hasUnsupportedNoteMarkdown('![[图片.png]]'), ['Obsidian 嵌入']);
assert.deepEqual(hasUnsupportedNoteMarkdown('[[双链]] 和 ![[图片.png]]'), ['Obsidian 嵌入', 'Obsidian 双链']);
assert.deepEqual(hasUnsupportedNoteMarkdown('![截图](https://img.example.com/a.png)'), []);
assert.ok(hasUnsupportedNoteMarkdown('![截图](attachments/a.png)').length > 0);
assert.ok(hasUnsupportedNoteMarkdown('---\ntitle: hi\n---\n正文').includes('YAML 属性区'));
assert.equal(sanitizeProjectColor('#F18181'), '#F18181');
assert.equal(sanitizeProjectColor('red; background:url(x)'), '');
assert.deepEqual(normalizeTaskTags('#工作, 复盘，重要 工作'), ['工作', '复盘', '重要']);
assert.deepEqual(normalizeTaskTags([' #A ', 'B', 'A', '']), ['A', 'B']);
const weekRange = resolveSummaryDateRange({ rangePreset: 'week' }, new Date(2026, 11, 7));
assert.equal(weekRange.startKey, '2026-12-07');
assert.equal(weekRange.endKey, '2026-12-13');
assert.equal(taskMatchesSummaryRange({ startDate: '2026-12-08', dueDate: '2026-12-08' }, '2026-12-07', '2026-12-13'), true);
assert.equal(taskMatchesSummaryRange({ completedTime: '2026-12-09T04:00:00.000+0000' }, '2026-12-07', '2026-12-13'), true);
assert.equal(taskMatchesSummaryRange({ startDate: '2026-12-20', dueDate: '2026-12-20' }, '2026-12-07', '2026-12-13'), false);

(async () => {
  const api = new DidaApiClient({
    settings: { region: 'dida365' },
    app: { secretStorage: { getSecret: () => 'dp_test-token' } },
  });

  // Official complete endpoint returns HTTP 200/201 with an empty body.
  nextResponse = { status: 200, text: '', get json() { throw new SyntaxError('Unexpected end of JSON input'); } };
  await api.completeTask({ projectId: 'project-1', id: 'task-1' });
  assert.equal(lastRequest.method, 'POST');
  assert.equal(lastRequest.body, undefined);
  assert.equal(lastRequest.url.endsWith('/project/project-1/task/task-1/complete'), true);

  // Task schedule, title, priority and recurrence are updated without losing task identity.
  nextResponse = { status: 200, text: '' };
  await api.updateTask({ projectId: 'project-1', id: 'task-1' }, {
    startDate: '2026-12-03T09:00:00+08:00', dueDate: '2026-12-03T10:00:00+08:00',
    isAllDay: false, timeZone: 'Asia/Shanghai', title: '更新标题', priority: 5,
    repeatFlag: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
  });
  assert.equal(lastRequest.url.endsWith('/task/task-1'), true);
  let updateBody = JSON.parse(lastRequest.body);
  assert.equal(updateBody.id, 'task-1');
  assert.equal(updateBody.projectId, 'project-1');
  assert.equal(updateBody.title, '更新标题');
  assert.equal(updateBody.priority, 5);
  assert.equal(updateBody.repeatFlag, 'RRULE:FREQ=WEEKLY;BYDAY=MO');

  // Completed tasks are queried by project and local time range.
  nextResponse = { status: 200, text: '[{"id":"done-1","status":2}]' };
  const completed = await api.getCompletedTasks(['p1', 'p2'], '2026-12-01T00:00:00+08:00', '2026-12-07T23:59:00+08:00');
  assert.equal(completed.length, 1);
  assert.equal(lastRequest.url.endsWith('/task/completed'), true);
  const completedBody = JSON.parse(lastRequest.body);
  assert.deepEqual(completedBody.projectIds, ['p1', 'p2']);
  assert.equal(completedBody.startDate.startsWith('2026-12-01'), true);

  // NOTE filtering and read operations are isolated to the selected NOTE project.
  nextResponse = { status: 200, text: '[{"id":"note-1","title":"NOTE A","kind":"NOTE","content":"hello"}]' };
  const notes = await api.getNotes('note-project');
  assert.equal(notes[0].kind, 'NOTE');
  assert.equal(lastRequest.url.endsWith('/task/filter'), true);
  assert.deepEqual(JSON.parse(lastRequest.body).kind, ['NOTE']);
  assert.deepEqual(JSON.parse(lastRequest.body).projectIds, ['note-project']);

  // NOTE creation and updates use the stable task API surface with kind=NOTE.
  nextResponse = { status: 200, text: '{"id":"note-2","kind":"NOTE"}' };
  const createdNote = await api.createNote({ title: 'New note', projectId: 'note-project', content: 'Body' });
  assert.equal(createdNote.id, 'note-2');
  assert.equal(JSON.parse(lastRequest.body).kind, 'NOTE');
  nextResponse = { status: 200, text: '' };
  await api.updateNote({ id: 'note-2', projectId: 'note-project', title: 'New note' }, 'Updated body', 'Renamed note');
  assert.equal(lastRequest.url.endsWith('/task/note-2'), true);
  assert.equal(JSON.parse(lastRequest.body).title, 'Renamed note');
  assert.equal(JSON.parse(lastRequest.body).content, 'Updated body');
  assert.equal(JSON.parse(lastRequest.body).kind, 'NOTE');
  nextResponse = { status: 200, text: '[{"id":"note-2","title":"Renamed note","content":"Updated body"}]' };
  const verifiedNote = await api.verifyNoteUpdate('note-project', 'note-2', 'Renamed note', 'Updated body');
  assert.equal(verifiedNote.id, 'note-2');
  await assert.rejects(() => api.verifyNoteUpdate('note-project', 'note-2', 'Wrong title', 'Updated body'), /不一致/);

  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(source, /vault\.delete\s*\(/, 'plugin must not delete user files');
  assert.match(source, /vault\.create\s*\(/, 'new imported NOTE and weekly report files may be created');
  assert.match(source, /lastSyncedHash/, 'NOTE sync records retain the last common content hash');
  assert.match(source, /lastSyncedTitle/, 'NOTE sync records retain the last common title');
  assert.match(source, /verifyNoteUpdate/, 'NOTE pushes are verified before advancing the sync baseline');
  assert.match(source, /本地与滴答笔记同时修改/, 'two-way NOTE conflicts are detected and preserved');
  assert.match(source, /buildRenamedNotePath/, 'remote NOTE title changes rename only the mapped file');
  assert.match(source, /records\.push\(record\)[\s\S]{0,300}saveSettings/, 'new NOTE path mappings are persisted immediately');
  assert.match(source, /hasUnsupportedNoteMarkdown/, 'unsupported Markdown blocks local-to-remote sync');
  assert.match(source, /dida:weekly-completed:start/, 'weekly archive only replaces its plugin-owned region');
  assert.match(source, /byProject/, 'weekly completed tasks are grouped by TickTick list');
  assert.match(source, /projectColor/, 'task display uses project-list color');
  assert.doesNotMatch(source, /renderSafetyFooter/, 'safety explanation footer is not rendered');
  assert.doesNotMatch(source, /renderMiniMonth/, 'mini calendar view has been removed');
  assert.match(source, /formatRepeatRule/, 'repeat rule is displayed');
  assert.match(source, /setSecret\(SECRET_KEY, token\)/, 'API token is stored under a fixed internal key');
  assert.match(source, /TOKEN_SETTINGS_URL/, 'token binding page link is present');
  assert.match(source, /attachTimeRangeCreation/, 'day/week drag-to-create interaction is wired');
  assert.match(source, /attachTaskDropTarget/, 'calendar date drop targets are wired');
  assert.match(source, /onLayoutReady/, 'startup background sync is deferred until workspace layout is ready');
  assert.match(source, /handleVaultRename/, 'vault rename updates taskNoteLinks and noteSyncRecords');
  assert.equal((source.match(/async refreshDescBaseline\s*\(/g) || []).length, 1, 'no duplicate refreshDescBaseline definition');
  assert.match(source, /class NotePickerModal extends FuzzySuggestModal/, 'linked note picker uses searchable FuzzySuggestModal');

  // CSS binds week/day time events to --dida-project-color and styles completed events, all-day bar, now-line and filter pills.
  const stylesSource = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(stylesSource, /\.dida-time-event\s*\{[^}]*var\(--dida-project-color/, 'time events use project list color');
  assert.match(stylesSource, /\.dida-time-event\.is-complete\s*\{/, 'completed time events have muted styling');
  assert.match(stylesSource, /\.dida-allday-chip\s*\{[^}]*var\(--dida-project-color/, 'all-day chips use project list color');
  assert.match(stylesSource, /\.dida-now-line\s*\{/, 'current-time indicator line is styled');
  assert.match(stylesSource, /\.dida-filter-pill/, 'project filter pills are styled');
  assert.match(stylesSource, /\.dida-filter-icon-btn/, 'compact toolbar filter icon button is styled');
  assert.match(stylesSource, /\.dida-chip-check/, 'week/day completion checkboxes are styled');
  assert.match(stylesSource, /\.dida-button-complete/, 'task modal complete button is styled');
  assert.match(stylesSource, /\.dida-sync-button\.is-syncing/, 'sync button loading animation is styled');

  // Cache compaction strips unused raw API metadata while preserving all rendered fields.
  const compactedProject = compactProjectForCache({ id: 'p1', name: '工作', color: '#34BAC5', kind: 'TASK', viewMode: 'list', groupId: 'g1', sortOrder: 123 });
  assert.deepEqual(compactedProject, { id: 'p1', name: '工作', color: '#34BAC5', kind: 'TASK', viewMode: 'list' });
  const compactedTask = compactTaskForCache({
    id: 't1', projectId: 'p1', title: '评审', desc: '', content: '正文',
    startDate: '2026-12-07T02:30:00.000+0000', dueDate: '2026-12-07T03:00:00.000+0000',
    isAllDay: false, priority: 3, tags: ['#工作', '复盘', '工作'],
    projectName: '工作', projectColor: '#34BAC5', _source: 'dida',
    etag: 'abc', etimestamp: 999, columnId: 'col1', focusSummaries: [1, 2], modifiedTime: '2026-12-07',
  });
  assert.equal(compactedTask.etag, undefined);
  assert.equal(compactedTask.focusSummaries, undefined);
  assert.equal(compactedTask.desc, undefined);
  assert.equal(compactedTask.content, '正文');
  assert.equal(compactedTask.projectColor, '#34BAC5');
  assert.deepEqual(compactedTask.tags, ['工作', '复盘']);

  // Helper mock DOM node to verify week/day view rendering applies list colors and multi-task slots.
  function createMockEl(tag = 'div', opts = {}) {
    const props = new Map();
    const classes = new Set(String(opts.cls || '').split(/\s+/).filter(Boolean));
    const el = {
      tagName: tag.toUpperCase(),
      textContent: opts.text ?? '',
      children: [],
      dataset: {},
      style: {
        setProperty: (k, v) => props.set(k, v),
        getPropertyValue: k => props.get(k) || '',
      },
      classList: { contains: c => classes.has(c) },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
      addClass(c) { String(c || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      removeClass(c) { classes.delete(c); },
      toggleClass(c, force) { force ? classes.add(c) : classes.delete(c); },
      setAttribute() {},
      setText(t) { this.textContent = String(t ?? ''); },
      addEventListener() {},
      empty() { this.children = []; },
      contains(target) { return target === this || this.children.some(child => child.contains(target)); },
      createEl(childTag, childOpts = {}) { const c = createMockEl(childTag, childOpts); this.children.push(c); return c; },
      createDiv(childOpts = {}) { return this.createEl('div', childOpts); },
      createSpan(childOpts = {}) { return this.createEl('span', childOpts); },
    };
    return el;
  }
  function findAllByClass(root, cls) {
    const out = [];
    const walk = node => {
      if (node.classList.contains(cls)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(root);
    return out;
  }

  // Test plugin indexing, week/day project colors, and non-blocking startup deferral.
  let savedDataPayload = null;
  const mockFiles = new Map();
  let layoutReadyCb = null;
  let requestCount = 0;
  const prevRequestUrl = Plugin.__test.DidaApiClient.prototype.request;
  Plugin.__test.DidaApiClient.prototype.request = async function () {
    requestCount++;
    return [];
  };
  try {
    const plugin = new Plugin();
    plugin.manifest = { id: 'dida-calendar', dir: '.obsidian/plugins/dida-calendar' };
    plugin.app = {
      secretStorage: { getSecret: () => 'dp_test-token' },
      workspace: { onLayoutReady: cb => { layoutReadyCb = cb; } },
      vault: {
        adapter: {
          exists: async p => mockFiles.has(p),
          read: async p => mockFiles.get(p),
          write: async (p, content) => { mockFiles.set(p, content); },
        },
      },
    };
    plugin.loadData = async () => ({
      selectedView: 'week',
      noteSyncProjectId: 'note-p',
      noteAutoSyncOnStartup: true,
      cachedProjects: [
        { id: 'p-teal', name: '工作', color: '#34BAC5', kind: 'TASK' },
        { id: 'p-red', name: '紧急', color: '#EF2D24', kind: 'TASK' },
      ],
      cachedTasks: [
        {
          id: 'task-a', projectId: 'p-teal', title: '任务A',
          startDate: toLocalIsoWithOffset('2026-12-07', '10:30'),
          dueDate: toLocalIsoWithOffset('2026-12-07', '11:00'),
          isAllDay: false, status: 0, projectColor: '#000000',
        },
        {
          id: 'task-b', projectId: 'p-red', title: '任务B',
          startDate: toLocalIsoWithOffset('2026-12-07', '10:45'),
          dueDate: toLocalIsoWithOffset('2026-12-07', '11:15'),
          isAllDay: false, status: 0, projectColor: '#EF2D24',
        },
        {
          id: 'task-done', projectId: 'p-teal', title: '已完成任务',
          startDate: toLocalIsoWithOffset('2026-12-07', '15:00'),
          dueDate: toLocalIsoWithOffset('2026-12-07', '15:30'),
          isAllDay: false, status: 2, completed: true, projectColor: '#34BAC5',
        },
        {
          id: 'task-allday', projectId: 'p-red', title: '全天任务',
          startDate: '2026-12-07', dueDate: '2026-12-07',
          isAllDay: true, status: 0, priority: 5, tags: ['重要', '复盘'], projectColor: '#EF2D24',
        },
      ],
      taskNoteLinks: { 'task-a': { path: 'old/note.md', title: 'note' } },
      noteSyncRecords: [{ noteId: 'n1', projectId: 'note-p', path: 'old/note.md', lastSyncedHash: '1', lastSyncedTitle: 'note' }],
    });
    plugin.saveData = async data => { savedDataPayload = data; };
    plugin.registerView = () => {};
    plugin.registerEvent = () => {};
    plugin.addSettingTab = () => {};
    plugin.addRibbonIcon = () => {};
    plugin.addCommand = () => {};
    plugin.addStatusBarItem = () => createMockEl('div');
    plugin.registerInterval = () => {};

    await plugin.onload();
    // onload must NOT launch remote sync before workspace.onLayoutReady fires.
    assert.equal(requestCount, 0, 'onload must defer remote sync until onLayoutReady');
    assert.equal(typeof layoutReadyCb, 'function');

    // Clean-settings startup must also defer reading cache.json out of onload().
    let cacheReadDuringOnload = 0;
    const coldPlugin = new Plugin();
    coldPlugin.manifest = { id: 'dida-calendar', dir: '.obsidian/plugins/dida-calendar' };
    coldPlugin.app = {
      secretStorage: { getSecret: () => '' },
      workspace: { onLayoutReady: () => {} },
      vault: {
        adapter: {
          exists: async () => true,
          read: async () => { cacheReadDuringOnload++; return '{"v":2,"payloadHash":"abc","cachedProjects":[],"cachedTasks":[]}'; },
          write: async () => {},
        },
      },
    };
    coldPlugin.loadData = async () => ({ selectedView: 'month' });
    coldPlugin.saveData = async () => {};
    coldPlugin.registerView = () => {};
    coldPlugin.registerEvent = () => {};
    coldPlugin.addSettingTab = () => {};
    coldPlugin.addRibbonIcon = () => {};
    coldPlugin.addCommand = () => {};
    coldPlugin.addStatusBarItem = () => createMockEl('div');
    coldPlugin.registerInterval = () => {};
    await coldPlugin.onload();
    assert.equal(cacheReadDuringOnload, 0, 'onload must not read cache.json during plugin load');
    await coldPlugin.ensureCacheLoaded();
    assert.equal(cacheReadDuringOnload, 1, 'ensureCacheLoaded reads cache.json on demand');

    // Legacy 'mini' saved view safely falls back to 'month'.
    plugin.settings.selectedView = 'mini';
    const fallbackView = new DidaCalendarView({}, plugin);
    assert.equal(fallbackView.mode, 'month', 'legacy mini view falls back to month');
    plugin.settings.selectedView = 'week';

    // Week view renders BOTH tasks in 10:30 slot with live project colors, completion checkboxes, mutes completed tasks, and renders all-day strip.
    const view = new DidaCalendarView({}, plugin);
    view.app = plugin.app;
    view.selectedDate = parseLocalDate('2026-12-07');
    view.displayDate = parseLocalDate('2026-12-07');

    const weekHost = createMockEl('div');
    view.renderWeek(weekHost);
    const weekEvents = findAllByClass(weekHost, 'dida-time-event');
    assert.equal(weekEvents.length, 3, 'week view renders all timed tasks including same-slot tasks');
    const eventTitle = el => findAllByClass(el, 'dida-time-event-title')[0]?.textContent;
    const weekA = weekEvents.find(el => eventTitle(el) === '任务A');
    const weekB = weekEvents.find(el => eventTitle(el) === '任务B');
    const weekDone = weekEvents.find(el => eventTitle(el) === '已完成任务');
    assert.equal(weekA.style.getPropertyValue('--dida-project-color'), '#34BAC5', 'week view prefers latest project color');
    assert.equal(weekB.style.getPropertyValue('--dida-project-color'), '#EF2D24', 'week view applies second project color');
    assert.equal(weekDone.classList.contains('is-complete'), true, 'week view marks completed tasks');
    assert.equal(weekDone.style.getPropertyValue('--dida-project-color'), '', 'completed tasks do not keep active project color');
    assert.equal(findAllByClass(weekHost, 'dida-chip-check').length, 4, 'week view renders completion checkboxes on all timed & all-day chips');
    const weekAllDay = findAllByClass(weekHost, 'dida-allday-chip');
    assert.equal(weekAllDay.length, 1, 'week view renders all-day task strip');
    assert.equal(weekAllDay[0].style.getPropertyValue('--dida-project-color'), '#EF2D24');
    assert.equal(findAllByClass(weekAllDay[0], 'dida-chip-check').length, 1, 'week all-day chip has completion checkbox');

    // Day view applies identical list colors, time prefix, completion checkboxes, all-day strip, and completed styling.
    const dayHost = createMockEl('div');
    view.renderDayTimeline(dayHost);
    const dayEvents = findAllByClass(dayHost, 'dida-time-event');
    assert.equal(dayEvents.length, 3);
    assert.equal(dayEvents.find(el => eventTitle(el) === '任务A').style.getPropertyValue('--dida-project-color'), '#34BAC5');
    assert.equal(dayEvents.find(el => eventTitle(el) === '任务B').style.getPropertyValue('--dida-project-color'), '#EF2D24');
    assert.equal(dayEvents.find(el => eventTitle(el) === '已完成任务').classList.contains('is-complete'), true);
    assert.equal(findAllByClass(dayHost, 'dida-time-event-time').length, 3, 'day view events show time range');
    assert.equal(findAllByClass(dayHost, 'dida-allday-chip').length, 1, 'day view renders all-day task strip');
    assert.equal(findAllByClass(dayHost, 'dida-chip-check').length, 4, 'day view renders completion checkboxes on all timed & all-day chips');

    // Month view renders completion checkboxes on task chips.
    const monthHost = createMockEl('div');
    view.renderMonth(monthHost);
    assert.ok(findAllByClass(monthHost, 'dida-month-full-check').length >= 3, 'month view renders completion checkboxes on chips');

    // Selected task list sorts incomplete before completed (all-day first), renders tags and marks high priority.
    const listHost = createMockEl('div');
    view.renderSelectedTasks(listHost);
    const rowTitles = findAllByClass(listHost, 'dida-task-title').map(el => el.textContent);
    assert.equal(rowTitles[0], '全天任务', 'all-day incomplete task sorts first');
    assert.equal(rowTitles[rowTitles.length - 1], '已完成任务', 'completed task sinks to bottom');
    assert.equal(findAllByClass(listHost, 'is-priority-high').length, 1, 'high-priority checkbox ring is applied');
    assert.deepEqual(findAllByClass(listHost, 'dida-task-tag').map(el => el.textContent), ['#重要', '#复盘'], 'task tags render as pills');

    // Collapsible project filter renders zero standalone rows when collapsed, integrates compact toggle in toolbar, and expands cleanly.
    const filterToggleHost = createMockEl('div');
    view.renderProjectFilterToggle(filterToggleHost);
    assert.equal(findAllByClass(filterToggleHost, 'dida-filter-icon-btn').length, 1, 'toolbar hosts compact list filter toggle icon');
    assert.equal(findAllByClass(filterToggleHost, 'dida-filter-indicator-dot').length, 0, 'no active dot when showing all lists');
    const filterHostCollapsed = createMockEl('div');
    view.renderProjectFilter(filterHostCollapsed);
    assert.equal(filterHostCollapsed.children.length, 0, 'collapsed list filter takes zero standalone vertical space');
    plugin.settings.projectFilterCollapsed = false;
    const filterHostExpanded = createMockEl('div');
    view.renderProjectFilter(filterHostExpanded);
    assert.equal(findAllByClass(filterHostExpanded, 'dida-filter-pill').length, 3, 'expanded list filter shows All + 2 lists');
    plugin.settings.projectFilterCollapsed = true;

    // Summary view renders filter bar, filters by tag/project/status, groups tasks and exports Markdown.
    plugin.settings.summaryFilter = { ...plugin.settings.summaryFilter, rangePreset: 'all', tag: '重要', status: 'all', groupBy: 'project' };
    const summaryHost = createMockEl('div');
    view.renderSummary(summaryHost);
    assert.equal(findAllByClass(summaryHost, 'dida-summary-select').length, 4, 'summary renders 4 filter dropdown pills');
    assert.equal(findAllByClass(summaryHost, 'dida-task-row').length, 1, 'summary tag filter matches tagged task');
    assert.equal(findAllByClass(summaryHost, 'dida-task-check').length, 1, 'summary view task rows have completion checkboxes');
    const summaryGroups = view.groupSummaryTasks(plugin.settings.cachedTasks, 'tag');
    assert.equal(summaryGroups.some(g => g.title === '#重要'), true, 'summary groups tasks by tag');
    const summaryMd = view.buildSummaryMarkdown('工作摘要', { label: '全部日期' }, plugin.settings.summaryFilter, summaryGroups, 4, 1);
    assert.match(summaryMd, /## 工作摘要（全部日期）/, 'markdown summary includes title and range');
    assert.match(summaryMd, /#重要/, 'markdown summary preserves task tags');

    // Project list filter isolates tasks, shows active indicator dot on toolbar icon, and resets cleanly.
    plugin.toggleProjectFilter('p-teal');
    const filterToggleActive = createMockEl('div');
    view.renderProjectFilterToggle(filterToggleActive);
    assert.equal(findAllByClass(filterToggleActive, 'dida-filter-indicator-dot').length, 1, 'active list filter shows dot indicator on toolbar button');
    assert.equal(plugin.getTasksForDate('2026-12-07').every(t => t.projectId === 'p-teal'), true, 'filter shows only selected list');
    assert.equal(plugin.getAllDayTasksForDate('2026-12-07').length, 0, 'all-day task from hidden list is filtered out');
    plugin.toggleProjectFilter('');
    assert.equal(plugin.getTasksForDate('2026-12-07').length, 4, 'clearing filter restores all tasks');

    // Custom views & built-in view customization work end-to-end.
    const savedCustom = await plugin.saveCustomView({ name: '重要待办', pinned: true, rangePreset: 'week', tag: '重要', status: 'open', groupBy: 'project' });
    await plugin.setVisibleViews(['month', 'summary']);
    const customTabs = plugin.getVisibleViewTabs();
    assert.deepEqual(customTabs.map(t => t.id), ['month', 'summary', `custom:${savedCustom.id}`], 'visible tabs include customized builtins + pinned custom view');
    await plugin.deleteCustomView(savedCustom.id);
    assert.deepEqual(plugin.getVisibleViewTabs().map(t => t.id), ['month', 'summary'], 'deleting custom view removes its pinned tab');
    await plugin.setVisibleViews(['day', 'week', 'month', 'summary']);

    // Vault rename updates both taskNoteLinks and noteSyncRecords.
    const fakeTFile = Object.assign(new StubBase(), { path: 'new/renamed.md', basename: 'renamed' });
    await plugin.handleVaultRename(fakeTFile, 'old/note.md');
    assert.equal(plugin.settings.taskNoteLinks['task-a'].path, 'new/renamed.md');
    assert.equal(plugin.settings.taskNoteLinks['task-a'].title, 'renamed');
    assert.equal(plugin.settings.noteSyncRecords[0].path, 'new/renamed.md');

    // saveSettings excludes cachedTasks & cachedProjects so data.json stays tiny.
    await plugin.saveSettings();
    assert.equal('cachedTasks' in savedDataPayload, false, 'data.json must not store cachedTasks');
    assert.equal('cachedProjects' in savedDataPayload, false, 'data.json must not store cachedProjects');

    // saveCache writes compact JSON to cache.json and skips identical rewrites.
    const wroteFirst = await plugin.saveCache();
    assert.equal(wroteFirst, true);
    assert.equal(mockFiles.has('.obsidian/plugins/dida-calendar/cache.json'), true);
    const wroteSecond = await plugin.saveCache();
    assert.equal(wroteSecond, false, 'identical cache payload skips redundant disk write');

    // Completing a task via plugin.completeTask updates cached state, timestamp, and refreshes views.
    let refreshHits = 0;
    plugin.viewRefreshers.add(() => { refreshHits++; });
    const targetTask = plugin.settings.cachedTasks.find(t => t.id === 'task-a');
    const completedOk = await plugin.completeTask(targetTask);
    assert.equal(completedOk, true, 'completeTask succeeds for open task');
    assert.equal(targetTask.status, 2);
    assert.equal(targetTask.completed, true);
    assert.ok(targetTask.completedTime, 'completeTask records completedTime');
    assert.equal(refreshHits, 1, 'completeTask refreshes views');
    const repeatedComplete = await plugin.completeTask(targetTask);
    assert.equal(repeatedComplete, false, 'completeTask ignores already completed task');

    // Concurrent refreshFromRemote calls share one in-flight request.
    const beforeSyncReq = requestCount;
    await Promise.all([plugin.refreshFromRemote(false), plugin.refreshFromRemote(false)]);
    assert.equal(requestCount - beforeSyncReq, 1, 'concurrent syncs coalesce into a single remote fetch');
  } finally {
    Plugin.__test.DidaApiClient.prototype.request = prevRequestUrl;
  }

  console.log('Smoke tests passed: ISO week boundaries, timezone-safe task movement, empty-body responses, completed-task grouping, NOTE read/create/update/verification, title/path mapping, recurrence formatting, unsupported Markdown protection, weekly archive isolation, week/day project colors, cache separation and deferred startup sync.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
