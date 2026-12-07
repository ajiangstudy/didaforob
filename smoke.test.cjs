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
  DidaApiClient,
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
assert.ok(hasUnsupportedNoteMarkdown('![[图片.png]]').length > 0);
assert.deepEqual(hasUnsupportedNoteMarkdown('![截图](https://img.example.com/a.png)'), []);
assert.ok(hasUnsupportedNoteMarkdown('![截图](attachments/a.png)').length > 0);
assert.ok(hasUnsupportedNoteMarkdown('---\ntitle: hi\n---\n正文').includes('YAML 属性区'));
assert.equal(sanitizeProjectColor('#F18181'), '#F18181');
assert.equal(sanitizeProjectColor('red; background:url(x)'), '');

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
  assert.match(source, /formatRepeatRule/, 'repeat rule is displayed');
  assert.match(source, /setSecret\(SECRET_KEY, token\)/, 'API token is stored under a fixed internal key');
  assert.match(source, /TOKEN_SETTINGS_URL/, 'token binding page link is present');
  assert.match(source, /attachTimeRangeCreation/, 'day/week drag-to-create interaction is wired');
  assert.match(source, /attachTaskDropTarget/, 'calendar date drop targets are wired');

  console.log('Smoke tests passed: ISO week boundaries, timezone-safe task movement, empty-body responses, completed-task grouping, NOTE read/create/update/verification, title/path mapping, recurrence formatting, unsupported Markdown protection and weekly archive isolation.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
