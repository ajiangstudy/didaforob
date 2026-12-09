const {
  Plugin,
  ItemView,
  PluginSettingTab,
  Setting,
  Modal,
  FuzzySuggestModal,
  Notice,
  TFile,
  normalizePath,
  requestUrl,
} = require('obsidian');

const VIEW_TYPE = 'dida-calendar-view';
const SECRET_KEY = 'dida-for-obsidian-api-token';
const TOKEN_SETTINGS_URL = 'https://dida365.com/webapp/#q/all/tasks?modalType=settings';
const BUILTIN_VIEWS = [
  { id: 'day', label: '日', fullName: '日视图' },
  { id: 'week', label: '周', fullName: '周视图' },
  { id: 'month', label: '月', fullName: '月视图' },
  { id: 'summary', label: '摘要', fullName: '摘要视图' },
];
const DEFAULT_SUMMARY_FILTER = {
  rangePreset: 'week',
  customStart: '',
  customEnd: '',
  projectId: '',
  tag: '',
  status: 'all',
  priority: 'all',
  groupBy: 'project',
  showDesc: true,
  activePresetId: '',
};
const DEFAULT_SETTINGS = {
  region: 'dida365',
  tokenSecretName: '', // legacy key from v0.1.0; migrated to the fixed internal secret key
  weeklyFolder: '工作管理/周报',
  weeklyNameTemplate: '{weekYear}W{weekNo}-{suffix}',
  weeklyDefaultSuffix: '本周复盘',
  noteSyncProjectId: '',
  noteSyncFolder: '滴答同步/笔记',
  noteSyncRecords: [],
  lastNoteSyncAt: '',
  noteAutoSyncOnStartup: true,
  noteAutoSyncMinutes: 0,
  selectedView: 'month',
  visibleViews: ['day', 'week', 'month', 'summary'],
  customViews: [],
  summaryFilter: { ...DEFAULT_SUMMARY_FILTER },
  projectFilterCollapsed: true,
  selectedProjectIds: [],
  lastSelectedDate: '',
  taskNoteLinks: {},
  cachedProjects: [],
  cachedTasks: [],
  lastSuccessfulSync: '',
};

const API_BASES = {
  dida365: 'https://api.dida365.com/open/v1',
  ticktick: 'https://api.ticktick.com/open/v1',
};

function localDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function calendarDateKey(value) {
  // The calendar date a task sits on. Dida expresses all-day dates as the
  // user's local midnight in UTC (e.g. 2026-12-09T16:00:00.000+0000 for a
  // +08:00 user), so instants must be converted to local time; slicing the
  // raw string anchored them one day early. Date-only strings are already
  // calendar dates and must not pass through new Date() (it parses them as
  // UTC midnight, which shifts them in negative-offset timezones).
  if (!value) return '';
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
  return localDateString(date);
}

function getTaskCalendarDate(task) {
  // A task is primarily anchored to its due date; startDate is the fallback.
  return calendarDateKey(task?.dueDate || task?.startDate);
}

function taskDateRange(task) {
  const startKey = calendarDateKey(task?.startDate || task?.dueDate);
  const endKey = calendarDateKey(task?.dueDate || task?.startDate);
  if (!startKey || !endKey) return null;
  return startKey <= endKey ? [startKey, endKey] : [endKey, startKey];
}

function taskIncludesDate(task, dateValue) {
  const range = taskDateRange(task);
  if (!range) return false;
  let key = '';
  if (dateValue instanceof Date) {
    if (Number.isNaN(dateValue.getTime())) return false;
    key = localDateString(dateValue);
  } else if (typeof dateValue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
    key = dateValue;
  } else {
    const parsed = parseLocalDate(dateValue);
    if (!parsed) return false;
    key = localDateString(parsed);
  }
  return key >= range[0] && key <= range[1];
}

function parseLocalDate(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function dateOnly(date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function addDays(date, amount) {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + amount);
  return copy;
}

function startOfIsoWeek(date) {
  const copy = dateOnly(date);
  const offset = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offset);
  return copy;
}

function getIsoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const year = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return { year, week, key: `${year}-W${String(week).padStart(2, '0')}` };
}

function formatDateLabel(date) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  return `${date.getMonth() + 1}月${date.getDate()}日 · 星期${weekdays[date.getDay()]}`;
}

// ---- 农历 / 节气 / 节日（月视图日期格标签） ----
// 数据表与 solarlunar / calendar.js 同源（公有领域惯例数据），覆盖 1900-2100。
const LUNAR_INFO = [
  0x04bd8 ,0x04ae0 ,0x0a570 ,0x054d5 ,0x0d260 ,0x0d950 ,0x16554 ,0x056a0 ,0x09ad0 ,0x055d2 ,//1900-1909
  0x04ae0 ,0x0a5b6 ,0x0a4d0 ,0x0d250 ,0x1d255 ,0x0b540 ,0x0d6a0 ,0x0ada2 ,0x095b0 ,0x14977 ,//1910-1919
  0x04970 ,0x0a4b0 ,0x0b4b5 ,0x06a50 ,0x06d40 ,0x1ab54 ,0x02b60 ,0x09570 ,0x052f2 ,0x04970 ,//1920-1929
  0x06566 ,0x0d4a0 ,0x0ea50 ,0x06e95 ,0x05ad0 ,0x02b60 ,0x186e3 ,0x092e0 ,0x1c8d7 ,0x0c950 ,//1930-1939
  0x0d4a0 ,0x1d8a6 ,0x0b550 ,0x056a0 ,0x1a5b4 ,0x025d0 ,0x092d0 ,0x0d2b2 ,0x0a950 ,0x0b557 ,//1940-1949
  0x06ca0 ,0x0b550 ,0x15355 ,0x04da0 ,0x0a5b0 ,0x14573 ,0x052b0 ,0x0a9a8 ,0x0e950 ,0x06aa0 ,//1950-1959
  0x0aea6 ,0x0ab50 ,0x04b60 ,0x0aae4 ,0x0a570 ,0x05260 ,0x0f263 ,0x0d950 ,0x05b57 ,0x056a0 ,//1960-1969
  0x096d0 ,0x04dd5 ,0x04ad0 ,0x0a4d0 ,0x0d4d4 ,0x0d250 ,0x0d558 ,0x0b540 ,0x0b6a0 ,0x195a6 ,//1970-1979
  0x095b0 ,0x049b0 ,0x0a974 ,0x0a4b0 ,0x0b27a ,0x06a50 ,0x06d40 ,0x0af46 ,0x0ab60 ,0x09570 ,//1980-1989
  0x04af5 ,0x04970 ,0x064b0 ,0x074a3 ,0x0ea50 ,0x06b58 ,0x05ac0 ,0x0ab60 ,0x096d5 ,0x092e0 ,//1990-1999
  0x0c960 ,0x0d954 ,0x0d4a0 ,0x0da50 ,0x07552 ,0x056a0 ,0x0abb7 ,0x025d0 ,0x092d0 ,0x0cab5 ,//2000-2009
  0x0a950 ,0x0b4a0 ,0x0baa4 ,0x0ad50 ,0x055d9 ,0x04ba0 ,0x0a5b0 ,0x15176 ,0x052b0 ,0x0a930 ,//2010-2019
  0x07954 ,0x06aa0 ,0x0ad50 ,0x05b52 ,0x04b60 ,0x0a6e6 ,0x0a4e0 ,0x0d260 ,0x0ea65 ,0x0d530 ,//2020-2029
  0x05aa0 ,0x076a3 ,0x096d0 ,0x04afb ,0x04ad0 ,0x0a4d0 ,0x1d0b6 ,0x0d250 ,0x0d520 ,0x0dd45 ,//2030-2039
  0x0b5a0 ,0x056d0 ,0x055b2 ,0x049b0 ,0x0a577 ,0x0a4b0 ,0x0aa50 ,0x1b255 ,0x06d20 ,0x0ada0 ,//2040-2049
  0x14b63 ,0x09370 ,0x049f8 ,0x04970 ,0x064b0 ,0x168a6 ,0x0ea50 ,0x06b20 ,0x1a6c4 ,0x0aae0 ,//2050-2059
  0x092e0 ,0x0d2e3 ,0x0c960 ,0x0d557 ,0x0d4a0 ,0x0da50 ,0x05d55 ,0x056a0 ,0x0a6d0 ,0x055d4 ,//2060-2069
  0x052d0 ,0x0a9b8 ,0x0a950 ,0x0b4a0 ,0x0b6a6 ,0x0ad50 ,0x055a0 ,0x0aba4 ,0x0a5b0 ,0x052b0 ,//2070-2079
  0x0b273 ,0x06930 ,0x07337 ,0x06aa0 ,0x0ad50 ,0x14b55 ,0x04b60 ,0x0a570 ,0x054e4 ,0x0d160 ,//2080-2089
  0x0e968 ,0x0d520 ,0x0daa0 ,0x16aa6 ,0x056d0 ,0x04ae0 ,0x0a9d4 ,0x0a4d0 ,0x0d150 ,0x0f252 ,//2090-2099
  0x0d520 ,//2100-2100
];

// 每年 24 节气的公历「日」速查表：每条 30 位十六进制按 5 位一组转十进制后，
// 以 1+2+1+2 位数字编码 4 个节气的日期（单数节气为个位日，双数节气为两位日）。
const LUNAR_TERM_INFO = [
  '9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e','97bcf97c3598082c95f8c965cc920f',//1900-1902
  '97bd0b06bdb0722c965ce1cfcc920f','b027097bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e',//1903-1905
  '97bcf97c359801ec95f8c965cc920f','97bd0b06bdb0722c965ce1cfcc920f','b027097bd097c36b0b6fc9274c91aa',//1906-1908
  '97b6b97bd19801ec9210c965cc920e','97bcf97c359801ec95f8c965cc920f','97bd0b06bdb0722c965ce1cfcc920f',//1909-1911
  'b027097bd097c36b0b6fc9274c91aa','9778397bd19801ec9210c965cc920e','97b6b97bd19801ec95f8c965cc920f',//1912-1914
  '97bd09801d98082c95f8e1cfcc920f','97bd097bd097c36b0b6fc9210c8dc2','9778397bd197c36c9210c9274c91aa',//1915-1917
  '97b6b97bd19801ec95f8c965cc920e','97bd09801d98082c95f8e1cfcc920f','97bd097bd097c36b0b6fc9210c8dc2',//1918-1920
  '9778397bd097c36c9210c9274c91aa','97b6b97bd19801ec95f8c965cc920e','97bcf97c3598082c95f8e1cfcc920f',//1921-1923
  '97bd097bd097c36b0b6fc9210c8dc2','9778397bd097c36c9210c9274c91aa','97b6b97bd19801ec9210c965cc920e',//1924-1926
  '97bcf97c3598082c95f8c965cc920f','97bd097bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa',//1927-1929
  '97b6b97bd19801ec9210c965cc920e','97bcf97c3598082c95f8c965cc920f','97bd097bd097c35b0b6fc920fb0722',//1930-1932
  '9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e','97bcf97c359801ec95f8c965cc920f',//1933-1935
  '97bd097bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e',//1936-1938
  '97bcf97c359801ec95f8c965cc920f','97bd097bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa',//1939-1941
  '97b6b97bd19801ec9210c965cc920e','97bcf97c359801ec95f8c965cc920f','97bd097bd07f595b0b6fc920fb0722',//1942-1944
  '9778397bd097c36b0b6fc9210c8dc2','9778397bd19801ec9210c9274c920e','97b6b97bd19801ec95f8c965cc920f',//1945-1947
  '97bd07f5307f595b0b0bc920fb0722','7f0e397bd097c36b0b6fc9210c8dc2','9778397bd097c36c9210c9274c920e',//1948-1950
  '97b6b97bd19801ec95f8c965cc920f','97bd07f5307f595b0b0bc920fb0722','7f0e397bd097c36b0b6fc9210c8dc2',//1951-1953
  '9778397bd097c36c9210c9274c91aa','97b6b97bd19801ec9210c965cc920e','97bd07f1487f595b0b0bc920fb0722',//1954-1956
  '7f0e397bd097c36b0b6fc9210c8dc2','9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e',//1957-1959
  '97bcf7f1487f595b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa',//1960-1962
  '97b6b97bd19801ec9210c965cc920e','97bcf7f1487f595b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722',//1963-1965
  '9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e','97bcf7f1487f531b0b0bb0b6fb0722',//1966-1968
  '7f0e397bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa','97b6b97bd19801ec9210c965cc920e',//1969-1971
  '97bcf7f1487f531b0b0bb0b6fb0722','7f0e397bd07f595b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa',//1972-1974
  '97b6b97bd19801ec9210c9274c920e','97bcf7f0e47f531b0b0bb0b6fb0722','7f0e397bd07f595b0b0bc920fb0722',//1975-1977
  '9778397bd097c36b0b6fc9210c91aa','97b6b97bd197c36c9210c9274c920e','97bcf7f0e47f531b0b0bb0b6fb0722',//1978-1980
  '7f0e397bd07f595b0b0bc920fb0722','9778397bd097c36b0b6fc9210c8dc2','9778397bd097c36c9210c9274c920e',//1981-1983
  '97b6b7f0e47f531b0723b0b6fb0722','7f0e37f5307f595b0b0bc920fb0722','7f0e397bd097c36b0b6fc9210c8dc2',//1984-1986
  '9778397bd097c36b0b70c9274c91aa','97b6b7f0e47f531b0723b0b6fb0721','7f0e37f1487f595b0b0bb0b6fb0722',//1987-1989
  '7f0e397bd097c35b0b6fc9210c8dc2','9778397bd097c36b0b6fc9274c91aa','97b6b7f0e47f531b0723b0b6fb0721',//1990-1992
  '7f0e27f1487f595b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa',//1993-1995
  '97b6b7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722',//1996-1998
  '9778397bd097c36b0b6fc9274c91aa','97b6b7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722',//1999-2001
  '7f0e397bd097c35b0b6fc920fb0722','9778397bd097c36b0b6fc9274c91aa','97b6b7f0e47f531b0723b0b6fb0721',//2002-2004
  '7f0e27f1487f531b0b0bb0b6fb0722','7f0e397bd07f595b0b0bc920fb0722','9778397bd097c36b0b6fc9274c91aa',//2005-2007
  '97b6b7f0e47f531b0723b0787b0721','7f0e27f0e47f531b0b0bb0b6fb0722','7f0e397bd07f595b0b0bc920fb0722',//2008-2010
  '9778397bd097c36b0b6fc9210c91aa','97b6b7f0e47f149b0723b0787b0721','7f0e27f0e47f531b0723b0b6fb0722',//2011-2013
  '7f0e397bd07f595b0b0bc920fb0722','9778397bd097c36b0b6fc9210c8dc2','977837f0e37f149b0723b0787b0721',//2014-2016
  '7f07e7f0e47f531b0723b0b6fb0722','7f0e37f5307f595b0b0bc920fb0722','7f0e397bd097c35b0b6fc9210c8dc2',//2017-2019
  '977837f0e37f14998082b0787b0721','7f07e7f0e47f531b0723b0b6fb0721','7f0e37f1487f595b0b0bb0b6fb0722',//2020-2022
  '7f0e397bd097c35b0b6fc9210c8dc2','977837f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721',//2023-2025
  '7f0e27f1487f531b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722','977837f0e37f14998082b0787b06bd',//2026-2028
  '7f07e7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722','7f0e397bd097c35b0b6fc920fb0722',//2029-2031
  '977837f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722',//2032-2034
  '7f0e397bd07f595b0b0bc920fb0722','977837f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721',//2035-2037
  '7f0e27f1487f531b0b0bb0b6fb0722','7f0e397bd07f595b0b0bc920fb0722','977837f0e37f14998082b0787b06bd',//2038-2040
  '7f07e7f0e47f149b0723b0787b0721','7f0e27f0e47f531b0b0bb0b6fb0722','7f0e397bd07f595b0b0bc920fb0722',//2041-2043
  '977837f0e37f14998082b0723b06bd','7f07e7f0e37f149b0723b0787b0721','7f0e27f0e47f531b0723b0b6fb0722',//2044-2046
  '7f0e397bd07f595b0b0bc920fb0722','977837f0e37f14898082b0723b02d5','7ec967f0e37f14998082b0787b0721',//2047-2049
  '7f07e7f0e47f531b0723b0b6fb0722','7f0e37f1487f595b0b0bb0b6fb0722','7f0e37f0e37f14898082b0723b02d5',//2050-2052
  '7ec967f0e37f14998082b0787b0721','7f07e7f0e47f531b0723b0b6fb0722','7f0e37f1487f531b0b0bb0b6fb0722',//2053-2055
  '7f0e37f0e37f14898082b0723b02d5','7ec967f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721',//2056-2058
  '7f0e37f1487f531b0b0bb0b6fb0722','7f0e37f0e37f14898082b072297c35','7ec967f0e37f14998082b0787b06bd',//2059-2061
  '7f07e7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722','7f0e37f0e37f14898082b072297c35',//2062-2064
  '7ec967f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722',//2065-2067
  '7f0e37f0e366aa89801eb072297c35','7ec967f0e37f14998082b0787b06bd','7f07e7f0e47f149b0723b0787b0721',//2068-2070
  '7f0e27f1487f531b0b0bb0b6fb0722','7f0e37f0e366aa89801eb072297c35','7ec967f0e37f14998082b0723b06bd',//2071-2073
  '7f07e7f0e47f149b0723b0787b0721','7f0e27f0e47f531b0723b0b6fb0722','7f0e37f0e366aa89801eb072297c35',//2074-2076
  '7ec967f0e37f14998082b0723b06bd','7f07e7f0e37f14998083b0787b0721','7f0e27f0e47f531b0723b0b6fb0722',//2077-2079
  '7f0e37f0e366aa89801eb072297c35','7ec967f0e37f14898082b0723b02d5','7f07e7f0e37f14998082b0787b0721',//2080-2082
  '7f07e7f0e47f531b0723b0b6fb0722','7f0e36665b66aa89801e9808297c35','665f67f0e37f14898082b0723b02d5',//2083-2085
  '7ec967f0e37f14998082b0787b0721','7f07e7f0e47f531b0723b0b6fb0722','7f0e36665b66a449801e9808297c35',//2086-2088
  '665f67f0e37f14898082b0723b02d5','7ec967f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721',//2089-2091
  '7f0e36665b66a449801e9808297c35','665f67f0e37f14898082b072297c35','7ec967f0e37f14998082b0787b06bd',//2092-2094
  '7f07e7f0e47f531b0723b0b6fb0721','7f0e26665b66a449801e9808297c35','665f67f0e37f1489801eb072297c35',//2095-2097
  '7ec967f0e37f14998082b0787b06bd','7f07e7f0e47f531b0723b0b6fb0721','7f0e27f1487f531b0b0bb0b6fb0722',//2098-2100
];

const LUNAR_MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'];
const LUNAR_DAY_NAMES = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
const SOLAR_TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
const SOLAR_FESTIVALS = { '1-1': '元旦', '2-14': '情人节', '3-8': '妇女节', '3-12': '植树节', '4-1': '愚人节', '5-1': '劳动节', '5-4': '青年节', '6-1': '儿童节', '7-1': '建党节', '8-1': '建军节', '9-10': '教师节', '10-1': '国庆节', '12-24': '平安夜', '12-25': '圣诞节' };
const LUNAR_FESTIVALS = { '1-1': '春节', '1-15': '元宵节', '2-2': '龙抬头', '5-5': '端午节', '7-7': '七夕节', '8-15': '中秋节', '9-9': '重阳节', '12-8': '腊八节' };

function lunarLeapMonth(year) {
  return LUNAR_INFO[year - 1900] & 0xf;
}

function lunarLeapDays(year) {
  return lunarLeapMonth(year) ? ((LUNAR_INFO[year - 1900] & 0x10000) ? 30 : 29) : 0;
}

function lunarMonthDays(year, month) {
  return (LUNAR_INFO[year - 1900] & (0x10000 >> month)) ? 30 : 29;
}

function lunarYearDays(year) {
  let sum = 348;
  for (let bit = 0x8000; bit > 0x8; bit >>= 1) sum += (LUNAR_INFO[year - 1900] & bit) ? 1 : 0;
  return sum + lunarLeapDays(year);
}

function solarTermDay(year, n) {
  // n: 1-24（1=小寒 … 24=冬至），返回该节气落在当月的第几日；超出数据范围返回 -1。
  const table = LUNAR_TERM_INFO[year - 1900];
  if (!table) return -1;
  const group = Math.floor((n - 1) / 4);
  const decimal = parseInt('0x' + table.slice(group * 5, group * 5 + 5), 16).toString();
  const offsets = [[0, 1], [1, 2], [3, 1], [4, 2]];
  const [start, length] = offsets[(n - 1) % 4];
  return parseInt(decimal.slice(start, start + length), 10);
}

function solarTermName(date) {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (day === solarTermDay(date.getFullYear(), month * 2 - 1)) return SOLAR_TERM_NAMES[(month - 1) * 2];
  if (day === solarTermDay(date.getFullYear(), month * 2)) return SOLAR_TERM_NAMES[(month - 1) * 2 + 1];
  return '';
}

function solarToLunar(date) {
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  if (utc < Date.UTC(1901, 0, 1) || utc > Date.UTC(2099, 11, 31)) return null;
  let offset = Math.floor((utc - Date.UTC(1900, 0, 31)) / 86400000);
  let temp = 0;
  let i = 1900;
  for (; i < 2101 && offset > 0; i++) {
    temp = lunarYearDays(i);
    offset -= temp;
  }
  if (offset < 0) {
    offset += temp;
    i--;
  }
  const year = i;
  const leap = lunarLeapMonth(year);
  let isLeap = false;
  for (i = 1; i < 13 && offset > 0; i++) {
    if (leap > 0 && i === leap + 1 && !isLeap) {
      --i;
      isLeap = true;
      temp = lunarLeapDays(year);
    } else {
      temp = lunarMonthDays(year, i);
    }
    if (isLeap && i === leap + 1) isLeap = false;
    offset -= temp;
  }
  if (offset === 0 && leap > 0 && i === leap + 1) {
    if (isLeap) {
      isLeap = false;
    } else {
      isLeap = true;
      --i;
    }
  }
  if (offset < 0) {
    offset += temp;
    --i;
  }
  return { year, month: i, day: offset + 1, isLeap };
}

function lunarDayLabel(date) {
  // 月视图日期格右上角的标签：公历节日 > 农历节日/除夕 > 节气 > 农历月名（初一）> 农历日。
  const solarKey = `${date.getMonth() + 1}-${date.getDate()}`;
  if (SOLAR_FESTIVALS[solarKey]) return { text: SOLAR_FESTIVALS[solarKey], type: 'festival' };
  const lunar = solarToLunar(date);
  if (!lunar) return { text: '', type: 'day' };
  const lunarKey = `${lunar.month}-${lunar.day}`;
  if (!lunar.isLeap && LUNAR_FESTIVALS[lunarKey]) return { text: LUNAR_FESTIVALS[lunarKey], type: 'festival' };
  if (!lunar.isLeap && lunar.month === 12 && lunar.day === lunarMonthDays(lunar.year, 12)) return { text: '除夕', type: 'festival' };
  const term = solarTermName(date);
  if (term) return { text: term, type: 'term' };
  if (lunar.day === 1) return { text: `${lunar.isLeap ? '闰' : ''}${LUNAR_MONTH_NAMES[lunar.month - 1]}`, type: 'month' };
  return { text: LUNAR_DAY_NAMES[lunar.day - 1], type: 'day' };
}

function toLocalIsoWithOffset(dateValue, timeValue) {
  const date = new Date(`${dateValue}T${timeValue || '00:00'}:00`);
  if (Number.isNaN(date.getTime())) throw new Error('日期或时间格式无效。');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:00${offset}`;
}

function allDayIso(dateKey) {
  // Dida stores an all-day task for calendar date D as D 00:00 in the user's
  // local timezone expressed in UTC (e.g. 2026-12-09T16:00:00.000+0000 for a
  // +08:00 user). Sending local midnight with a local offset instead made
  // every save land one day in the past.
  const localMidnight = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(localMidnight.getTime())) throw new Error('日期格式无效。');
  return `${localMidnight.toISOString().slice(0, 23)}+0000`;
}

function timePart(value) {
  if (!value) return '';
  const match = String(value).match(/T(\d{2}:\d{2})/);
  return match ? match[1] : '';
}

function taskLocalParts(value, isAllDay) {
  // Modal inputs must show exactly what the task list shows. Instants are
  // converted to local time (Dida stores all-day dates as local midnight in
  // UTC); date-only strings are calendar dates and stay as-is.
  if (!value) return null;
  const raw = String(value);
  const fallback = () => {
    const parsed = parseLocalDate(raw);
    return parsed ? { date: localDateString(parsed), time: timePart(raw) } : null;
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return fallback();
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return fallback();
  const pad = number => String(number).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: isAllDay ? '' : `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

function shiftIsoDateTime(value, dayOffset) {
  if (!value) return value;
  const date = parseLocalDate(value);
  if (!date) return value;
  date.setDate(date.getDate() + dayOffset);
  return toLocalIsoWithOffset(localDateString(date), timePart(value) || '00:00');
}

function localDateTimeInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dateTimeInputToIso(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
  if (!match) throw new Error('任务时间格式无效。');
  return toLocalIsoWithOffset(match[1], match[2]);
}

function formatRepeatRule(rule) {
  const raw = String(rule || '').trim();
  if (!raw) return '';
  const normalized = raw.replace(/^RRULE:/i, '');
  const parts = Object.fromEntries(normalized.split(';').map(part => {
    const index = part.indexOf('=');
    return index > 0 ? [part.slice(0, index).toUpperCase(), part.slice(index + 1)] : ['', ''];
  }).filter(entry => entry[0]));
  const freq = String(parts.FREQ || '').toUpperCase();
  const interval = Math.max(1, Number(parts.INTERVAL || 1));
  const unit = { DAILY: '天', WEEKLY: '周', MONTHLY: '个月', YEARLY: '年' }[freq];
  if (!unit) return raw;
  let label = interval === 1 ? ({ DAILY: '每天', WEEKLY: '每周', MONTHLY: '每月', YEARLY: '每年' }[freq]) : `每 ${interval}${unit}`;
  if (freq === 'WEEKLY' && parts.BYDAY) {
    const days = { MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六', SU: '日' };
    const names = parts.BYDAY.split(',').map(value => value.replace(/^[+-]?\d+/, '').toUpperCase()).map(value => days[value]).filter(Boolean);
    if (names.length) label += `（周${names.join('、')}）`;
  }
  if (freq === 'MONTHLY' && parts.BYMONTHDAY) label += `（每月${parts.BYMONTHDAY}日）`;
  if (parts.COUNT) label += `，共 ${parts.COUNT} 次`;
  if (parts.UNTIL) label += `，至 ${parts.UNTIL.slice(0, 10)}`;
  return label;
}

function hashText(value) {
  const source = String(value ?? '').replace(/\r\n/g, '\n');
  let hash = 2166136261;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function hasUnsupportedNoteMarkdown(content) {
  const source = String(content || '');
  const checks = [
    [/!\[\[/, 'Obsidian 嵌入'],
    [/(?<!\!)\[\[[^\]]+\]\]/, 'Obsidian 双链'],
    // Image-host (http/https) links are lossless text and sync fine; only
    // local-path images would break on the Dida side, so those still block.
    [/!\[[^\]]*\]\((?!https?:\/\/)[^)]*\)/, 'Markdown 图片'],
    [/<\/?[a-z][^>]*>/i, 'HTML 标签'],
    [/^\s*>\s*\[!/m, 'Callout'],
    [/^\s*```/m, '代码块'],
    [/^\s*\|.*\|\s*$/m, 'Markdown 表格'],
    [/<%[\s\S]*?%>/, 'Templater 语法'],
    [/^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, 'YAML 属性区'],
    [/^\s*%%[\s\S]*?%%/m, 'Obsidian 注释块'],
  ];
  return checks.filter(([pattern]) => pattern.test(source)).map(([, label]) => label);
}

function sanitizeProjectColor(value) {
  const color = String(value || '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(color) ? color : '';
}

function normalizeTaskTags(value) {
  let rawList = [];
  if (Array.isArray(value)) {
    rawList = value;
  } else if (typeof value === 'string') {
    rawList = value.split(/[,，、\s]+/);
  }
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = String(item ?? '').trim().replace(/^#+/, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function resolveSummaryDateRange(filter, anchorDate = new Date()) {
  const today = dateOnly(anchorDate);
  const preset = filter?.rangePreset || 'week';
  if (preset === 'all') {
    return { startKey: '', endKey: '', label: '全部日期' };
  }
  let start = today;
  let end = today;
  if (preset === 'today') {
    start = today;
    end = today;
  } else if (preset === 'week') {
    start = startOfIsoWeek(today);
    end = addDays(start, 6);
  } else if (preset === 'last7') {
    start = addDays(today, -6);
    end = today;
  } else if (preset === 'month') {
    start = new Date(today.getFullYear(), today.getMonth(), 1);
    end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  } else if (preset === 'lastMonth') {
    start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    end = new Date(today.getFullYear(), today.getMonth(), 0);
  } else if (preset === 'custom') {
    const parsedStart = parseLocalDate(filter?.customStart) || startOfIsoWeek(today);
    const parsedEnd = parseLocalDate(filter?.customEnd) || today;
    if (parsedStart <= parsedEnd) {
      start = parsedStart;
      end = parsedEnd;
    } else {
      start = parsedEnd;
      end = parsedStart;
    }
  }
  const startKey = localDateString(start);
  const endKey = localDateString(end);
  const fmt = d => `${d.getMonth() + 1}月${d.getDate()}日`;
  const label = startKey === endKey ? fmt(start) : `${fmt(start)} - ${fmt(end)}`;
  return { startKey, endKey, label };
}

function taskMatchesSummaryRange(task, startKey, endKey) {
  if (!startKey || !endKey) return true;
  const range = taskDateRange(task);
  if (range && range[1] >= startKey && range[0] <= endKey) return true;
  const completedKey = calendarDateKey(task?.completedTime);
  if (completedKey && completedKey >= startKey && completedKey <= endKey) return true;
  return false;
}

function compactProjectForCache(project) {
  if (!project || !project.id) return null;
  const slim = { id: project.id };
  if (project.name) slim.name = project.name;
  const color = sanitizeProjectColor(project.color);
  if (color) slim.color = color;
  if (project.kind) slim.kind = project.kind;
  if (project.viewMode) slim.viewMode = project.viewMode;
  if (project.closed) slim.closed = true;
  return slim;
}

function compactTaskForCache(task) {
  if (!task || !task.id) return null;
  const slim = { id: task.id };
  if (task.projectId) slim.projectId = task.projectId;
  if (task.title) slim.title = task.title;
  if (typeof task.desc === 'string' && task.desc) slim.desc = task.desc;
  if (typeof task.content === 'string' && task.content && task.content !== slim.desc) slim.content = task.content;
  if (task.startDate) slim.startDate = task.startDate;
  if (task.dueDate) slim.dueDate = task.dueDate;
  if (task.completedTime) slim.completedTime = task.completedTime;
  if (task.timeZone) slim.timeZone = task.timeZone;
  if (typeof task.isAllDay === 'boolean') slim.isAllDay = task.isAllDay;
  if (task.priority) slim.priority = Number(task.priority);
  if (task.repeatFlag) slim.repeatFlag = task.repeatFlag;
  if (task.status) slim.status = Number(task.status);
  if (task.completed === true) slim.completed = true;
  const tags = normalizeTaskTags(task.tags);
  if (tags.length) slim.tags = tags;
  if (task.projectName) slim.projectName = task.projectName;
  const color = sanitizeProjectColor(task.projectColor);
  if (color) slim.projectColor = color;
  if (task._source) slim._source = task._source;
  return slim;
}

function formatCompletionTime(value) {
  if (!value) return '完成日期未提供';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function openTokenSettings(region = 'dida365') {
  const url = region === 'ticktick'
    ? 'https://ticktick.com/webapp/#q/all/tasks?modalType=settings'
    : TOKEN_SETTINGS_URL;
  window.open(url, '_blank', 'noopener');
}

function escapePathSegment(value) {
  return String(value || '').replace(/[\\/:*?"<>|]/g, '-').trim() || '周报';
}

function safeText(parent, tag, text, className) {
  const el = parent.createEl(tag, { text: String(text ?? '') });
  if (className) el.className = className;
  return el;
}

function makeButton(parent, text, className, callback, title) {
  const button = parent.createEl('button', { text, cls: className || '' });
  button.type = 'button';
  if (title) button.setAttribute('aria-label', title);
  button.addEventListener('click', callback);
  return button;
}

class DidaApiClient {
  constructor(plugin) {
    this.plugin = plugin;
  }

  get baseUrl() {
    return API_BASES[this.plugin.settings.region] || API_BASES.dida365;
  }

  getToken() {
    const storage = this.plugin.app.secretStorage;
    if (!storage) return '';
    // The secret has one fixed internal key. Users only paste the dp_ token;
    // they never need to create or select a secret name.
    const direct = storage.getSecret(SECRET_KEY);
    if (direct) return direct;
    // Backward compatibility with the previous SecretComponent-based build.
    const legacyName = this.plugin.settings.tokenSecretName;
    return legacyName ? (storage.getSecret(legacyName) || '') : '';
  }

  async request(path, method = 'GET', body) {
    const token = this.getToken();
    if (!token) throw new Error('尚未配置 API 口令。请在插件设置中直接粘贴 dp_ 口令，或点击获取入口打开滴答清单设置。');
    const response = await requestUrl({
      url: `${this.baseUrl}${path}`,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      throw: false,
    });
    // requestUrl exposes response.text safely even when the API returns 200/201
    // with an empty body (for example, the official task-complete endpoint).
    // Do not read response.json first: its lazy parser throws on an empty body.
    let responseText = '';
    try { responseText = typeof response.text === 'string' ? response.text : ''; } catch (_) { responseText = ''; }
    if (response.status < 200 || response.status >= 300) {
      const detail = responseText.trim();
      if (response.status === 401 || response.status === 403) {
        throw new Error(`认证失败（HTTP ${response.status}）。请检查 API 口令或服务区域。`);
      }
      throw new Error(`滴答接口返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 240)}` : ''}`);
    }
    if (!responseText.trim()) return null; // 204 / 200 No Content is a successful response.
    try { return JSON.parse(responseText); } catch (error) {
      throw new Error(`滴答接口返回了无法解析的响应内容：${error.message}`);
    }
  }

  async getProjects() {
    const result = await this.request('/project');
    if (!Array.isArray(result)) throw new Error('清单接口返回格式异常：预期为数组。');
    return result;
  }

  async getProjectData(projectId) {
    return this.request(`/project/${encodeURIComponent(projectId)}/data`);
  }

  async loadAllTasks(projects) {
    const activeProjects = (projects || []).filter(p => p && p.id && !p.closed && String(p.kind || '').toUpperCase() !== 'NOTE' && String(p.viewMode || '').toLowerCase() !== 'note');
    const collected = [];
    const failures = [];
    // Moderate concurrency keeps sync fast while staying polite to the API.
    for (let i = 0; i < activeProjects.length; i += 6) {
      const batch = activeProjects.slice(i, i + 6);
      const results = await Promise.all(batch.map(async project => {
        try {
          const data = await this.getProjectData(project.id);
          return { project, data };
        } catch (error) {
          failures.push(`${project.name || project.id}: ${error.message}`);
          return null;
        }
      }));
      for (const result of results) {
        if (!result) continue;
        if (!result.data || !Array.isArray(result.data.tasks)) {
          throw new Error(`${result.project.name || result.project.id}: 任务接口返回格式异常，未提供 tasks 数组。`);
        }
        const tasks = result.data.tasks;
        for (const task of tasks) {
          if (!task || !task.id || task.kind === 'NOTE') continue;
          collected.push({
            ...task,
            projectId: task.projectId || result.project.id,
            projectName: result.project.name || '',
            projectColor: sanitizeProjectColor(result.project.color),
            _source: 'dida',
          });
        }
      }
    }
    if (failures.length) {
      throw new Error(`部分清单读取失败，已保留上次缓存，未用不完整数据覆盖。\n${failures.join('\n')}`);
    }
    return collected;
  }

  async createTask({ title, projectId, startDate, dueDate, isAllDay, priority, repeatFlag, desc, tags }) {
    const payload = { title, projectId, priority: Number(priority ?? 0) };
    if (startDate) payload.startDate = startDate;
    if (dueDate) payload.dueDate = dueDate;
    if (repeatFlag) payload.repeatFlag = repeatFlag;
    if (desc) { payload.desc = desc; payload.content = desc; }
    const cleanTags = normalizeTaskTags(tags);
    if (cleanTags.length) payload.tags = cleanTags;
    if (startDate || dueDate) {
      payload.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      payload.isAllDay = Boolean(isAllDay);
    }
    return this.request('/task', 'POST', payload);
  }

  async updateTask(task, changes) {
    if (!task.projectId || !task.id) throw new Error('任务缺少清单 ID 或任务 ID，无法修改。');
    const payload = { id: task.id, projectId: task.projectId, ...changes };
    return this.request(`/task/${encodeURIComponent(task.id)}`, 'POST', payload);
  }

  async completeTask(task) {
    if (!task.projectId || !task.id) throw new Error('任务缺少清单 ID 或任务 ID，无法完成。');
    // The documented endpoint returns 200/201 with No Content. No JSON body is sent.
    return this.request(`/project/${encodeURIComponent(task.projectId)}/task/${encodeURIComponent(task.id)}/complete`, 'POST');
  }

  async getCompletedTasks(projectIds, startDate, endDate) {
    const payload = { startDate, endDate };
    if (Array.isArray(projectIds) && projectIds.length) payload.projectIds = projectIds;
    const result = await this.request('/task/completed', 'POST', payload);
    if (Array.isArray(result)) return result;
    if (Array.isArray(result?.tasks)) return result.tasks;
    throw new Error('已完成任务接口返回格式异常，未更新周报。');
  }

  async getNotes(projectId) {
    if (!projectId) throw new Error('请先选择一个滴答笔记清单。');
    const result = await this.request('/task/filter', 'POST', {
      projectIds: [projectId], kind: ['NOTE'], status: [0, 2],
    });
    const normalize = items => items.filter(Boolean).map(item => ({ ...item, projectId: item.projectId || projectId, kind: item.kind || 'NOTE' }));
    if (Array.isArray(result)) return normalize(result);
    if (Array.isArray(result?.tasks)) return normalize(result.tasks);
    throw new Error('滴答 NOTE 接口返回格式异常，原有本地笔记未被修改。');
  }

  async verifyNoteUpdate(projectId, noteId, expectedTitle, expectedContent) {
    const notes = await this.getNotes(projectId);
    const updated = notes.find(item => item.id === noteId);
    if (!updated) throw new Error('更新请求已提交，但暂时无法从滴答读取该 NOTE；本地同步基准未前移，请稍后重试。');
    const body = typeof updated.content === 'string' ? updated.content : (typeof updated.desc === 'string' ? updated.desc : null);
    if (body === null) throw new Error('滴答未返回更新后的 NOTE 正文；本地同步基准未前移。');
    if (hashText(body) !== hashText(expectedContent) || String(updated.title || '') !== String(expectedTitle || '')) {
      throw new Error('滴答返回的 NOTE 与本次提交内容不一致；本地同步基准未前移，原文已保留。');
    }
    return updated;
  }

  async createNote({ title, projectId, content }) {
    if (!projectId || !title) throw new Error('创建滴答笔记缺少清单或标题。');
    return this.request('/task', 'POST', {
      title, projectId, content, desc: content, kind: 'NOTE', status: 0,
      isAllDay: true, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
  }

  async updateNote(note, content, title = note?.title) {
    if (!note?.id || !note?.projectId) throw new Error('滴答笔记缺少 ID 或所属清单，无法更新。');
    return this.request(`/task/${encodeURIComponent(note.id)}`, 'POST', {
      id: note.id, projectId: note.projectId, title,
      content, desc: content, kind: 'NOTE', status: note.status ?? 0,
      isAllDay: note.isAllDay ?? true,
      timeZone: note.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
  }
}

class DidaCalendarView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.mode = this.resolveInitialMode(plugin.settings.selectedView);
    this.selectedDate = parseLocalDate(plugin.settings.lastSelectedDate) || dateOnly(new Date());
    this.displayDate = new Date(this.selectedDate);
    this.root = null;
    this.syncBtn = null;
    this._timelineEl = null;
    this._lastScrollMode = null;
    this._savedScrollTop = null;
    this._summaryMoreOpen = false;
    this._collapsedSummaryGroups = new Set();
  }

  resolveInitialMode(saved) {
    if (['day', 'week', 'month', 'summary'].includes(saved)) return saved;
    if (typeof saved === 'string' && saved.startsWith('custom:')) {
      const id = saved.slice(7);
      if ((this.plugin.settings.customViews || []).some(v => v && v.id === id)) return saved;
    }
    return 'month';
  }

  isSummaryMode() {
    return this.mode === 'summary' || String(this.mode || '').startsWith('custom:');
  }

  getActiveCustomView() {
    if (!String(this.mode || '').startsWith('custom:')) return null;
    const id = this.mode.slice(7);
    return (this.plugin.settings.customViews || []).find(v => v && v.id === id) || null;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return '滴答日历'; }
  getIcon() { return 'check-circle'; }

  async onOpen() {
    this.plugin.viewRefreshers.add(this.refreshBound = () => this.scheduleRender());
    this.plugin.syncStateListeners?.add(this.syncStateBound = () => this.updateSyncButton());
    this.scheduleRender();
  }

  async onClose() {
    if (this.renderFrame !== undefined && this.renderFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = null;
    }
    if (this.refreshBound) this.plugin.viewRefreshers.delete(this.refreshBound);
    if (this.syncStateBound) this.plugin.syncStateListeners?.delete(this.syncStateBound);
  }

  scheduleRender() {
    if (typeof requestAnimationFrame !== 'function') {
      this.render();
      return;
    }
    if (this.renderFrame !== undefined && this.renderFrame !== null) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      if (!this.plugin._cacheLoaded) {
        void this.plugin.ensureCacheLoaded().then(() => this.scheduleRender());
        return;
      }
      this.render();
    });
  }

  updateSyncButton() {
    if (!this.syncBtn) return;
    const syncing = Boolean(this.plugin.isSyncingTasks);
    this.syncBtn.toggleClass('is-syncing', syncing);
    this.syncBtn.disabled = syncing;
    this.syncBtn.setAttribute('aria-label', syncing ? '正在同步…' : '立即同步');
  }

  resolveTaskColor(task) {
    return sanitizeProjectColor(this.plugin.getProjectColor(task?.projectId) || task?.projectColor);
  }

  render() {
    if (this._timelineEl && this._lastScrollMode === this.mode) {
      this._savedScrollTop = this._timelineEl.scrollTop;
    } else if (this._lastScrollMode !== this.mode) {
      this._savedScrollTop = null;
    }
    this._timelineEl = null;

    const visibleTabs = this.plugin.getVisibleViewTabs();
    const currentValid = visibleTabs.some(tab => tab.id === this.mode)
      || (this.mode === 'summary')
      || Boolean(this.getActiveCustomView());
    if (!currentValid && visibleTabs.length) {
      this.mode = visibleTabs[0].id;
    }

    const container = this.containerEl;
    container.empty();
    container.addClass('dida-calendar-view');
    this.root = container.createDiv({ cls: 'dida-calendar-root' });

    const header = this.root.createDiv({ cls: 'dida-header' });
    const brand = header.createDiv({ cls: 'dida-brand' });
    brand.createDiv({ cls: 'dida-logo', text: '✓' });
    safeText(brand, 'span', 'Dida 日历', 'dida-brand-name');
    const actions = header.createDiv({ cls: 'dida-header-actions' });
    makeButton(actions, '⊞', 'dida-icon-button', () => new CustomizeViewsModal(this.app, this.plugin).open(), '自定义视图');
    this.syncBtn = makeButton(actions, '↻', 'dida-icon-button dida-sync-button', () => this.plugin.refreshFromRemote(true), '立即同步');
    this.updateSyncButton();
    makeButton(actions, '⚙', 'dida-icon-button', () => this.plugin.openSettings(), '设置');

    if (!this.plugin.api.getToken()) {
      const connect = this.root.createDiv({ cls: 'dida-connect-banner' });
      safeText(connect, 'strong', '连接滴答清单');
      safeText(connect, 'div', '粘贴 dp_ API 口令即可使用，不需要填写名称或 ID。', 'dida-connect-copy');
      const links = connect.createDiv({ cls: 'dida-connect-actions' });
      makeButton(links, '获取 API 口令 ↗', 'dida-connect-link', () => openTokenSettings(this.plugin.settings.region));
      makeButton(links, '填写口令', 'dida-connect-button', () => this.plugin.openSettings());
    }

    const summaryMode = this.isSummaryMode();
    const calendarSection = this.root.createDiv({ cls: `dida-calendar-section ${summaryMode ? 'is-summary-mode' : ''}` });

    if (!summaryMode) {
      const toolbar = calendarSection.createDiv({ cls: 'dida-toolbar' });
      const title = safeText(toolbar, 'div', '', 'dida-period-title');
      const nav = toolbar.createDiv({ cls: 'dida-date-nav' });
      this.renderProjectFilterToggle(nav);
      makeButton(nav, '‹', 'dida-nav-button', () => this.shiftPeriod(-1), '上一个');
      makeButton(nav, '›', 'dida-nav-button', () => this.shiftPeriod(1), '下一个');
      makeButton(nav, '今天', 'dida-today-button', () => this.goToday());
      this.updatePeriodTitle(title);
    }

    const tabs = calendarSection.createDiv({ cls: 'dida-view-tabs' });
    for (const tab of visibleTabs) {
      makeButton(tabs, tab.label, `dida-view-tab ${this.mode === tab.id ? 'is-active' : ''}`, () => {
        this.switchMode(tab.id);
      }, tab.kind === 'custom' ? `自定义视图：${tab.label}` : '');
    }

    if (!summaryMode) {
      this.renderProjectFilter(calendarSection);
    }

    this.calendarCanvas = calendarSection.createDiv({ cls: 'dida-calendar-canvas' });
    if (summaryMode) {
      this.renderSummary(this.calendarCanvas);
    } else if (this.mode === 'month') {
      this.renderMonth(this.calendarCanvas);
    } else if (this.mode === 'week') {
      this.renderWeek(this.calendarCanvas);
    } else {
      this.renderDayTimeline(this.calendarCanvas);
    }

    this._lastScrollMode = this.mode;
    if (!summaryMode) {
      this.root.createDiv({ cls: 'dida-section-divider' });
      this.renderSelectedTasks(this.root);
    }
  }

  switchMode(modeId) {
    this.mode = modeId;
    this.plugin.settings.selectedView = modeId;
    if (String(modeId).startsWith('custom:')) {
      const preset = this.getActiveCustomView();
      if (preset) this.plugin.applySummaryPreset(preset, false);
    }
    void this.plugin.saveSettings();
    this.render();
  }

  renderProjectFilterToggle(parent) {
    const projects = this.plugin.getTaskProjects();
    if (projects.length < 2) return null;
    const activeSet = this.plugin.getActiveProjectFilterSet();
    const collapsed = this.plugin.settings.projectFilterCollapsed !== false;
    const activeProjects = activeSet ? projects.filter(p => activeSet.has(p.id)) : [];
    const activeNames = activeProjects.map(p => p.name || '未命名').join('、');
    const tooltip = activeNames
      ? `清单筛选（已选：${activeNames}）`
      : (collapsed ? '展开清单筛选' : '收起清单筛选');
    const cls = [
      'dida-nav-button',
      'dida-filter-icon-btn',
      !collapsed ? 'is-open' : '',
      activeProjects.length ? 'has-filter' : '',
    ].filter(Boolean).join(' ');
    const btn = makeButton(parent, '', cls, () => {
      this.plugin.settings.projectFilterCollapsed = !collapsed;
      void this.plugin.saveSettings();
      this.render();
    }, tooltip);
    btn.setAttribute('aria-expanded', String(!collapsed));
    const bars = btn.createSpan({ cls: 'dida-filter-bars' });
    bars.createSpan({ cls: 'dida-filter-bar-line' });
    bars.createSpan({ cls: 'dida-filter-bar-line' });
    bars.createSpan({ cls: 'dida-filter-bar-line' });
    if (activeProjects.length) {
      const dot = btn.createSpan({ cls: 'dida-filter-indicator-dot' });
      const color = sanitizeProjectColor(activeProjects[0].color);
      if (color) dot.style.setProperty('--dida-project-color', color);
    }
    return btn;
  }

  renderProjectFilter(parent) {
    const projects = this.plugin.getTaskProjects();
    if (projects.length < 2) return;
    const collapsed = this.plugin.settings.projectFilterCollapsed !== false;
    if (collapsed) return;

    const activeSet = this.plugin.getActiveProjectFilterSet();
    const wrap = parent.createDiv({ cls: 'dida-filter-collapsible is-expanded' });
    const bar = wrap.createDiv({ cls: 'dida-project-filter' });
    makeButton(bar, '全部', `dida-filter-pill ${!activeSet ? 'is-active' : ''}`, () => {
      this.plugin.toggleProjectFilter('');
    }, '显示全部清单');
    for (const project of projects) {
      const selected = Boolean(activeSet && activeSet.has(project.id));
      const pill = makeButton(bar, '', `dida-filter-pill ${selected ? 'is-active' : ''}`, () => {
        this.plugin.toggleProjectFilter(project.id);
      }, `筛选清单：${project.name || project.id}`);
      const color = sanitizeProjectColor(project.color);
      if (color) pill.style.setProperty('--dida-project-color', color);
      pill.createSpan({ cls: 'dida-filter-dot' });
      safeText(pill, 'span', project.name || '未命名', 'dida-filter-name');
    }
  }

  updatePeriodTitle(title) {
    const d = this.displayDate;
    if (this.mode === 'month') title.setText(`${d.getFullYear()}年${d.getMonth() + 1}月`);
    else if (this.mode === 'week') {
      const start = startOfIsoWeek(d);
      const end = addDays(start, 6);
      title.setText(`${start.getMonth() + 1}.${start.getDate()} — ${end.getMonth() + 1}.${end.getDate()}`);
    } else title.setText(`${d.getMonth() + 1}月${d.getDate()}日`);
  }

  shiftPeriod(direction) {
    const next = new Date(this.displayDate);
    if (this.mode === 'month') next.setMonth(next.getMonth() + direction);
    else if (this.mode === 'week') next.setDate(next.getDate() + direction * 7);
    else next.setDate(next.getDate() + direction);
    this.displayDate = next;
    this.selectedDate = new Date(next);
    void this.persistSelectedDate();
    this.render();
  }

  goToday() {
    this.displayDate = dateOnly(new Date());
    this.selectedDate = dateOnly(new Date());
    void this.persistSelectedDate();
    this.render();
  }

  async persistSelectedDate() {
    this.plugin.settings.lastSelectedDate = localDateString(this.selectedDate);
    await this.plugin.saveSettings();
  }

  selectDate(date) {
    this.selectedDate = dateOnly(date);
    this.displayDate = new Date(this.selectedDate);
    void this.persistSelectedDate();
    this.render();
  }

  renderMonth(parent) {
    // 完整月历：周数列 + 7 列日期格，跨天任务以横条跨列显示，单日任务以事件条显示。
    const wrap = parent.createDiv({ cls: 'dida-month-full' });
    const head = wrap.createDiv({ cls: 'dida-month-full-head' });
    safeText(head, 'div', '', 'dida-month-full-corner');
    ['周一', '周二', '周三', '周四', '周五', '周六', '周日'].forEach((label, index) => {
      safeText(head, 'div', label, `dida-month-full-weekday ${index >= 5 ? 'is-weekend' : ''}`);
    });

    const monthStart = new Date(this.displayDate.getFullYear(), this.displayDate.getMonth(), 1);
    const gridStart = startOfIsoWeek(monthStart);
    const monthEnd = new Date(this.displayDate.getFullYear(), this.displayDate.getMonth() + 1, 0);
    const rows = Math.ceil(((monthEnd - gridStart) / 86400000 + 1) / 7);
    const todayKey = localDateString(dateOnly(new Date()));
    for (let week = 0; week < rows; week++) {
      const weekStart = addDays(gridStart, week * 7);
      const weekInfo = getIsoWeek(weekStart);
      const row = wrap.createDiv({ cls: 'dida-month-full-week' });
      makeButton(row, `${weekInfo.week}周`, 'dida-month-full-weeknum', () => {
        new WeeklyReportModal(this.app, this.plugin, weekStart).open();
      }, `创建或打开 ${weekInfo.year} 年第 ${weekInfo.week} 周周报`);
      const body = row.createDiv({ cls: 'dida-month-full-body' });
      const laneCount = this.renderMonthSpanLanes(body, weekStart);
      for (let day = 0; day < 7; day++) {
        this.renderMonthFullCell(body, addDays(weekStart, day), todayKey, laneCount + 1, day + 1);
      }
    }
  }

  collectMonthSpanLanes(weekStart) {
    // 起止日期不同的跨天任务在本周内按泳道排布，避免横条互相重叠。
    const startKey = localDateString(weekStart);
    const endKey = localDateString(addDays(weekStart, 6));
    const spans = this.plugin.getMultiDaySpansInRange(startKey, endKey);
    spans.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : String(a.task.title || '').localeCompare(String(b.task.title || ''))));
    const lanes = [];
    for (const item of spans) {
      let lane = 0;
      while (lanes[lane] && lanes[lane].some(other => item.from <= other.to && other.from <= item.to)) lane++;
      (lanes[lane] = lanes[lane] || []).push(item);
    }
    return lanes;
  }

  renderMonthSpanLanes(body, weekStart) {
    const lanes = this.collectMonthSpanLanes(weekStart);
    lanes.forEach((lane, laneIndex) => {
      for (const item of lane) {
        const done = this.isTaskDone(item.task);
        const fromIndex = Math.max(0, Math.round((parseLocalDate(item.from) - weekStart) / 86400000));
        const toIndex = Math.min(6, Math.round((parseLocalDate(item.to) - weekStart) / 86400000));
        const bar = body.createDiv({ cls: `dida-month-full-span ${done ? 'is-complete' : ''}` });
        bar.style.gridColumn = `${fromIndex + 1} / ${toIndex + 2}`;
        bar.style.gridRow = String(laneIndex + 1);
        const color = this.resolveTaskColor(item.task);
        if (color && !done) bar.style.setProperty('--dida-project-color', color);
        const check = this.renderChipCheck(bar, item.task, 'dida-month-full-check');
        safeText(bar, 'span', item.task.title || '未命名任务', 'dida-month-full-chiptitle');
        const timeLabel = this.taskTimeLabel(item.task);
        if (timeLabel) safeText(bar, 'span', timeLabel, 'dida-month-full-chiptime');
        bar.addEventListener('click', event => {
          if (event.target === check || check.contains?.(event.target)) return;
          new TaskDetailsModal(this.app, this.plugin, item.task).open();
        });
        this.attachTaskDragSource(bar, item.task);
      }
    });
    return lanes.length;
  }

  renderMonthFullCell(body, date, todayKey, gridRow, gridColumn) {
    const key = localDateString(date);
    const isSelected = key === localDateString(this.selectedDate);
    const isToday = key === todayKey;
    const cell = body.createDiv({ cls: `dida-month-full-cell ${date.getMonth() !== this.displayDate.getMonth() ? 'is-outside' : ''} ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}` });
    cell.style.gridColumn = String(gridColumn);
    cell.style.gridRow = String(gridRow);
    cell.addEventListener('click', () => this.selectDate(date));
    cell.addEventListener('dblclick', event => {
      if (event.target?.closest?.('.dida-month-full-chip, .dida-month-full-more, .dida-month-full-quickadd')) return;
      new AddTaskModal(this.app, this.plugin, date).open();
    });
    this.attachTaskDropTarget(cell, date);

    const head = cell.createDiv({ cls: 'dida-month-full-cellhead' });
    safeText(head, 'span', String(date.getDate()), 'dida-month-full-daynum');
    const headRight = head.createDiv({ cls: 'dida-month-full-cellmeta' });
    const label = lunarDayLabel(date);
    if (label.text) safeText(headRight, 'span', label.text, `dida-month-full-lunar is-${label.type}`);
    makeButton(headRight, '+', 'dida-month-full-quickadd', event => {
      event.stopPropagation();
      new AddTaskModal(this.app, this.plugin, date).open();
    }, `在 ${key} 新建任务`);

    // 单日任务进入事件条；跨天任务已由横条呈现，不再重复。
    const indexed = this.plugin.getSingleDayTasksForDate(key);
    if (!indexed.length) return;
    const dayTasks = indexed.slice().sort((a, b) => this.monthChipSortValue(a) - this.monthChipSortValue(b));
    const maxChips = 3;
    const chips = cell.createDiv({ cls: 'dida-month-full-chips' });
    for (const task of dayTasks.slice(0, maxChips)) this.renderMonthChip(chips, task);
    const hidden = dayTasks.length - maxChips;
    if (hidden > 0) {
      makeButton(chips, `+${hidden}`, 'dida-month-full-more', event => {
        event.stopPropagation();
        this.selectDate(date);
      }, `查看当天全部 ${dayTasks.length} 项任务`);
    }
  }

  monthChipSortValue(task) {
    // 全天任务排最前，其余按开始时间升序。
    if (task.isAllDay) return 0;
    const value = task.startDate || task.dueDate;
    const parsed = value ? new Date(value) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed.getHours() * 60 + parsed.getMinutes() : 24 * 60;
  }

  renderMonthChip(parent, task) {
    const done = this.isTaskDone(task);
    const chip = parent.createDiv({ cls: `dida-month-full-chip ${done ? 'is-complete' : ''}` });
    const color = this.resolveTaskColor(task);
    if (color && !done) chip.style.setProperty('--dida-project-color', color);
    const check = this.renderChipCheck(chip, task, 'dida-month-full-check');
    safeText(chip, 'span', task.title || '未命名任务', 'dida-month-full-chiptitle');
    const timeLabel = this.taskTimeLabel(task);
    if (timeLabel) safeText(chip, 'span', timeLabel, 'dida-month-full-chiptime');
    chip.addEventListener('click', event => {
      if (event.target === check || check.contains?.(event.target)) return;
      new TaskDetailsModal(this.app, this.plugin, task).open();
    });
    this.attachTaskDragSource(chip, task);
  }

  renderChipCheck(parent, task, baseClass = 'dida-chip-check') {
    const done = this.isTaskDone(task);
    const prioCls = done ? '' : this.priorityClass(task.priority);
    const cls = [baseClass, done ? 'is-checked' : '', prioCls].filter(Boolean).join(' ');
    const check = makeButton(parent, done ? '✓' : '', cls, event => {
      event?.stopPropagation?.();
      void this.markTaskDone(task);
    }, done ? '已完成' : '完成任务');
    check.draggable = false;
    check.addEventListener('pointerdown', event => event.stopPropagation());
    check.addEventListener('dragstart', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    return check;
  }

  isTaskDone(task) {
    return Number(task.status) === 2 || task.completed === true;
  }

  taskTimeLabel(task) {
    if (task.isAllDay) return '';
    const value = task.startDate || task.dueDate;
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '';
    return `${parsed.getHours()}:${String(parsed.getMinutes()).padStart(2, '0')}`;
  }

  taskTimeRangeLabel(task) {
    if (task.isAllDay) return '';
    const fmt = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const start = task.startDate ? new Date(task.startDate) : null;
    const end = task.dueDate ? new Date(task.dueDate) : null;
    const validStart = start && !Number.isNaN(start.getTime());
    const validEnd = end && !Number.isNaN(end.getTime());
    if (validStart && validEnd && end > start && localDateString(start) === localDateString(end)) {
      return `${fmt(start)}–${fmt(end)}`;
    }
    if (validStart) return fmt(start);
    if (validEnd) return fmt(end);
    return '';
  }

  async markTaskDone(task) {
    return this.plugin.completeTask(task);
  }

  renderAllDayChip(parent, task) {
    const done = this.isTaskDone(task);
    const chip = parent.createSpan({ cls: `dida-allday-chip ${done ? 'is-complete' : ''}` });
    const color = this.resolveTaskColor(task);
    if (color && !done) chip.style.setProperty('--dida-project-color', color);
    const check = this.renderChipCheck(chip, task, 'dida-chip-check');
    safeText(chip, 'span', task.title || '任务', 'dida-allday-chip-title');
    chip.addEventListener('click', e => {
      if (e.target === check || check.contains?.(e.target) || chip.classList.contains('is-dragging')) return;
      e.stopPropagation();
      new TaskDetailsModal(this.app, this.plugin, task).open();
    });
    this.attachTaskDragSource(chip, task);
    return chip;
  }

  renderTimeEvent(slot, task, showTime = false) {
    const done = this.isTaskDone(task);
    const event = slot.createSpan({ cls: `dida-time-event ${done ? 'is-complete' : ''}` });
    const color = this.resolveTaskColor(task);
    if (color && !done) event.style.setProperty('--dida-project-color', color);
    const check = this.renderChipCheck(event, task, 'dida-chip-check');
    if (showTime) {
      const range = this.taskTimeRangeLabel(task);
      if (range) safeText(event, 'span', range, 'dida-time-event-time');
    }
    safeText(event, 'span', task.title || '任务', 'dida-time-event-title');
    event.addEventListener('click', e => {
      if (e.target === check || check.contains?.(e.target) || event.classList.contains('is-dragging')) return;
      e.stopPropagation();
      new TaskDetailsModal(this.app, this.plugin, task).open();
    });
    this.attachTaskDragSource(event, task);
    return event;
  }

  attachNowIndicator(slot, nowMinutes, slotMinute) {
    if (nowMinutes < slotMinute || nowMinutes >= slotMinute + 30) return;
    const pct = Math.min(96, Math.max(2, ((nowMinutes - slotMinute) / 30) * 100));
    const line = slot.createDiv({ cls: 'dida-now-line' });
    line.style.top = `${pct}%`;
  }

  scrollTimeline(grid, startHour, endHour, includesToday) {
    this._timelineEl = grid;
    if (typeof requestAnimationFrame !== 'function') return;
    const saved = this._savedScrollTop;
    requestAnimationFrame(() => {
      if (!grid || !grid.isConnected) return;
      if (saved !== null) {
        grid.scrollTop = saved;
        return;
      }
      const now = new Date();
      const targetHour = includesToday
        ? Math.max(startHour, Math.min(endHour - 2, now.getHours() - 1))
        : Math.max(startHour, 8);
      const slotIndex = Math.max(0, (targetHour - startHour) * 2);
      const slotHeight = 23;
      grid.scrollTop = Math.max(0, slotIndex * slotHeight);
    });
  }

  renderWeek(parent) {
    const grid = parent.createDiv({ cls: 'dida-week-time-grid' });
    const weekStart = startOfIsoWeek(this.displayDate);
    const weekInfo = getIsoWeek(weekStart);
    const now = new Date();
    const todayKey = localDateString(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    // Corner cell carries the ISO week number, matching the month view column;
    // clicking it opens or creates that week's report.
    makeButton(grid, `W${String(weekInfo.week).padStart(2, '0')}`, 'dida-week-time-head dida-week-time-label dida-week-number-head', () => {
      new WeeklyReportModal(this.app, this.plugin, weekStart).open();
    }, `创建或打开 ${weekInfo.year} 年第 ${weekInfo.week} 周周报`);
    const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
    const selectedKey = localDateString(this.selectedDate);
    const weekDays = [];
    let hasAnyAllDay = false;
    let includesToday = false;
    for (let index = 0; index < 7; index++) {
      const date = addDays(weekStart, index);
      const key = localDateString(date);
      const allDayTasks = this.plugin.getAllDayTasksForDate(key);
      if (allDayTasks.length) hasAnyAllDay = true;
      if (key === todayKey) includesToday = true;
      weekDays.push({ date, key, allDayTasks });
      const head = makeButton(grid, '', `dida-week-time-head ${key === selectedKey ? 'is-selected' : ''} ${key === todayKey ? 'is-today' : ''}`, () => this.selectDate(date));
      safeText(head, 'span', weekdays[index], 'dida-week-day-name');
      safeText(head, 'strong', String(date.getDate()), 'dida-week-day-number');
      this.attachTaskDropTarget(head, date);
    }

    if (hasAnyAllDay) {
      safeText(grid, 'div', '全天', 'dida-week-allday-label');
      for (const { date, allDayTasks } of weekDays) {
        const cell = grid.createDiv({ cls: 'dida-week-allday-cell' });
        this.attachTaskDropTarget(cell, date);
        for (const task of allDayTasks.slice(0, 2)) this.renderAllDayChip(cell, task);
        if (allDayTasks.length > 2) {
          makeButton(cell, `+${allDayTasks.length - 2}`, 'dida-month-full-more', event => {
            event.stopPropagation();
            this.selectDate(date);
          }, `查看当天全部 ${allDayTasks.length} 项全天任务`);
        }
      }
    }

    for (let minute = 8 * 60; minute < 22 * 60; minute += 30) {
      const isHalf = minute % 60 !== 0;
      const label = isHalf ? '' : `${String(Math.floor(minute / 60)).padStart(2, '0')}:00`;
      safeText(grid, 'div', label, `dida-week-time-label ${isHalf ? 'is-half' : ''}`);
      for (let day = 0; day < 7; day++) {
        const { key } = weekDays[day];
        const slot = grid.createDiv({ cls: `dida-time-slot dida-week-time-slot ${isHalf ? 'is-half' : ''}` });
        slot.dataset.date = key;
        slot.dataset.minute = String(minute);
        slot.dataset.didaDropDate = key;
        slot.dataset.didaDropMinute = String(minute);
        if (key === todayKey) this.attachNowIndicator(slot, nowMinutes, minute);
        const scheduled = this.plugin.getTimedTasksForSlot(key, minute);
        for (const task of scheduled) this.renderTimeEvent(slot, task, false);
      }
    }
    this.attachTimeGridDropTarget(grid);
    this.attachTimeRangeCreation(grid);
    this.scrollTimeline(grid, 8, 22, includesToday);
  }

  renderDayTimeline(parent) {
    const grid = parent.createDiv({ cls: 'dida-day-timeline' });
    const dayKey = localDateString(this.selectedDate);
    const dayWeekInfo = getIsoWeek(this.selectedDate);
    const now = new Date();
    const isToday = dayKey === localDateString(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    // Same week-number entry point as the week and month views.
    makeButton(grid, `W${String(dayWeekInfo.week).padStart(2, '0')}`, 'dida-hour-label dida-time-head dida-week-number-head', () => {
      new WeeklyReportModal(this.app, this.plugin, this.selectedDate).open();
    }, `创建或打开 ${dayWeekInfo.year} 年第 ${dayWeekInfo.week} 周周报`);
    safeText(grid, 'div', `${formatDateLabel(this.selectedDate)} · 拖动空白时段创建任务`, 'dida-hour-label dida-time-hint');

    const allDayTasks = this.plugin.getAllDayTasksForDate(dayKey);
    if (allDayTasks.length) {
      safeText(grid, 'div', '全天', 'dida-day-allday-label');
      const allDayCell = grid.createDiv({ cls: 'dida-day-allday-cell' });
      this.attachTaskDropTarget(allDayCell, this.selectedDate);
      for (const task of allDayTasks) this.renderAllDayChip(allDayCell, task);
    }

    for (let minute = 6 * 60; minute < 23 * 60; minute += 30) {
      const isHalf = minute % 60 !== 0;
      const label = isHalf ? '' : `${String(Math.floor(minute / 60)).padStart(2, '0')}:00`;
      safeText(grid, 'div', label, `dida-hour-label ${isHalf ? 'is-half' : ''}`);
      const slot = grid.createDiv({ cls: `dida-time-slot dida-hour-slot ${isHalf ? 'is-half' : ''}` });
      slot.dataset.date = dayKey;
      slot.dataset.minute = String(minute);
      slot.dataset.didaDropDate = dayKey;
      slot.dataset.didaDropMinute = String(minute);
      if (isToday) this.attachNowIndicator(slot, nowMinutes, minute);
      const scheduled = this.plugin.getTimedTasksForSlot(dayKey, minute);
      for (const task of scheduled) this.renderTimeEvent(slot, task, true);
    }
    this.attachTimeGridDropTarget(grid);
    this.attachTimeRangeCreation(grid);
    this.scrollTimeline(grid, 6, 23, isToday);
  }

  attachTaskDragSource(element, task) {
    element.draggable = true;
    element.title = task.title || '拖动任务';
    element.addEventListener('dragstart', event => {
      event.dataTransfer?.setData('application/x-dida-task-id', task.id);
      event.dataTransfer?.setData('text/plain', task.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      element.addClass('is-dragging');
    });
    element.addEventListener('dragend', () => element.removeClass('is-dragging'));
  }

  async handleTaskDrop(taskId, date, minute = null) {
    if (!taskId || !date) return;
    const task = this.plugin.getTaskById(taskId);
    if (!task) return new Notice('没有找到这条任务，请先刷新任务列表。');
    await this.plugin.moveTaskToDate(task, date, minute);
    this.selectedDate = dateOnly(date);
    this.displayDate = new Date(this.selectedDate);
    await this.persistSelectedDate();
    this.render();
  }

  attachTaskDropTarget(element, date, minute = null) {
    element.dataset.didaDropDate = localDateString(date);
    if (minute !== null) element.dataset.didaDropMinute = String(minute);
    element.addEventListener('dragover', event => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      element.addClass('is-drop-target');
    });
    element.addEventListener('dragleave', () => element.removeClass('is-drop-target'));
    element.addEventListener('drop', async event => {
      event.preventDefault();
      element.removeClass('is-drop-target');
      const taskId = event.dataTransfer?.getData('application/x-dida-task-id') || event.dataTransfer?.getData('text/plain');
      await this.handleTaskDrop(taskId, date, minute);
    });
  }

  attachTimeGridDropTarget(grid) {
    let activeSlot = null;
    const clearActive = () => {
      if (activeSlot) {
        activeSlot.removeClass('is-drop-target');
        activeSlot = null;
      }
    };
    grid.addEventListener('dragover', event => {
      if (!event.dataTransfer) return;
      const slot = event.target?.closest?.('.dida-time-slot');
      if (!slot || !grid.contains(slot)) {
        clearActive();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (activeSlot !== slot) {
        clearActive();
        activeSlot = slot;
        activeSlot.addClass('is-drop-target');
      }
    });
    grid.addEventListener('dragleave', event => {
      if (activeSlot && (!event.relatedTarget || !grid.contains(event.relatedTarget))) clearActive();
    });
    grid.addEventListener('drop', async event => {
      const slot = event.target?.closest?.('.dida-time-slot');
      clearActive();
      if (!slot || !grid.contains(slot)) return;
      event.preventDefault();
      const date = parseLocalDate(slot.dataset.date);
      const minute = Number(slot.dataset.minute);
      const taskId = event.dataTransfer?.getData('application/x-dida-task-id') || event.dataTransfer?.getData('text/plain');
      await this.handleTaskDrop(taskId, date, Number.isFinite(minute) ? minute : null);
    });
  }

  attachTimeRangeCreation(grid) {
    let drag = null;
    let cachedSlots = [];
    const slotTimestamp = element => {
      const date = parseLocalDate(element?.dataset?.date);
      const minute = Number(element?.dataset?.minute);
      if (!date || !Number.isFinite(minute)) return null;
      date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
      return date.getTime();
    };
    const readSlot = (x, y) => {
      const element = document.elementFromPoint(x, y)?.closest('.dida-time-slot');
      if (!element || !grid.contains(element)) return null;
      const timestamp = slotTimestamp(element);
      return timestamp === null ? null : { timestamp };
    };
    const updateSelection = () => {
      const low = Math.min(drag.start.timestamp, drag.end.timestamp);
      const high = Math.max(drag.start.timestamp, drag.end.timestamp);
      for (const entry of cachedSlots) {
        entry.el.toggleClass('is-time-selected', entry.ts >= low && entry.ts <= high);
      }
    };
    const clearSelection = () => {
      for (const entry of cachedSlots) entry.el.removeClass('is-time-selected');
      cachedSlots = [];
    };
    grid.addEventListener('pointerdown', event => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest?.('.dida-time-event, .dida-allday-chip')) return; // existing task chips use native drag-and-drop
      const point = readSlot(event.clientX, event.clientY);
      if (!point) return;
      cachedSlots = [];
      grid.querySelectorAll('.dida-time-slot').forEach(slot => {
        const ts = slotTimestamp(slot);
        if (ts !== null) cachedSlots.push({ el: slot, ts });
      });
      drag = { start: point, end: point, pointerId: event.pointerId };
      event.preventDefault();
      try { event.target.setPointerCapture?.(event.pointerId); } catch (_) { /* pointer capture is optional */ }
      updateSelection();
    });
    grid.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const point = readSlot(event.clientX, event.clientY);
      if (!point) return;
      if (point.timestamp === drag.end.timestamp) return;
      drag.end = point;
      updateSelection();
    });
    const finish = event => {
      if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
      const first = Math.min(drag.start.timestamp, drag.end.timestamp);
      // End time covers the full final 30-minute slot (single-click = 30m, 10:00..11:00 = 10:00–11:30).
      const last = Math.max(drag.start.timestamp, drag.end.timestamp) + 30 * 60 * 1000;
      drag = null;
      clearSelection();
      const startValue = localDateTimeInput(new Date(first));
      const endValue = localDateTimeInput(new Date(last));
      const startDate = new Date(first);
      this.selectedDate = dateOnly(startDate);
      this.displayDate = new Date(this.selectedDate);
      void this.persistSelectedDate();
      new AddTaskModal(this.app, this.plugin, this.selectedDate, { startDateTime: startValue, endDateTime: endValue }).open();
    };
    grid.addEventListener('pointerup', finish);
    grid.addEventListener('pointercancel', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = null;
      clearSelection();
    });
  }

  sortTasksForList(tasks) {
    return tasks.slice().sort((a, b) => {
      const doneDiff = (this.isTaskDone(a) ? 1 : 0) - (this.isTaskDone(b) ? 1 : 0);
      if (doneDiff) return doneDiff;
      const timeDiff = this.monthChipSortValue(a) - this.monthChipSortValue(b);
      if (timeDiff) return timeDiff;
      const prioDiff = Number(b.priority || 0) - Number(a.priority || 0);
      if (prioDiff) return prioDiff;
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
  }

  renderSelectedTasks(parent) {
    const section = parent.createDiv({ cls: 'dida-task-section' });
    const info = getIsoWeek(this.selectedDate);
    const header = section.createDiv({ cls: 'dida-task-section-header' });
    const titleWrap = header.createDiv();
    safeText(titleWrap, 'div', formatDateLabel(this.selectedDate), 'dida-selected-date');
    safeText(titleWrap, 'div', `${info.year} 年第 ${info.week} 周 · 点任务编辑，拖动改日期`, 'dida-selected-subtitle');
    makeButton(header, '＋ 添加任务', 'dida-add-button', () => new AddTaskModal(this.app, this.plugin, this.selectedDate).open());
    const dateKey = localDateString(this.selectedDate);
    const tasks = this.plugin.getTasksForDate(dateKey);
    const completed = tasks.filter(task => this.isTaskDone(task)).length;
    const summary = section.createDiv({ cls: 'dida-task-summary' });
    safeText(summary, 'span', `${tasks.length - completed} 项待办`, 'dida-summary-pill');
    if (completed > 0) safeText(summary, 'span', `${completed} 项已完成`, 'dida-summary-pill is-muted');

    const list = section.createDiv({ cls: 'dida-task-list' });
    if (!tasks.length) {
      const hasFilter = Boolean(this.plugin.getActiveProjectFilterSet());
      safeText(list, 'div', hasFilter ? '当前筛选清单在这一天没有任务\n点上方筛选图标可切换或查看全部清单' : '这一天还没有任务\n点击「添加任务」开始安排', 'dida-empty-state');
    } else {
      for (const task of this.sortTasksForList(tasks)) this.renderTaskRow(list, task);
    }
  }

  priorityClass(priority) {
    const value = Number(priority || 0);
    if (value >= 5) return 'is-priority-high';
    if (value >= 3) return 'is-priority-med';
    if (value >= 1) return 'is-priority-low';
    return '';
  }

  renderTaskRow(parent, task, options = {}) {
    const done = this.isTaskDone(task);
    const showDesc = options.showDesc !== false;
    const showDate = Boolean(options.showDate);
    const onTagClick = typeof options.onTagClick === 'function' ? options.onTagClick : null;
    const row = parent.createDiv({ cls: `dida-task-row ${done ? 'is-complete' : ''} ${options.compact ? 'is-compact' : ''}`.trim() });
    const projectColor = this.resolveTaskColor(task);
    if (projectColor && !done) row.style.setProperty('--dida-project-color', projectColor);
    row.setAttribute('aria-label', '拖动任务可调整日期');
    this.attachTaskDragSource(row, task);
    const prioCls = done ? '' : this.priorityClass(task.priority);
    const check = makeButton(row, done ? '✓' : '', `dida-task-check ${done ? 'is-checked' : ''} ${prioCls}`.trim(), event => {
      event?.stopPropagation?.();
      void this.markTaskDone(task);
    }, done ? '已完成' : '完成任务');
    const body = row.createDiv({ cls: 'dida-task-main' });
    safeText(body, 'div', task.title || '未命名任务', 'dida-task-title');
    if (showDesc) {
      const descText = String(task.desc ?? task.content ?? '').trim();
      if (descText) {
        const firstLine = descText.split('\n').map(line => line.trim()).find(Boolean) || '';
        safeText(body, 'div', firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine, 'dida-task-desc');
      }
    }
    const meta = body.createDiv({ cls: 'dida-task-meta' });
    const projectDot = meta.createSpan({ cls: `dida-project-dot ${done ? 'is-complete' : ''}` });
    if (projectColor && !done) projectDot.style.backgroundColor = projectColor;
    const timeLabel = task.isAllDay ? '全天' : (this.taskTimeRangeLabel(task) || '全天');
    const dateKey = getTaskCalendarDate(task) || calendarDateKey(task.completedTime);
    let prefix = timeLabel;
    if (showDate && dateKey) {
      const parsedDate = parseLocalDate(dateKey);
      const shortDate = parsedDate ? `${parsedDate.getMonth() + 1}月${parsedDate.getDate()}日` : dateKey;
      prefix = timeLabel === '全天' ? shortDate : `${shortDate} ${timeLabel}`;
    } else if (showDate) {
      prefix = '无日期';
    }
    safeText(meta, 'span', `${prefix} · ${task.projectName || '滴答清单'}`);
    const repeatText = formatRepeatRule(task.repeatFlag);
    if (repeatText) safeText(meta, 'span', `↻ ${repeatText}`, 'dida-task-repeat');
    const tags = normalizeTaskTags(task.tags);
    for (const tag of tags) {
      if (onTagClick) {
        makeButton(meta, `#${tag}`, 'dida-task-tag is-clickable', event => {
          event?.stopPropagation?.();
          onTagClick(tag);
        }, `按标签筛选：#${tag}`);
      } else {
        safeText(meta, 'span', `#${tag}`, 'dida-task-tag');
      }
    }
    const link = this.plugin.settings.taskNoteLinks?.[task.id];
    if (link) {
      const noteLink = makeButton(meta, `↗ ${link.title || link.path}`, 'dida-task-note-indicator', event => {
        event?.stopPropagation?.();
        void this.plugin.openLinkedNote(link.path);
      }, '打开关联笔记');
      noteLink.addClass('dida-inline-note-link');
    }
    row.addEventListener('click', event => {
      if (event.target === check || row.classList.contains('is-dragging')) return;
      new TaskDetailsModal(this.app, this.plugin, task).open();
    });
  }

  getSummaryFilterState() {
    const base = Object.assign({}, DEFAULT_SUMMARY_FILTER, this.plugin.settings.summaryFilter || {});
    return base;
  }

  updateSummaryFilter(patch) {
    const next = Object.assign({}, this.getSummaryFilterState(), patch);
    this.plugin.settings.summaryFilter = next;
    void this.plugin.saveSettings();
    this.render();
  }

  isSummaryFilterModified(filter) {
    return filter.rangePreset !== DEFAULT_SUMMARY_FILTER.rangePreset
      || Boolean(filter.projectId)
      || Boolean(filter.tag)
      || filter.status !== DEFAULT_SUMMARY_FILTER.status
      || filter.priority !== DEFAULT_SUMMARY_FILTER.priority;
  }

  collectSummaryTasks(filter, range) {
    const byId = new Map();
    for (const task of this.plugin.settings.cachedTasks || []) {
      if (task && task.id) byId.set(task.id, task);
    }
    if (filter.status !== 'open' && range.startKey && range.endKey) {
      const completed = this.plugin.getCachedCompletedTasksForRange(range.startKey, range.endKey);
      for (const task of completed) {
        if (!task || !task.id) continue;
        if (!byId.has(task.id)) byId.set(task.id, task);
        else {
          const existing = byId.get(task.id);
          if (!this.isTaskDone(existing)) byId.set(task.id, { ...existing, ...task, status: 2, completed: true });
        }
      }
    }
    const allTasks = [...byId.values()];
    const dateRangeById = this.plugin.getTaskIndex().dateRangeById;
    const hasRange = Boolean(range.startKey && range.endKey);
    const filtered = allTasks.filter(task => {
      if (hasRange) {
        const cachedRange = dateRangeById.get(task.id);
        const matchesDate = cachedRange
          ? (cachedRange[1] >= range.startKey && cachedRange[0] <= range.endKey)
          : taskMatchesSummaryRange(task, range.startKey, range.endKey);
        if (!matchesDate) {
          const completedKey = calendarDateKey(task.completedTime);
          if (!completedKey || completedKey < range.startKey || completedKey > range.endKey) return false;
        }
      }
      if (filter.projectId && task.projectId !== filter.projectId) return false;
      const done = this.isTaskDone(task);
      if (filter.status === 'open' && done) return false;
      if (filter.status === 'completed' && !done) return false;
      if (filter.priority && filter.priority !== 'all' && String(Number(task.priority || 0)) !== String(filter.priority)) return false;
      if (filter.tag) {
        const tags = normalizeTaskTags(task.tags);
        if (filter.tag === '__untagged__') {
          if (tags.length) return false;
        } else if (!tags.includes(filter.tag)) {
          return false;
        }
      }
      return true;
    });
    return { allTasks, filtered };
  }

  groupSummaryTasks(tasks, groupBy) {
    const sorted = this.sortTasksForList(tasks);
    if (groupBy === 'none') {
      return [{ key: 'all', title: '全部任务', color: '', tasks: sorted }];
    }
    const buckets = new Map();
    const pushBucket = (key, title, color, task) => {
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { key, title, color: color || '', tasks: [] };
        buckets.set(key, bucket);
      }
      bucket.tasks.push(task);
    };
    if (groupBy === 'project') {
      for (const task of sorted) {
        const key = task.projectId || '__other__';
        const project = (this.plugin.settings.cachedProjects || []).find(p => p.id === task.projectId);
        const title = task.projectName || project?.name || '其他清单';
        const color = this.resolveTaskColor(task);
        pushBucket(key, title, color, task);
      }
      return [...buckets.values()].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (groupBy === 'date') {
      for (const task of sorted) {
        const key = getTaskCalendarDate(task) || calendarDateKey(task.completedTime) || '9999-99-99';
        const parsed = key !== '9999-99-99' ? parseLocalDate(key) : null;
        const title = parsed ? formatDateLabel(parsed) : '无日期';
        pushBucket(key, title, '', task);
      }
      return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
    }
    if (groupBy === 'tag') {
      for (const task of sorted) {
        const tags = normalizeTaskTags(task.tags);
        if (!tags.length) {
          pushBucket('__untagged__', '无标签', '', task);
        } else {
          for (const tag of tags) pushBucket(`tag:${tag}`, `#${tag}`, '', task);
        }
      }
      return [...buckets.values()].sort((a, b) => {
        if (a.key === '__untagged__') return 1;
        if (b.key === '__untagged__') return -1;
        return a.title.localeCompare(b.title);
      });
    }
    if (groupBy === 'priority') {
      const meta = {
        5: { key: 'p5', title: '高优先级', color: '#e05a47', order: 0 },
        3: { key: 'p3', title: '中优先级', color: '#e89c38', order: 1 },
        1: { key: 'p1', title: '低优先级', color: '#4b96e6', order: 2 },
        0: { key: 'p0', title: '普通优先级', color: '', order: 3 },
      };
      for (const task of sorted) {
        const p = Number(task.priority || 0);
        const info = p >= 5 ? meta[5] : p >= 3 ? meta[3] : p >= 1 ? meta[1] : meta[0];
        pushBucket(info.key, info.title, info.color, task);
      }
      const order = { p5: 0, p3: 1, p1: 2, p0: 3 };
      return [...buckets.values()].sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));
    }
    return [{ key: 'all', title: '全部任务', color: '', tasks: sorted }];
  }

  buildSummaryMarkdown(title, range, filter, groups, totalCount, completedCount) {
    const lines = [
      `## ${title}（${range.label}）`,
      '',
      `> 共 ${totalCount} 项 · 已完成 ${completedCount} 项 · 待办 ${totalCount - completedCount} 项`,
      '',
    ];
    for (const group of groups) {
      if (filter.groupBy !== 'none') lines.push(`### ${group.title}（${group.tasks.length}）`, '');
      for (const task of group.tasks) {
        const done = this.isTaskDone(task);
        const tags = normalizeTaskTags(task.tags).map(t => `#${t}`).join(' ');
        const dateKey = getTaskCalendarDate(task) || calendarDateKey(task.completedTime);
        const suffixParts = [];
        if (dateKey && filter.groupBy !== 'date') suffixParts.push(dateKey);
        if (task.projectName && filter.groupBy !== 'project') suffixParts.push(task.projectName);
        if (tags) suffixParts.push(tags);
        const suffix = suffixParts.length ? ` （${suffixParts.join(' · ')}）` : '';
        lines.push(`- [${done ? 'x' : ' '}] ${String(task.title || '未命名任务').replace(/[\r\n]+/g, ' ')}${suffix}`);
        if (filter.showDesc) {
          const desc = String(task.desc ?? task.content ?? '').trim();
          if (desc) {
            const first = desc.split('\n').map(l => l.trim()).find(Boolean);
            if (first) lines.push(`  > ${first}`);
          }
        }
      }
      lines.push('');
    }
    return lines.join('\n').trim() + '\n';
  }

  renderSummary(parent) {
    const filter = this.getSummaryFilterState();
    const activePreset = this.getActiveCustomView()
      || (filter.activePresetId ? (this.plugin.settings.customViews || []).find(v => v && v.id === filter.activePresetId) : null);
    const range = resolveSummaryDateRange(filter, new Date());

    // Fetch completed tasks for the active date range in background once layout is settled.
    let loadingCompleted = false;
    if (this.plugin._workspaceReady && filter.status !== 'open' && range.startKey && range.endKey && this.plugin.api.getToken()) {
      loadingCompleted = this.plugin.ensureCompletedTasksForRange(range.startKey, range.endKey);
    }

    const { allTasks, filtered } = this.collectSummaryTasks(filter, range);
    const projects = this.plugin.getTaskProjects();
    const allTags = this.plugin.getAllTags(allTasks);
    const completedCount = filtered.filter(t => this.isTaskDone(t)).length;
    const groups = this.groupSummaryTasks(filtered, filter.groupBy);

    const wrap = parent.createDiv({ cls: 'dida-summary-view' });

    // Top summary header
    const head = wrap.createDiv({ cls: 'dida-summary-header' });
    const titleBox = head.createDiv({ cls: 'dida-summary-title-wrap' });
    const headingText = activePreset?.name || '摘要';
    safeText(titleBox, 'div', headingText, 'dida-summary-title');
    const headActions = head.createDiv({ cls: 'dida-summary-actions' });
    makeButton(headActions, '保存视图', 'dida-summary-action-pill', () => {
      new SaveCustomViewModal(this.app, this.plugin, filter, activePreset).open();
    }, '将当前筛选保存为自定义视图');
    makeButton(headActions, '复制 MD', 'dida-summary-action-pill', async () => {
      const md = this.buildSummaryMarkdown(headingText, range, filter, groups, filtered.length, completedCount);
      try {
        await navigator.clipboard.writeText(md);
        new Notice(`已复制摘要 Markdown（${filtered.length} 项任务）。`);
      } catch (_) {
        new Notice('无法写入剪贴板，请检查系统剪贴板权限。');
      }
    }, '复制当前摘要为 Markdown');

    // Saved custom views quick switcher (when in summary mode and presets exist)
    const customViews = this.plugin.settings.customViews || [];
    if (customViews.length) {
      const presetBar = wrap.createDiv({ cls: 'dida-summary-presets' });
      makeButton(presetBar, '默认摘要', `dida-filter-pill ${!activePreset ? 'is-active' : ''}`, () => {
        this.mode = 'summary';
        this.plugin.settings.selectedView = 'summary';
        this.plugin.settings.summaryFilter = { ...DEFAULT_SUMMARY_FILTER };
        void this.plugin.saveSettings();
        this.render();
      });
      for (const preset of customViews) {
        const isActive = activePreset?.id === preset.id;
        makeButton(presetBar, preset.name || '未命名视图', `dida-filter-pill ${isActive ? 'is-active' : ''}`, () => {
          this.plugin.applySummaryPreset(preset, true);
          this.mode = preset.pinned ? `custom:${preset.id}` : 'summary';
          this.plugin.settings.selectedView = this.mode;
          void this.plugin.saveSettings();
          this.render();
        });
      }
    }

    // Filter pill bar inspired by TickTick Summary view
    const filterBar = wrap.createDiv({ cls: 'dida-summary-filters' });

    // 1. Date range pill
    const datePill = filterBar.createDiv({ cls: `dida-summary-select-pill ${filter.rangePreset !== 'all' ? 'is-tinted' : ''}` });
    const dateSelect = datePill.createEl('select', { cls: 'dida-summary-select' });
    dateSelect.setAttribute('aria-label', '选择日期范围');
    const rangeOptions = [
      ['today', `今天（${resolveSummaryDateRange({ rangePreset: 'today' }).label}）`],
      ['week', `${resolveSummaryDateRange({ rangePreset: 'week' }).label} · 本周`],
      ['last7', `${resolveSummaryDateRange({ rangePreset: 'last7' }).label} · 近7天`],
      ['month', `${resolveSummaryDateRange({ rangePreset: 'month' }).label} · 本月`],
      ['lastMonth', `${resolveSummaryDateRange({ rangePreset: 'lastMonth' }).label} · 上月`],
      ['all', '全部日期'],
      ['custom', filter.rangePreset === 'custom' ? `${range.label} · 自定义` : '自定义范围…'],
    ];
    for (const [val, label] of rangeOptions) {
      const opt = dateSelect.createEl('option', { text: label });
      opt.value = val;
    }
    dateSelect.value = filter.rangePreset || 'week';
    dateSelect.addEventListener('change', () => {
      const val = dateSelect.value;
      const patch = { rangePreset: val, activePresetId: '' };
      if (val === 'custom' && (!filter.customStart || !filter.customEnd)) {
        const def = resolveSummaryDateRange({ rangePreset: 'week' });
        patch.customStart = def.startKey;
        patch.customEnd = def.endKey;
      }
      this.updateSummaryFilter(patch);
    });

    // 2. Project list pill
    const activeProject = projects.find(p => p.id === filter.projectId);
    const projectPill = filterBar.createDiv({ cls: `dida-summary-select-pill ${activeProject ? 'is-tinted' : ''}` });
    if (activeProject) {
      const pColor = sanitizeProjectColor(activeProject.color);
      if (pColor) projectPill.style.setProperty('--dida-project-color', pColor);
      projectPill.createSpan({ cls: 'dida-filter-dot' });
    }
    const projectSelect = projectPill.createEl('select', { cls: 'dida-summary-select' });
    projectSelect.setAttribute('aria-label', '按清单筛选');
    const allProjOpt = projectSelect.createEl('option', { text: '所有清单' });
    allProjOpt.value = '';
    for (const project of projects) {
      const opt = projectSelect.createEl('option', { text: project.name || project.id });
      opt.value = project.id;
    }
    projectSelect.value = filter.projectId || '';
    projectSelect.addEventListener('change', () => {
      this.updateSummaryFilter({ projectId: projectSelect.value, activePresetId: '' });
    });

    // 3. Tag pill
    const tagPill = filterBar.createDiv({ cls: `dida-summary-select-pill ${filter.tag ? 'is-tinted' : ''}` });
    const tagSelect = tagPill.createEl('select', { cls: 'dida-summary-select' });
    tagSelect.setAttribute('aria-label', '按标签筛选');
    const allTagOpt = tagSelect.createEl('option', { text: '所有标签' });
    allTagOpt.value = '';
    const untaggedOpt = tagSelect.createEl('option', { text: '无标签' });
    untaggedOpt.value = '__untagged__';
    for (const tag of allTags) {
      const opt = tagSelect.createEl('option', { text: `#${tag}` });
      opt.value = tag;
    }
    if (filter.tag && filter.tag !== '__untagged__' && !allTags.includes(filter.tag)) {
      const opt = tagSelect.createEl('option', { text: `#${filter.tag}` });
      opt.value = filter.tag;
    }
    tagSelect.value = filter.tag || '';
    tagSelect.addEventListener('change', () => {
      this.updateSummaryFilter({ tag: tagSelect.value, activePresetId: '' });
    });

    // 4. Status pill
    const statusPill = filterBar.createDiv({ cls: `dida-summary-select-pill ${filter.status !== 'all' ? 'is-tinted' : ''}` });
    const statusSelect = statusPill.createEl('select', { cls: 'dida-summary-select' });
    statusSelect.setAttribute('aria-label', '按状态筛选');
    for (const [val, label] of [['all', '所有状态'], ['open', '未完成'], ['completed', '已完成']]) {
      const opt = statusSelect.createEl('option', { text: label });
      opt.value = val;
    }
    statusSelect.value = filter.status || 'all';
    statusSelect.addEventListener('change', () => {
      this.updateSummaryFilter({ status: statusSelect.value, activePresetId: '' });
    });

    // 5. More toggle pill
    const moreActive = this._summaryMoreOpen || filter.priority !== 'all' || filter.groupBy !== 'project';
    makeButton(filterBar, `更多 ${this._summaryMoreOpen ? '▴' : '▾'}`, `dida-summary-more-btn ${moreActive ? 'is-active' : ''}`, () => {
      this._summaryMoreOpen = !this._summaryMoreOpen;
      this.render();
    }, '优先级、分组方式与显示设置');

    // 6. Reset circular × button (matches TickTick Summary bar)
    if (this.isSummaryFilterModified(filter)) {
      makeButton(filterBar, '×', 'dida-summary-reset', () => {
        this.mode = 'summary';
        this.plugin.settings.selectedView = 'summary';
        this.updateSummaryFilter({
          rangePreset: DEFAULT_SUMMARY_FILTER.rangePreset,
          customStart: '',
          customEnd: '',
          projectId: '',
          tag: '',
          status: 'all',
          priority: 'all',
          activePresetId: '',
        });
      }, '重置所有筛选条件');
    }

    // Inline custom date range picker when rangePreset === 'custom'
    if (filter.rangePreset === 'custom') {
      const customRow = wrap.createDiv({ cls: 'dida-summary-custom-dates' });
      const startInput = customRow.createEl('input', { cls: 'dida-summary-date-input' });
      startInput.type = 'date';
      startInput.value = range.startKey;
      safeText(customRow, 'span', '—', 'dida-summary-date-sep');
      const endInput = customRow.createEl('input', { cls: 'dida-summary-date-input' });
      endInput.type = 'date';
      endInput.value = range.endKey;
      startInput.addEventListener('change', () => {
        if (startInput.value) this.updateSummaryFilter({ customStart: startInput.value, activePresetId: '' });
      });
      endInput.addEventListener('change', () => {
        if (endInput.value) this.updateSummaryFilter({ customEnd: endInput.value, activePresetId: '' });
      });
    }

    // Expandable "更多" panel
    if (this._summaryMoreOpen) {
      const panel = wrap.createDiv({ cls: 'dida-summary-more-panel' });
      const prioRow = panel.createDiv({ cls: 'dida-summary-more-row' });
      safeText(prioRow, 'span', '优先级', 'dida-summary-more-label');
      const prioBtns = prioRow.createDiv({ cls: 'dida-summary-more-pills' });
      for (const [val, label] of [['all', '全部'], ['5', '高'], ['3', '中'], ['1', '低'], ['0', '普通']]) {
        makeButton(prioBtns, label, `dida-filter-pill ${String(filter.priority) === val ? 'is-active' : ''}`, () => {
          this.updateSummaryFilter({ priority: val, activePresetId: '' });
        });
      }

      const groupRow = panel.createDiv({ cls: 'dida-summary-more-row' });
      safeText(groupRow, 'span', '分组', 'dida-summary-more-label');
      const groupBtns = groupRow.createDiv({ cls: 'dida-summary-more-pills' });
      for (const [val, label] of [['project', '按清单'], ['date', '按日期'], ['tag', '按标签'], ['priority', '按优先级'], ['none', '不分组']]) {
        makeButton(groupBtns, label, `dida-filter-pill ${filter.groupBy === val ? 'is-active' : ''}`, () => {
          this.updateSummaryFilter({ groupBy: val });
        });
      }

      const optRow = panel.createDiv({ cls: 'dida-summary-more-row' });
      safeText(optRow, 'span', '显示', 'dida-summary-more-label');
      const optBtns = optRow.createDiv({ cls: 'dida-summary-more-pills' });
      makeButton(optBtns, filter.showDesc ? '✓ 显示描述' : '显示描述', `dida-filter-pill ${filter.showDesc ? 'is-active' : ''}`, () => {
        this.updateSummaryFilter({ showDesc: !filter.showDesc });
      });
      makeButton(optBtns, '管理顶部视图…', 'dida-filter-pill', () => {
        new CustomizeViewsModal(this.app, this.plugin).open();
      });
    }

    // Stats & thin progress bar
    const statsBar = wrap.createDiv({ cls: 'dida-summary-stats' });
    const statsLeft = statsBar.createDiv({ cls: 'dida-summary-stats-pills' });
    safeText(statsLeft, 'span', `共 ${filtered.length} 项`, 'dida-summary-pill');
    safeText(statsLeft, 'span', `${filtered.length - completedCount} 待办`, 'dida-summary-pill');
    if (completedCount > 0) safeText(statsLeft, 'span', `${completedCount} 已完成`, 'dida-summary-pill is-muted');
    if (loadingCompleted) safeText(statsBar, 'span', '正在加载已完成…', 'dida-summary-loading');
    else if (filtered.length > 0 && filter.status === 'all') {
      const pct = Math.round((completedCount / filtered.length) * 100);
      safeText(statsBar, 'span', `${pct}%`, 'dida-summary-pct');
    }
    if (filtered.length > 0 && filter.status === 'all') {
      const track = wrap.createDiv({ cls: 'dida-summary-progress' });
      const fill = track.createDiv({ cls: 'dida-summary-progress-fill' });
      fill.style.width = `${Math.round((completedCount / filtered.length) * 100)}%`;
    }

    // Grouped task body
    const body = wrap.createDiv({ cls: 'dida-summary-body' });
    if (!filtered.length) {
      safeText(body, 'div', loadingCompleted ? '正在拉取该时间段内的已完成任务…' : '当前筛选条件下暂无任务\n可以切换日期范围或点右侧 × 重置筛选', 'dida-empty-state');
      return;
    }

    for (const group of groups) {
      const groupWrap = body.createDiv({ cls: 'dida-summary-group' });
      const isCollapsed = this._collapsedSummaryGroups.has(group.key);
      if (filter.groupBy !== 'none') {
        const gHead = makeButton(groupWrap, '', 'dida-summary-group-head', () => {
          if (this._collapsedSummaryGroups.has(group.key)) this._collapsedSummaryGroups.delete(group.key);
          else this._collapsedSummaryGroups.add(group.key);
          this.render();
        });
        safeText(gHead, 'span', isCollapsed ? '▸' : '▾', 'dida-filter-caret');
        if (group.color) {
          const dot = gHead.createSpan({ cls: 'dida-filter-dot' });
          dot.style.setProperty('--dida-project-color', group.color);
        }
        safeText(gHead, 'span', group.title, 'dida-summary-group-title');
        safeText(gHead, 'span', String(group.tasks.length), 'dida-summary-group-count');
      }
      if (!isCollapsed) {
        const list = groupWrap.createDiv({ cls: 'dida-task-list' });
        for (const task of group.tasks) {
          this.renderTaskRow(list, task, {
            showDate: filter.groupBy !== 'date',
            showDesc: filter.showDesc,
            compact: true,
            onTagClick: tag => this.updateSummaryFilter({ tag, activePresetId: '' }),
          });
        }
      }
    }
  }

}

class NotePickerModal extends FuzzySuggestModal {
  constructor(app, onPick) {
    super(app);
    this.onPick = onPick;
    this.setPlaceholder('输入笔记名或路径进行搜索…');
  }

  getItems() {
    return this.app.vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path));
  }

  getItemText(file) {
    return file.path;
  }

  onChooseItem(file) {
    if (typeof this.onPick === 'function') this.onPick(file);
  }
}

class SaveCustomViewModal extends Modal {
  constructor(app, plugin, filter, existingPreset = null) {
    super(app);
    this.plugin = plugin;
    this.filter = Object.assign({}, DEFAULT_SUMMARY_FILTER, filter || {});
    this.existingPreset = existingPreset || null;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('dida-modal');
    safeText(contentEl, 'h3', this.existingPreset ? '保存或更新自定义视图' : '保存为自定义视图');
    safeText(contentEl, 'p', '保存当前的日期范围、清单、标签、状态、优先级与分组方式，后续可一键切换。', 'dida-modal-subtitle');

    let name = this.existingPreset?.name || '';
    let pinned = this.existingPreset ? Boolean(this.existingPreset.pinned) : true;
    new Setting(contentEl).setName('视图名称').addText(text => {
      text.setPlaceholder('例如：工作周报 / 高优待办').setValue(name).onChange(v => { name = v; });
    });
    new Setting(contentEl)
      .setName('固定到顶部视图栏')
      .setDesc('开启后会直接显示在顶部「日 / 周 / 月 / 摘要」切换栏中。')
      .addToggle(toggle => toggle.setValue(pinned).onChange(v => { pinned = v; }));

    const buttons = contentEl.createDiv({ cls: 'dida-modal-buttons' });
    makeButton(buttons, '取消', 'dida-button-muted', () => this.close());
    if (this.existingPreset) {
      makeButton(buttons, '另存为新视图', 'dida-button-muted', async () => {
        const clean = String(name || '').trim();
        if (!clean) return new Notice('请填写视图名称。');
        await this.plugin.saveCustomView({ ...this.filter, id: '', name: clean, pinned });
        this.close();
        new Notice(`已新建自定义视图：${clean}`);
      });
    }
    makeButton(buttons, this.existingPreset ? '更新视图' : '保存视图', 'dida-button-primary', async () => {
      const clean = String(name || '').trim();
      if (!clean) return new Notice('请填写视图名称。');
      const id = this.existingPreset?.id || '';
      await this.plugin.saveCustomView({ ...this.filter, id, name: clean, pinned });
      this.close();
      new Notice(`已保存自定义视图：${clean}`);
    });
  }
}

class CustomizeViewsModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  describePreset(preset) {
    const rangeMap = { today: '今天', week: '本周', last7: '近7天', month: '本月', lastMonth: '上月', all: '全部日期', custom: '自定义日期' };
    const statusMap = { all: '所有状态', open: '未完成', completed: '已完成' };
    const parts = [rangeMap[preset.rangePreset] || '本周'];
    if (preset.projectId) {
      const proj = this.plugin.getTaskProjects().find(p => p.id === preset.projectId);
      parts.push(proj?.name || '指定清单');
    }
    if (preset.tag) parts.push(preset.tag === '__untagged__' ? '无标签' : `#${preset.tag}`);
    if (preset.status && preset.status !== 'all') parts.push(statusMap[preset.status] || preset.status);
    return parts.join(' · ');
  }

  onOpen() {
    this.renderBody();
  }

  renderBody() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('dida-modal');
    safeText(contentEl, 'h3', '自定义视图');
    safeText(contentEl, 'p', '自由选择顶部栏显示的内置视图、调整顺序，或管理已保存的摘要自定义视图。', 'dida-modal-subtitle');

    const visible = this.plugin.getNormalizedVisibleViews();
    const visibleSet = new Set(visible);
    const orderedBuiltins = [
      ...visible.map(id => BUILTIN_VIEWS.find(v => v.id === id)).filter(Boolean),
      ...BUILTIN_VIEWS.filter(v => !visibleSet.has(v.id)),
    ];

    safeText(contentEl, 'p', '内置视图', 'dida-modal-label');
    for (const item of orderedBuiltins) {
      const enabled = visibleSet.has(item.id);
      const pos = visible.indexOf(item.id);
      const setting = new Setting(contentEl).setName(item.fullName);
      if (enabled && visible.length > 1) {
        setting.addButton(btn => {
          btn.setButtonText('↑').setDisabled(pos <= 0).onClick(async () => {
            if (pos <= 0) return;
            const next = visible.slice();
            [next[pos - 1], next[pos]] = [next[pos], next[pos - 1]];
            await this.plugin.setVisibleViews(next);
            this.renderBody();
          });
        });
        setting.addButton(btn => {
          btn.setButtonText('↓').setDisabled(pos >= visible.length - 1).onClick(async () => {
            if (pos >= visible.length - 1) return;
            const next = visible.slice();
            [next[pos], next[pos + 1]] = [next[pos + 1], next[pos]];
            await this.plugin.setVisibleViews(next);
            this.renderBody();
          });
        });
      }
      setting.addToggle(toggle => toggle.setValue(enabled).onChange(async value => {
        if (!value && visible.length <= 1) {
          new Notice('至少保留一个视图。');
          toggle.setValue(true);
          return;
        }
        const next = value ? [...visible, item.id] : visible.filter(id => id !== item.id);
        await this.plugin.setVisibleViews(next);
        this.renderBody();
      }));
    }

    const customViews = this.plugin.settings.customViews || [];
    safeText(contentEl, 'p', `已保存的自定义摘要视图（${customViews.length}）`, 'dida-modal-label');
    if (!customViews.length) {
      safeText(contentEl, 'p', '暂无自定义视图。切换到「摘要」视图调整筛选条件后，点「保存视图」即可创建。', 'dida-modal-hint');
    } else {
      for (const preset of customViews) {
        const setting = new Setting(contentEl)
          .setName(preset.name || '未命名视图')
          .setDesc(this.describePreset(preset));
        setting.addToggle(toggle => toggle
          .setTooltip('固定到顶部视图栏')
          .setValue(Boolean(preset.pinned))
          .onChange(async value => {
            await this.plugin.toggleCustomViewPinned(preset.id, value);
            this.renderBody();
          }));
        setting.addButton(btn => btn.setButtonText('删除').onClick(async () => {
          await this.plugin.deleteCustomView(preset.id);
          this.renderBody();
        }));
      }
    }

    const buttons = contentEl.createDiv({ cls: 'dida-modal-buttons' });
    makeButton(buttons, '恢复默认', 'dida-button-muted', async () => {
      await this.plugin.setVisibleViews(BUILTIN_VIEWS.map(v => v.id));
      this.renderBody();
      new Notice('已恢复默认内置视图显示与顺序。');
    });
    makeButton(buttons, '完成', 'dida-button-primary', () => this.close());
  }
}

class TaskScheduleModal extends Modal {
  constructor(app, plugin, selectedDate, options = {}) {
    super(app);
    this.plugin = plugin;
    this.selectedDate = dateOnly(selectedDate || new Date());
    this.task = options.task || null;
    this.range = options.range || null;
    this.selectedNotePath = this.plugin.settings.taskNoteLinks?.[this.task?.id]?.path || '';
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('dida-modal');
    safeText(contentEl, 'h3', this.task ? '任务详情' : '添加滴答任务');

    new Setting(contentEl).setName('任务名称').addText(text => {
      this.titleInput = text;
      text.setPlaceholder('准备做什么？').setValue(this.task?.title || '');
    });
    new Setting(contentEl).setName('描述')
      .setDesc(this.task ? '保存任务时自动与关联笔记的描述区块保持一致。' : '可选。将随任务保存到滴答清单。')
      .addTextArea(text => {
        this.descInput = text;
        text.setPlaceholder('任务备注、清单、链接…').setValue(this.task ? String(this.task.desc ?? this.task.content ?? '') : '');
        text.inputEl.rows = 4;
        text.inputEl.addClass('dida-desc-input');
      });
    if (this.task) {
      this.descHint = contentEl.createDiv({ cls: 'dida-desc-hint' });
      this.setDescHint('');
      void this.refreshDescBaseline();
    }
    if (!this.task) {
      new Setting(contentEl).setName('所属清单').addDropdown(dropdown => {
        this.projectInput = dropdown;
        const projects = this.plugin.getTaskProjects();
        if (!projects.length) dropdown.addOption('', '请先连接并读取任务清单');
        for (const project of projects) dropdown.addOption(project.id, project.name || project.id);
        const activeFilter = this.plugin.getActiveProjectFilterSet();
        const preferred = activeFilter && activeFilter.size === 1
          ? projects.find(p => activeFilter.has(p.id))
          : null;
        if (preferred) dropdown.setValue(preferred.id);
        else if (projects.length) dropdown.setValue(projects[0].id);
      });
    }
    new Setting(contentEl).setName('优先级').addDropdown(dropdown => {
      this.priorityInput = dropdown;
      dropdown.addOption('0', '普通').addOption('5', '高').addOption('3', '中').addOption('1', '低');
      dropdown.setValue(String(this.task?.priority ?? 0));
    });

    new Setting(contentEl)
      .setName('标签')
      .setDesc('多个标签用逗号或空格分隔，例如：工作, 复盘')
      .addText(text => {
        this.tagsInput = text;
        text.setPlaceholder('工作, 重要').setValue(normalizeTaskTags(this.task?.tags).join(', '));
      });
    const existingTags = this.plugin.getAllTags();
    if (existingTags.length) {
      const tagBar = contentEl.createDiv({ cls: 'dida-tag-suggestions' });
      const syncTagPills = () => {
        const currentSet = new Set(normalizeTaskTags(this.tagsInput?.getValue()));
        tagBar.empty();
        for (const tag of existingTags.slice(0, 16)) {
          makeButton(tagBar, `#${tag}`, `dida-filter-pill ${currentSet.has(tag) ? 'is-active' : ''}`, () => {
            const list = normalizeTaskTags(this.tagsInput?.getValue());
            const next = list.includes(tag) ? list.filter(t => t !== tag) : [...list, tag];
            this.tagsInput?.setValue(next.join(', '));
            syncTagPills();
          });
        }
      };
      this.tagsInput?.onChange?.(() => syncTagPills());
      syncTagPills();
    }

    const anchor = this.task ? (parseLocalDate(getTaskCalendarDate(this.task)) || this.selectedDate) : this.selectedDate;
    const startParts = this.task?.startDate ? taskLocalParts(this.task.startDate, this.task.isAllDay) : null;
    const endParts = this.task?.dueDate ? taskLocalParts(this.task.dueDate, this.task.isAllDay) : null;
    const startDate = startParts ? (parseLocalDate(startParts.date) || anchor) : anchor;
    const endDate = endParts ? (parseLocalDate(endParts.date) || anchor) : anchor;
    const existingStartTime = this.task && !this.task.isAllDay ? (startParts?.time || '') : '';
    const existingEndTime = this.task && !this.task.isAllDay ? (endParts?.time || '') : '';
    const seedStart = this.range?.startDateTime || '';
    const seedEnd = this.range?.endDateTime || '';
    const isAllDay = this.task ? Boolean(this.task.isAllDay) : !this.range;

    new Setting(contentEl).setName('开始日期').addText(text => {
      this.startDateInput = text;
      text.inputEl.type = 'date';
      text.setValue(seedStart ? seedStart.slice(0, 10) : localDateString(startDate));
    });
    new Setting(contentEl).setName('开始时间').addText(text => {
      this.startTimeInput = text;
      text.inputEl.type = 'time';
      text.setValue(seedStart ? seedStart.slice(11, 16) : existingStartTime);
    });
    new Setting(contentEl).setName('结束日期').addText(text => {
      this.endDateInput = text;
      text.inputEl.type = 'date';
      text.setValue(seedEnd ? seedEnd.slice(0, 10) : localDateString(endDate));
    });
    new Setting(contentEl).setName('结束时间').addText(text => {
      this.endTimeInput = text;
      text.inputEl.type = 'time';
      text.setValue(seedEnd ? seedEnd.slice(11, 16) : existingEndTime);
    });
    new Setting(contentEl).setName('全天任务').addToggle(toggle => {
      this.allDayInput = toggle;
      toggle.setValue(isAllDay);
      toggle.onChange(value => this.setTimeInputsDisabled(value));
    });
    this.setTimeInputsDisabled(isAllDay);

    const repeatPresets = [
      { value: '', label: '不重复' },
      { value: 'RRULE:FREQ=DAILY;INTERVAL=1', label: '每天' },
      { value: 'RRULE:FREQ=WEEKLY;INTERVAL=1', label: '每周' },
      { value: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', label: '每个工作日' },
      { value: 'RRULE:FREQ=MONTHLY;INTERVAL=1', label: '每月' },
      { value: 'RRULE:FREQ=YEARLY;INTERVAL=1', label: '每年' },
    ];
    const oldRepeat = String(this.task?.repeatFlag || '');
    const isPresetRepeat = repeatPresets.some(item => item.value === oldRepeat);
    new Setting(contentEl).setName('重复规则').addDropdown(dropdown => {
      this.repeatInput = dropdown;
      repeatPresets.forEach(item => dropdown.addOption(item.value, item.label));
      dropdown.addOption('__custom__', '自定义规则');
      dropdown.setValue(isPresetRepeat ? oldRepeat : (oldRepeat ? '__custom__' : ''));
      dropdown.onChange(value => { if (this.repeatCustomInput?.inputEl) this.repeatCustomInput.inputEl.disabled = value !== '__custom__'; });
    });
    new Setting(contentEl).setName('自定义 RRULE').setDesc('仅在自定义规则时使用；无法识别的原规则会原样保留。').addText(text => {
      this.repeatCustomInput = text;
      text.setPlaceholder('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR').setValue(isPresetRepeat ? '' : oldRepeat);
      text.inputEl.disabled = isPresetRepeat || !oldRepeat;
    });
    if (this.task?.repeatFlag) safeText(contentEl, 'p', `当前规则：${formatRepeatRule(this.task.repeatFlag)}`, 'dida-modal-hint');

    const noteSetting = new Setting(contentEl)
      .setName('关联笔记（可选）')
      .setDesc('只建立关联，不复制或修改笔记正文。');
    const noteStatus = noteSetting.descEl.createDiv({ cls: 'dida-note-picker-status' });
    let clearNoteBtn = null;
    const syncNotePickerUi = () => {
      noteStatus.setText(this.selectedNotePath ? `当前已关联：${this.selectedNotePath}` : '暂未关联笔记');
      noteStatus.toggleClass('is-linked', Boolean(this.selectedNotePath));
      if (clearNoteBtn?.buttonEl) clearNoteBtn.buttonEl.style.display = this.selectedNotePath ? '' : 'none';
    };
    noteSetting.addButton(button => {
      button.setButtonText('选择笔记').onClick(() => {
        new NotePickerModal(this.app, file => {
          this.selectedNotePath = file.path;
          syncNotePickerUi();
          if (this.task) void this.refreshDescBaseline();
        }).open();
      });
    });
    noteSetting.addButton(button => {
      clearNoteBtn = button;
      button.setButtonText('清除').onClick(() => {
        this.selectedNotePath = '';
        syncNotePickerUi();
        if (this.task) this.setDescHint('');
      });
    });
    syncNotePickerUi();

    const buttons = contentEl.createDiv({ cls: 'dida-modal-buttons' });
    if (this.task) {
      const isDone = Number(this.task.status) === 2 || this.task.completed === true;
      if (isDone) {
        safeText(buttons, 'span', '✓ 已完成', 'dida-modal-done-badge');
      } else {
        makeButton(buttons, '✓ 完成任务', 'dida-button-complete', async () => {
          const ok = await this.plugin.completeTask(this.task);
          if (ok) this.close();
        }, '将此任务标记为已完成');
      }
    }
    makeButton(buttons, '取消', 'dida-button-muted', () => this.close());
    makeButton(buttons, this.task ? '保存修改' : '创建任务', 'dida-button-primary', () => this.submit());
  }

  resolveLinkedNotePath() {
    return this.selectedNotePath || '';
  }

  extractDescBlock(content) {
    const start = content.indexOf('<!-- dida:task-desc:start -->');
    const end = content.indexOf('<!-- dida:task-desc:end -->');
    if (start >= 0 && end > start) {
      return content.slice(start + '<!-- dida:task-desc:start -->'.length, end).replace(/^\n/, '').replace(/\s*$/, '');
    }
    return null;
  }

  async writeDescBlock(file, desc) {
    // The plugin-owned block is the only region this plugin may touch in the note.
    const startMarker = '<!-- dida:task-desc:start -->';
    const endMarker = '<!-- dida:task-desc:end -->';
    await this.app.vault.process(file, current => {
      const a = current.indexOf(startMarker);
      const b = current.indexOf(endMarker);
      if ((a >= 0) !== (b >= 0) || (a >= 0 && b < a)) {
        throw new Error('描述区块标记不完整，为保护原文，本次没有修改文件。');
      }
      const block = `${startMarker}\n${desc}\n${endMarker}`;
      if (a >= 0) return current.slice(0, a) + block + current.slice(b + endMarker.length);
      return `${current.replace(/\s*$/, '')}\n\n${block}\n`;
    });
  }

  setDescHint(text) {
    if (!this.descHint) return;
    this.descHint.setText(text || '');
    this.descHint.style.display = text ? 'block' : 'none';
  }

  async refreshDescBaseline() {
    // Zero-button sync: the note is the newer side -> load it; saving the
    // task is always the write-back point for both Dida and the note block.
    const path = this.resolveLinkedNotePath();
    if (!path || !this.descInput) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      this.setDescHint(`关联笔记不存在：${path}`);
      return;
    }
    let block = null;
    try {
      block = this.extractDescBlock(await this.app.vault.read(file));
    } catch (_) {
      this.setDescHint('暂时无法读取关联笔记。');
      return;
    }
    const link = this.plugin.settings.taskNoteLinks?.[this.task.id] || {};
    const baseline = link.descHash || '';
    const desc = this.descInput.getValue();
    if (block === null) {
      this.setDescHint(desc.trim() ? '保存任务时，描述会自动写入笔记的描述区块。' : '笔记中还没有描述区块；保存任务后会自动创建。');
      return;
    }
    if (!baseline) {
      if (!desc.trim() && block.trim()) {
        this.descInput.setValue(block);
        this.setDescHint('已载入笔记中的描述；保存后同步到滴答。');
      } else if (desc.trim()) {
        this.setDescHint('笔记已有描述区块；保存任务将以描述框内容为准更新两边。');
      } else {
        this.setDescHint('描述与笔记区块都是空的。');
      }
      return;
    }
    const noteNewer = hashText(block) !== baseline;
    const descUnchanged = hashText(desc) === baseline;
    if (noteNewer && descUnchanged) {
      this.descInput.setValue(block);
      this.setDescHint('已载入笔记中较新的内容；保存后写回滴答。');
    } else if (noteNewer) {
      this.setDescHint('笔记与滴答描述都有改动：保存将以描述框为准写入笔记；要保留笔记版本请先粘贴到描述框。');
    } else {
      this.setDescHint('');
    }
  }

  async mirrorDescAfterSave(desc) {
    // Saving the task is the single sync point: the description lands in Dida
    // and is mirrored into the note block, then the baseline advances.
    const path = this.resolveLinkedNotePath();
    if (!path) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    try {
      const current = await this.app.vault.read(file);
      if (this.extractDescBlock(current) !== desc) await this.writeDescBlock(file, desc);
      const links = this.plugin.settings.taskNoteLinks;
      const link = links[this.task.id];
      if (link) link.descHash = hashText(desc);
      else links[this.task.id] = { path, title: file.basename, descHash: hashText(desc) };
      await this.plugin.saveSettings();
    } catch (error) {
      new Notice(`描述已保存到滴答，但镜像到笔记失败：${error.message}`);
    }
  }

  setTimeInputsDisabled(disabled) {
    for (const component of [this.startTimeInput, this.endTimeInput]) {
      if (component?.inputEl) component.inputEl.disabled = Boolean(disabled);
    }
  }

  buildSchedule() {
    const startDate = this.startDateInput?.getValue();
    const endDate = this.endDateInput?.getValue() || startDate;
    if (!startDate) throw new Error('请选择开始日期。');
    const allDay = this.allDayInput?.getValue() === true;
    let startDateValue = null;
    let dueDateValue = null;
    if (allDay) {
      if (new Date(endDate || startDate) < new Date(startDate)) throw new Error('结束日期不能早于开始日期。');
      startDateValue = allDayIso(startDate);
      dueDateValue = allDayIso(endDate || startDate);
    } else {
      const startTime = this.startTimeInput?.getValue();
      const endTime = this.endTimeInput?.getValue();
      if (!startTime && !endTime) throw new Error('请填写开始/结束时间，或开启“全天任务”。');
      if (startTime) startDateValue = toLocalIsoWithOffset(startDate, startTime);
      if (endTime) dueDateValue = toLocalIsoWithOffset(endDate, endTime);
      if (startDateValue && dueDateValue && new Date(dueDateValue) < new Date(startDateValue)) {
        throw new Error('结束时间不能早于开始时间。');
      }
    }
    const repeatSelection = this.repeatInput?.getValue() ?? (this.task?.repeatFlag || '');
    let repeatFlag = repeatSelection === '__custom__' ? String(this.repeatCustomInput?.getValue() || '').trim() : repeatSelection;
    if (repeatFlag && !/^RRULE:/i.test(repeatFlag)) throw new Error('重复规则应以 RRULE: 开头。');
    return { startDate: startDateValue, dueDate: dueDateValue, isAllDay: allDay, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', repeatFlag };
  }

  async submit() {
    try {
      const schedule = this.buildSchedule();
      if (this.task) {
        const title = this.titleInput?.getValue().trim();
        if (!title) return new Notice('请填写任务名称。');
        const desc = this.descInput?.getValue() ?? '';
        const tags = normalizeTaskTags(this.tagsInput?.getValue());
        await this.plugin.updateTaskSchedule(this.task, { ...schedule, title, priority: Number(this.priorityInput?.getValue() || 0), desc, content: desc, tags });
      } else {
        const title = this.titleInput?.getValue().trim();
        const projectId = this.projectInput?.getValue();
        if (!title) return new Notice('请填写任务名称。');
        if (!projectId) return new Notice('请先连接滴答清单并读取清单。');
        const tags = normalizeTaskTags(this.tagsInput?.getValue());
        const created = await this.plugin.api.createTask({
          title, projectId, ...schedule, priority: Number(this.priorityInput?.getValue() || 0),
          desc: this.descInput?.getValue() ?? '', tags,
        });
        let resolved = created && created.id ? created : null;
        if (!resolved) {
          // Some successful Create Task responses are 201 No Content. Refresh before
          // deciding the task is missing; never blindly retry and create duplicates.
          await this.plugin.refreshFromRemote(false);
          const sameMoment = (left, right) => {
            if (!right) return true;
            const leftTime = Date.parse(left || '');
            const rightTime = Date.parse(right);
            return Number.isFinite(leftTime) && Number.isFinite(rightTime) && Math.abs(leftTime - rightTime) < 60_000;
          };
          const matches = (this.plugin.settings.cachedTasks || []).filter(task => {
            if (task.projectId !== projectId || task.title !== title) return false;
            if (!sameMoment(task.dueDate, schedule.dueDate)) return false;
            if (!sameMoment(task.startDate, schedule.startDate)) return false;
            return true;
          });
          if (matches.length === 1) resolved = matches[0];
        }
        if (!resolved) {
          throw new Error('接口已接受创建请求，但没有返回任务 ID。插件已刷新清单；请先检查滴答清单，避免重复创建。');
        }
        const project = (this.plugin.settings.cachedProjects || []).find(item => item.id === projectId);
        const cached = compactTaskForCache({
          ...schedule,
          ...resolved,
          tags: normalizeTaskTags(resolved.tags?.length ? resolved.tags : tags),
          projectId,
          projectName: resolved.projectName || project?.name || '',
          projectColor: sanitizeProjectColor(resolved.projectColor || project?.color),
          _source: 'dida',
        });
        await this.plugin.ensureCacheLoaded();
        const index = this.plugin.settings.cachedTasks.findIndex(task => task.id === cached.id);
        if (index >= 0) this.plugin.settings.cachedTasks[index] = cached;
        else this.plugin.settings.cachedTasks.push(cached);
        this.plugin.invalidateTaskIndex();
        const notePath = this.resolveLinkedNotePath();
        const newDesc = this.descInput?.getValue() ?? '';
        if (notePath) {
          const file = this.app.vault.getAbstractFileByPath(notePath);
          this.plugin.settings.taskNoteLinks[cached.id] = { path: notePath, title: file instanceof TFile ? file.basename : notePath.split('/').pop(), descHash: hashText(newDesc) };
          if (newDesc && file instanceof TFile) {
            try { await this.writeDescBlock(file, newDesc); } catch (_) { /* the task itself is saved; mirroring can be retried later */ }
          }
          await this.plugin.saveSettings();
        }
        await this.plugin.saveCache();
        this.plugin.refreshViews();
        new Notice('任务已创建。');
      }
      if (this.task) {
        const notePath = this.resolveLinkedNotePath();
        if (notePath) {
          const file = this.app.vault.getAbstractFileByPath(notePath);
          const prevHash = this.plugin.settings.taskNoteLinks[this.task.id]?.path === notePath
            ? this.plugin.settings.taskNoteLinks[this.task.id]?.descHash
            : undefined;
          this.plugin.settings.taskNoteLinks[this.task.id] = {
            path: notePath,
            title: file instanceof TFile ? file.basename : notePath.split('/').pop(),
            ...(prevHash ? { descHash: prevHash } : {}),
          };
        } else {
          delete this.plugin.settings.taskNoteLinks[this.task.id];
        }
        await this.plugin.saveSettings();
        await this.mirrorDescAfterSave(this.descInput?.getValue() ?? '');
        this.plugin.refreshViews();
      }
      this.close();
    } catch (error) {
      new Notice(`${this.task ? '修改任务' : '创建任务'}失败：${error.message}`);
    }
  }
}

class AddTaskModal extends TaskScheduleModal {
  constructor(app, plugin, selectedDate, range = null) {
    super(app, plugin, selectedDate, { range });
  }
}

class TaskDetailsModal extends TaskScheduleModal {
  constructor(app, plugin, task) {
    super(app, plugin, parseLocalDate(getTaskCalendarDate(task)) || new Date(), { task });
  }
}

class WeeklyReportModal extends Modal {
  constructor(app, plugin, date) {
    super(app);
    this.plugin = plugin;
    this.date = date;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('dida-modal');
    const info = getIsoWeek(this.date);
    safeText(contentEl, 'h3', '工作周报');
    safeText(contentEl, 'p', `${info.year} 年第 ${info.week} 周 · 自动按滴答清单分组归档已完成任务。`, 'dida-modal-subtitle');
    new Setting(contentEl).setName('周报名称').addText(text => {
      this.nameInput = text;
      text.setValue(this.plugin.renderWeeklyFileName(info, this.plugin.settings.weeklyDefaultSuffix));
      text.onChange(() => this.updatePreview());
    });
    new Setting(contentEl).setName('保存目录').addText(text => {
      this.folderInput = text;
      text.setValue(this.plugin.settings.weeklyFolder);
      text.onChange(() => this.updatePreview());
    });
    safeText(contentEl, 'p', '文件路径预览', 'dida-modal-label');
    this.preview = safeText(contentEl, 'div', '', 'dida-path-preview');
    this.updatePreview();
    safeText(contentEl, 'p', '按清单归档本周完成项。重复归档只更新插件管理区块，不影响你自己写的内容。', 'dida-modal-hint');
    const buttons = contentEl.createDiv({ cls: 'dida-modal-buttons dida-weekly-actions' });
    makeButton(buttons, '取消', 'dida-button-muted', () => this.close());
    makeButton(buttons, '打开 / 创建周报', 'dida-button-muted', () => this.createOrOpen());
    makeButton(buttons, '归档本周完成任务', 'dida-button-primary', () => this.archiveCompletedTasks());
  }

  updatePreview() {
    if (!this.preview) return;
    const folder = normalizePath(this.folderInput?.getValue() || '');
    const name = escapePathSegment((this.nameInput?.getValue() || '').replace(/\.md$/i, ''));
    this.preview.setText(normalizePath(`${folder}/${name}.md`));
  }

  async ensureWeeklyFile() {
    const info = getIsoWeek(this.date);
    const key = info.key;
    const markdownFiles = this.app.vault.getMarkdownFiles();
    const existing = markdownFiles.find(file => this.app.metadataCache.getFileCache(file)?.frontmatter?.didaWeekKey === key);
    if (existing) return existing;

    const folder = normalizePath((this.folderInput?.getValue() || '').trim()).replace(/^\/+|\/+$/g, '');
    const name = escapePathSegment((this.nameInput?.getValue() || '').replace(/\.md$/i, ''));
    if (!name) throw new Error('请填写周报名称。');
    this.plugin.settings.weeklyFolder = folder;
    await this.plugin.saveSettings();
    const basePath = normalizePath(`${folder ? `${folder}/` : ''}${name}.md`);
    let path = basePath;
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder ? `${folder}/` : ''}${name} (${suffix++}).md`);
    if (folder) {
      const parts = folder.split('/');
      let current = '';
      for (const part of parts) {
        current = current ? `${current}/${part}` : part;
        const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFile) throw new Error(`无法创建文件夹：${current} 已被同名文件占用。`);
      if (!existing) await this.app.vault.createFolder(current);
      }
    }
    const start = startOfIsoWeek(this.date);
    const end = addDays(start, 6);
    const content = [
      '---',
      `didaWeekKey: "${key}"`,
      `didaWeekYear: ${info.year}`,
      `didaWeekNumber: ${info.week}`,
      'type: weekly-review',
      '---',
      '',
      `# ${name}`,
      '',
      `> ${localDateString(start)} — ${localDateString(end)}`,
      '',
      '## 本周完成任务（按清单归档）',
      '<!-- dida:weekly-completed:start -->',
      '<!-- dida:weekly-completed:end -->',
      '',
      '## 本周回顾',
      '',
      '## 下周计划',
      '',
    ].join('\n');
    return this.app.vault.create(path, content);
  }

  async createOrOpen() {
    try {
      const file = await this.ensureWeeklyFile();
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
      new Notice(`已打开周报：${file.path}`);
    } catch (error) {
      new Notice(`打开 / 创建周报失败：${error.message}`);
    }
  }

  async archiveCompletedTasks() {
    await this.plugin.ensureCacheLoaded();
    const info = getIsoWeek(this.date);
    const start = startOfIsoWeek(this.date);
    const end = addDays(start, 6);
    const startValue = toLocalIsoWithOffset(localDateString(start), '00:00');
    const endValue = toLocalIsoWithOffset(localDateString(end), '23:59').replace(/:00([+-]\d{2}:\d{2})$/, ':59$1');
    // Include archived lists too: completed work remains part of the weekly review.
    const projects = (this.plugin.settings.cachedProjects || []).filter(project => project && project.id && String(project.kind || '').toUpperCase() !== 'NOTE' && String(project.viewMode || '').toLowerCase() !== 'note');
    if (!projects.length) return new Notice('尚未读取滴答清单，请先连接并同步任务。');
    try {
      const tasks = await this.plugin.api.getCompletedTasks(projects.map(project => project.id), startValue, endValue);
      const startKey = localDateString(start);
      const endKey = localDateString(end);
      const inWeek = tasks.filter(task => {
        if (Number(task.status) !== 2 && !task.completed) return false;
        const completedAt = task.completedTime || task.modifiedTime || task.updatedAt;
        const date = completedAt ? new Date(completedAt) : null;
        if (!date || Number.isNaN(date.getTime())) return true; // API already applied the requested range.
        const key = localDateString(date);
        return key >= startKey && key <= endKey;
      });
      const byProject = new Map();
      for (const task of inWeek) {
        const project = projects.find(item => item.id === task.projectId);
        const projectName = String(task.projectName || project?.name || '其他清单').replace(/[\r\n#]+/g, ' ').trim() || '其他清单';
        if (!byProject.has(projectName)) byProject.set(projectName, []);
        byProject.get(projectName).push(task);
      }
      const lines = [`**${info.year} 年第 ${info.week} 周 · 共完成 ${inWeek.length} 项**`, ''];
      if (!inWeek.length) lines.push('本周暂无已完成任务。');
      for (const [projectName, projectTasks] of [...byProject.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        lines.push(`### ${projectName}（${projectTasks.length}）`, '');
        projectTasks.sort((a, b) => String(a.completedTime || '').localeCompare(String(b.completedTime || '')));
        for (const task of projectTasks) {
          const completedAt = task.completedTime || task.modifiedTime || task.updatedAt;
          const label = completedAt ? formatCompletionTime(completedAt) : '本周完成';
          lines.push(`- [x] ${String(task.title || '未命名任务').replace(/[\r\n]+/g, ' ')}（${label}） <!-- dida-task-id:${task.id} -->`);
        }
        lines.push('');
      }
      const block = ['<!-- dida:weekly-completed:start -->', ...lines, '<!-- dida:weekly-completed:end -->'].join('\n');
      const file = await this.ensureWeeklyFile();
      const startMarker = '<!-- dida:weekly-completed:start -->';
      const endMarker = '<!-- dida:weekly-completed:end -->';
      await this.app.vault.process(file, current => {
        const a = current.indexOf(startMarker);
        const b = current.indexOf(endMarker);
        if ((a >= 0) !== (b >= 0) || (a >= 0 && b < a)) throw new Error('周报归档标记不完整。为保护原文，本次没有修改文件。');
        if (a >= 0) return current.slice(0, a) + block + current.slice(b + endMarker.length);
        return `${current.replace(/\s*$/, '')}\n\n## 本周完成任务（按清单归档）\n\n${block}\n`;
      });
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
      new Notice(`周报已归档：${inWeek.length} 项完成任务，按 ${byProject.size} 个清单分组。`);
    } catch (error) {
      new Notice(`周报归档失败：${error.message}`);
    }
  }
}

class DidaSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'Dida Calendar' });
    containerEl.createEl('p', { text: '只配置连接与周报位置，其余保持简单。' });

    let pendingToken = this.plugin.api.getToken();
    new Setting(containerEl)
      .setName('滴答清单 API 口令')
      .setDesc('直接粘贴 dp_ 开头的 API 口令，不需要填写名称或 ID。')
      .addText(text => {
        text.setPlaceholder('dp_xxxxxxxxxxxxxxxxx')
          .setValue(pendingToken)
          .onChange(value => { pendingToken = value.trim(); });
        text.inputEl.type = 'password';
        text.inputEl.autocomplete = 'off';
        text.inputEl.spellcheck = false;
      })
      .addButton(button => button.setButtonText('保存并连接').setCta().onClick(async () => {
        const token = String(pendingToken || '').trim();
        if (!token) return new Notice('请先粘贴滴答清单 API 口令。');
        if (!token.startsWith('dp_')) return new Notice('口令格式不正确，请填写 dp_ 开头的 API 口令。');
        const storage = this.app.secretStorage;
        if (!storage || typeof storage.setSecret !== 'function') return new Notice('当前 Obsidian 不支持安全密钥存储，请升级到 1.11.4 或更新版本。');
        button.setDisabled(true);
        button.setButtonText('正在保存…');
        try {
          await storage.setSecret(SECRET_KEY, token);
          this.plugin.settings.tokenSecretName = '';
          await this.plugin.saveSettings();
          new Notice('API 口令已安全保存，正在连接…');
          await this.plugin.refreshFromRemote(true);
          this.display();
        } catch (error) {
          new Notice(`保存或连接失败：${error.message}`);
        } finally {
          button.setDisabled(false);
          button.setButtonText('保存并连接');
        }
      }));

    new Setting(containerEl)
      .setName('还没有 API 口令？')
      .setDesc('打开滴答清单网页设置，在「账户与安全 → API 口令」中创建并复制。')
      .addButton(button => button.setButtonText('前往获取 API 口令 ↗').onClick(() => openTokenSettings(this.plugin.settings.region))); 

    new Setting(containerEl)
      .setName('服务区域')
      .setDesc('中国区使用滴答清单；国际版使用 TickTick。')
      .addDropdown(dropdown => dropdown
        .addOption('dida365', '滴答清单（中国区）')
        .addOption('ticktick', 'TickTick（国际版）')
        .setValue(this.plugin.settings.region)
        .onChange(async value => {
          this.plugin.settings.region = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('测试连接并读取清单')
      .setDesc('验证 API 口令，并读取清单列表。')
      .addButton(button => button.setButtonText('测试连接').setCta().onClick(async () => {
        button.setDisabled(true);
        button.setButtonText('正在连接…');
        try {
          const projects = await this.plugin.api.getProjects();
          this.plugin.setCachedProjects(projects);
          await this.plugin.saveCache();
          this.plugin.refreshViews();
          new Notice(`连接成功，读取到 ${projects.length} 个清单。`);
        } catch (error) {
          new Notice(`连接失败：${error.message}`);
        } finally {
          button.setDisabled(false);
          button.setButtonText('测试连接');
        }
      }));

    containerEl.createEl('h3', { text: '视图' });
    new Setting(containerEl)
      .setName('自定义视图')
      .setDesc('选择顶部显示的内置视图（日 / 周 / 月 / 摘要）、调整顺序或管理自定义摘要视图。')
      .addButton(button => button.setButtonText('自定义视图').onClick(() => {
        new CustomizeViewsModal(this.app, this.plugin).open();
      }));

    containerEl.createEl('h3', { text: '周报' });
    new Setting(containerEl)
      .setName('周报保存目录')
      .setDesc('相对于当前 Vault 的路径。')
      .addText(text => text.setPlaceholder('工作管理/周报').setValue(this.plugin.settings.weeklyFolder).onChange(async value => {
        this.plugin.settings.weeklyFolder = value.trim();
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName('命名模板')
      .setDesc('支持 {weekYear}、{weekNo}、{suffix}。例如：{weekYear}W{weekNo}-{suffix}')
      .addText(text => text.setValue(this.plugin.settings.weeklyNameTemplate).onChange(async value => {
        this.plugin.settings.weeklyNameTemplate = value || DEFAULT_SETTINGS.weeklyNameTemplate;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName('默认周报后缀')
      .addText(text => text.setValue(this.plugin.settings.weeklyDefaultSuffix).onChange(async value => {
        this.plugin.settings.weeklyDefaultSuffix = value;
        await this.plugin.saveSettings();
      }));

    containerEl.createEl('h3', { text: '滴答笔记 NOTE 同步' });
    new Setting(containerEl)
      .setName('目标笔记清单')
      .setDesc('请在滴答清单中使用类型为「笔记」的清单。仅同步这里选中的清单。')
      .addDropdown(dropdown => {
        dropdown.addOption('', '请选择笔记清单');
        const noteProjects = (this.plugin.settings.cachedProjects || []).filter(project => String(project.kind || '').toUpperCase() === 'NOTE' || String(project.viewMode || '').toLowerCase() === 'note');
        for (const project of noteProjects) dropdown.addOption(project.id, project.name || project.id);
        dropdown.setValue(this.plugin.settings.noteSyncProjectId || '');
        dropdown.onChange(async value => { this.plugin.settings.noteSyncProjectId = value; await this.plugin.saveSettings(); });
      });
    new Setting(containerEl)
      .setName('笔记保存目录')
      .setDesc('滴答 NOTE 拉取到 Obsidian 时保存到这里。已有文件不会被覆盖。')
      .addText(text => text.setPlaceholder('滴答同步/笔记').setValue(this.plugin.settings.noteSyncFolder).onChange(async value => {
        this.plugin.settings.noteSyncFolder = value.trim() || '滴答同步/笔记';
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName('打开 Obsidian 时自动同步 NOTE')
      .setDesc('启动插件后自动执行一次 NOTE 同步，无需手动操作。')
      .addToggle(toggle => toggle.setValue(this.plugin.settings.noteAutoSyncOnStartup !== false).onChange(async value => {
        this.plugin.settings.noteAutoSyncOnStartup = value;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName('自动同步间隔（分钟）')
      .setDesc('每 N 分钟自动同步一次 NOTE，0 表示关闭。修改后重新加载插件生效。')
      .addText(text => text.setPlaceholder('0').setValue(String(this.plugin.settings.noteAutoSyncMinutes || 0)).onChange(async value => {
        const minutes = Math.max(0, Math.floor(Number(value) || 0));
        this.plugin.settings.noteAutoSyncMinutes = minutes;
        await this.plugin.saveSettings();
      }));
    new Setting(containerEl)
      .setName('立即同步 NOTE')
      .setDesc('拉取选中清单中的滴答笔记，并同步已关联文件的安全变更。')
      .addButton(button => button.setButtonText('同步笔记').setCta().onClick(async () => {
        button.setDisabled(true);
        try { await this.plugin.syncNotesNow(true); }
        catch (error) { new Notice(`NOTE 同步失败：${error.message}`);        }
        finally { button.setDisabled(false); button.setButtonText('同步笔记'); }
      }));
    safeText(containerEl, 'p', this.plugin.settings.lastNoteSyncAt
      ? `上次 NOTE 同步：${formatCompletionTime(this.plugin.settings.lastNoteSyncAt)}，已关联 ${this.plugin.settings.noteSyncRecords.length} 篇笔记。`
      : '尚未同步 NOTE。选择清单后点击「同步笔记」开始。', 'dida-modal-hint');
  }
}

class DidaObsidianPlugin extends Plugin {
  async onload() {
    const rawData = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, rawData);
    const hasLegacyCache = (Array.isArray(rawData?.cachedTasks) && rawData.cachedTasks.length > 0)
      || (Array.isArray(rawData?.cachedProjects) && rawData.cachedProjects.length > 0);
    if (hasLegacyCache) {
      this.settings.cachedProjects = (rawData.cachedProjects || []).map(compactProjectForCache).filter(Boolean);
      this.settings.cachedTasks = (rawData.cachedTasks || []).map(compactTaskForCache).filter(Boolean);
      this._cacheLoaded = true;
      this._needsCacheMigration = true;
    } else {
      this.settings.cachedProjects = [];
      this.settings.cachedTasks = [];
      this._cacheLoaded = false;
      this._needsCacheMigration = false;
    }
    this._cacheDirtyFromSession = false;
    this._lastCacheHash = '';
    this._cacheLoadPromise = null;
    this._unloaded = false;
    this._workspaceReady = false;
    this._startupSyncTimer = null;
    this._taskIndex = null;
    this._taskIndexDirty = true;
    this._taskSyncPromise = null;
    this._noteSyncPromise = null;
    this._completedRangeCache = new Map();
    this._completedRangeLoading = new Set();
    this.isSyncingTasks = false;
    if (!Array.isArray(this.settings.visibleViews)) this.settings.visibleViews = BUILTIN_VIEWS.map(v => v.id);
    if (!Array.isArray(this.settings.customViews)) this.settings.customViews = [];
    this.settings.summaryFilter = Object.assign({}, DEFAULT_SUMMARY_FILTER, this.settings.summaryFilter || {});

    this.api = new DidaApiClient(this);
    this.viewRefreshers = new Set();
    this.syncStateListeners = new Set();
    if (String(this.settings.tokenSecretName || '').trim()) {
      await this.migrateLegacyTokenSecret();
    }

    this.registerView(VIEW_TYPE, leaf => new DidaCalendarView(leaf, this));
    this.addSettingTab(new DidaSettingTab(this.app, this));
    this.addRibbonIcon('check-circle', '打开滴答日历', () => { void this.activateCalendarView(); });

    this.addCommand({ id: 'open-dida-calendar', name: '打开滴答日历', callback: () => { void this.activateCalendarView(); } });
    this.addCommand({ id: 'sync-dida-tasks', name: '同步滴答任务', callback: () => { void this.refreshFromRemote(true); } });
    this.addCommand({ id: 'add-dida-task', name: '添加滴答任务', callback: () => { new AddTaskModal(this.app, this, dateOnly(new Date())).open(); } });
    this.addCommand({ id: 'sync-dida-notes', name: '同步滴答 NOTE 与 Obsidian', callback: () => { this.syncNotesNow(true).catch(error => new Notice(`NOTE 同步失败：${error.message}`)); } });
    this.addCommand({ id: 'upload-current-dida-note', name: '上传当前笔记为滴答 NOTE', callback: () => { this.uploadCurrentNoteAsDidaNote().catch(error => new Notice(`上传失败：${error.message}`)); } });

    if (typeof this.app?.vault?.on === 'function' && typeof this.registerEvent === 'function') {
      this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
        void this.handleVaultRename(file, oldPath);
      }));
    }

    this.setupStatusBar();
    if (typeof this.app?.workspace?.onLayoutReady === 'function') {
      this.app.workspace.onLayoutReady(() => this.onWorkspaceReady());
    } else {
      this.onWorkspaceReady();
    }
  }

  setupStatusBar() {
    // Quick path for NOTE sync: a status-bar click. The command stays available for hotkeys.
    this.statusBarItem = this.addStatusBarItem();
    this.statusBarItem.addClass('dida-statusbar');
    this.statusBarItem.setAttribute('aria-label', '点击同步滴答 NOTE');
    this.statusBarItem.addEventListener('click', () => {
      if (this.statusBarItem) this.statusBarItem.setText('滴答 同步中…');
      this.syncNotesNow(true)
        .catch(error => new Notice(`NOTE 同步失败：${error.message}`))
        .finally(() => this.updateStatusBar());
    });
    this.updateStatusBar();
  }

  onWorkspaceReady() {
    if (this._unloaded) return;
    this._workspaceReady = true;
    if (this._needsCacheMigration) {
      this._needsCacheMigration = false;
      this.saveCache().then(() => this.saveSettings()).catch(() => {});
    } else if (!this._cacheLoaded) {
      void this.ensureCacheLoaded();
    }
    if (this.settings.selectedView === 'summary' || String(this.settings.selectedView || '').startsWith('custom:')) {
      this.refreshViews();
    }
    this.scheduleNoteSyncInterval();
    const runStartupSync = () => {
      this._startupSyncTimer = null;
      if (this._unloaded) return;
      if (this.settings.noteSyncProjectId && this.settings.noteAutoSyncOnStartup !== false) {
        this.syncNotesNow(false).catch(error => new Notice(`NOTE 自动同步失败：${error.message}`));
      }
      if (this.api.getToken()) this.refreshFromRemote(false).catch(() => {});
    };
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      this._startupSyncTimer = window.setTimeout(runStartupSync, 800);
    } else {
      runStartupSync();
    }
  }

  scheduleNoteSyncInterval() {
    if (!this.settings.noteSyncProjectId) return;
    const minutes = Math.max(0, Math.floor(Number(this.settings.noteAutoSyncMinutes) || 0));
    if (minutes > 0 && typeof window !== 'undefined' && typeof window.setInterval === 'function') {
      this.registerInterval(window.setInterval(() => {
        this.syncNotesNow(false).catch(error => new Notice(`NOTE 自动同步失败：${error.message}`));
      }, minutes * 60 * 1000));
    }
  }

  updateStatusBar() {
    if (!this.statusBarItem) return;
    const last = this.settings.lastNoteSyncAt ? new Date(this.settings.lastNoteSyncAt) : null;
    const pad = number => String(number).padStart(2, '0');
    this.statusBarItem.setText(last && !Number.isNaN(last.getTime())
      ? `滴答笔记 ${pad(last.getHours())}:${pad(last.getMinutes())}`
      : '滴答笔记');
  }

  onunload() {
    this._unloaded = true;
    if (this._startupSyncTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(this._startupSyncTimer);
      this._startupSyncTimer = null;
    }
    this.viewRefreshers.clear();
    this.syncStateListeners?.clear();
  }

  async handleVaultRename(file, oldPath) {
    if (!(file instanceof TFile) || !oldPath || file.path === oldPath) return;
    let linksChanged = false;
    let notesChanged = false;
    const links = this.settings?.taskNoteLinks || {};
    for (const link of Object.values(links)) {
      if (link && link.path === oldPath) {
        link.path = file.path;
        link.title = file.basename;
        linksChanged = true;
      }
    }
    for (const record of this.settings?.noteSyncRecords || []) {
      if (record && record.path === oldPath) {
        record.path = file.path;
        notesChanged = true;
      }
    }
    if (linksChanged || notesChanged) {
      await this.saveSettings();
      if (linksChanged) this.refreshViews();
    }
  }

  async migrateLegacyTokenSecret() {
    // v0.1.0 stored the token under a user-named secret; move it to the fixed key once.
    const legacyName = String(this.settings.tokenSecretName || '').trim();
    if (!legacyName) return;
    const storage = this.app.secretStorage;
    if (!storage) return;
    try {
      const legacy = storage.getSecret(legacyName);
      if (legacy && !storage.getSecret(SECRET_KEY) && typeof storage.setSecret === 'function') {
        await storage.setSecret(SECRET_KEY, legacy);
      }
    } catch (_) { /* keep the legacy name if the secret cannot be read */ }
    this.settings.tokenSecretName = '';
    await this.saveSettings();
  }

  cacheFilePath() {
    return this.manifest?.dir ? normalizePath(`${this.manifest.dir}/cache.json`) : '';
  }

  serializeCachePayload() {
    return JSON.stringify({
      cachedProjects: this.settings.cachedProjects || [],
      cachedTasks: this.settings.cachedTasks || [],
    });
  }

  async ensureCacheLoaded() {
    if (this._cacheLoaded) return;
    if (!this._cacheLoadPromise) this._cacheLoadPromise = this.loadCache();
    await this._cacheLoadPromise;
  }

  async loadCache() {
    if (this._cacheLoaded) return;
    const path = this.cacheFilePath();
    const adapter = this.app?.vault?.adapter;
    if (!path || !adapter || typeof adapter.exists !== 'function' || typeof adapter.read !== 'function') {
      this._cacheLoaded = true;
      return;
    }
    try {
      if (await adapter.exists(path)) {
        const raw = await adapter.read(path);
        if (!this._cacheDirtyFromSession && raw) {
          const parsed = JSON.parse(raw);
          const alreadyCompact = parsed?.v === 2;
          if (Array.isArray(parsed?.cachedProjects)) {
            this.settings.cachedProjects = alreadyCompact
              ? parsed.cachedProjects
              : parsed.cachedProjects.map(compactProjectForCache).filter(Boolean);
          }
          if (Array.isArray(parsed?.cachedTasks)) {
            this.settings.cachedTasks = alreadyCompact
              ? parsed.cachedTasks
              : parsed.cachedTasks.map(compactTaskForCache).filter(Boolean);
          }
          if (parsed?.lastSuccessfulSync && !this.settings.lastSuccessfulSync) {
            this.settings.lastSuccessfulSync = parsed.lastSuccessfulSync;
          }
          this._lastCacheHash = typeof parsed?.payloadHash === 'string' ? parsed.payloadHash : '';
          this.invalidateTaskIndex();
          this.refreshViews();
        }
      }
    } catch (_) {
      // Unreadable cache is non-fatal; the next remote sync rebuilds it.
    } finally {
      this._cacheLoaded = true;
    }
  }

  async saveCache() {
    const payload = this.serializeCachePayload();
    const payloadHash = hashText(payload);
    this._cacheDirtyFromSession = true;
    this._cacheLoaded = true;
    if (payloadHash === this._lastCacheHash) return false;
    const path = this.cacheFilePath();
    const adapter = this.app?.vault?.adapter;
    if (!path || !adapter || typeof adapter.write !== 'function') {
      this._lastCacheHash = payloadHash;
      return false;
    }
    const envelope = JSON.stringify({
      v: 2,
      payloadHash,
      cachedProjects: this.settings.cachedProjects || [],
      cachedTasks: this.settings.cachedTasks || [],
      lastSuccessfulSync: this.settings.lastSuccessfulSync || '',
    });
    await adapter.write(path, envelope);
    this._lastCacheHash = payloadHash;
    return true;
  }

  async saveSettings() {
    // Persist settings separately from the volatile task/project cache so data.json
    // stays tiny (~1 KB) and never blocks startup or causes heavy disk rewrites.
    const { cachedProjects, cachedTasks, ...persisted } = this.settings;
    await this.saveData(persisted);
  }

  setCachedProjects(projects) {
    this.settings.cachedProjects = (projects || []).map(compactProjectForCache).filter(Boolean);
    this.invalidateTaskIndex();
  }

  invalidateTaskIndex() {
    this._taskIndexDirty = true;
  }

  getTaskIndex() {
    const tasks = this.settings.cachedTasks || [];
    const projects = this.settings.cachedProjects || [];
    if (
      this._taskIndex
      && !this._taskIndexDirty
      && this._taskIndexTasksRef === tasks
      && this._taskIndexTasksLen === tasks.length
      && this._taskIndexProjectsRef === projects
      && this._taskIndexProjectsLen === projects.length
    ) {
      return this._taskIndex;
    }
    const projectColorMap = new Map();
    for (const project of projects) {
      if (!project || !project.id) continue;
      const color = sanitizeProjectColor(project.color);
      if (color) projectColorMap.set(project.id, color);
    }
    const byId = new Map();
    const dateRangeById = new Map();
    const singleDayByDate = new Map();
    const multiDay = [];
    const timedBySlot = new Map();
    const tagSet = new Set();
    for (const task of tasks) {
      if (!task) continue;
      if (task.id) byId.set(task.id, task);
      for (const tag of normalizeTaskTags(task.tags)) tagSet.add(tag);
      const range = taskDateRange(task);
      if (range) {
        if (task.id) dateRangeById.set(task.id, range);
        const [from, to] = range;
        if (from === to) {
          let bucket = singleDayByDate.get(from);
          if (!bucket) { bucket = []; singleDayByDate.set(from, bucket); }
          bucket.push(task);
        } else {
          multiDay.push({ task, from, to });
        }
      }
      if (!task.isAllDay) {
        const value = task.startDate || task.dueDate;
        if (value) {
          const parsed = new Date(value);
          if (!Number.isNaN(parsed.getTime())) {
            const timeDateKey = localDateString(parsed);
            const slotMinute = Math.floor((parsed.getHours() * 60 + parsed.getMinutes()) / 30) * 30;
            const slotKey = `${timeDateKey}|${slotMinute}`;
            let bucket = timedBySlot.get(slotKey);
            if (!bucket) { bucket = []; timedBySlot.set(slotKey, bucket); }
            bucket.push(task);
          }
        }
      }
    }
    const allTags = [...tagSet].sort((a, b) => a.localeCompare(b));
    this._taskIndex = { projectColorMap, byId, dateRangeById, singleDayByDate, multiDay, timedBySlot, allTags };
    this._taskIndexDirty = false;
    this._taskIndexTasksRef = tasks;
    this._taskIndexTasksLen = tasks.length;
    this._taskIndexProjectsRef = projects;
    this._taskIndexProjectsLen = projects.length;
    return this._taskIndex;
  }

  async activateCalendarView() {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE);
    let leaf = existing.length ? existing[0] : null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (leaf) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (leaf) workspace.revealLeaf(leaf);
  }

  notifySyncState() {
    for (const listener of this.syncStateListeners || []) {
      try { listener(); } catch (_) { /* ignore broken view listener */ }
    }
  }

  refreshViews() {
    for (const refresh of this.viewRefreshers) {
      try { refresh(); } catch (_) { /* one broken view must not break the rest */ }
    }
  }

  openSettings() {
    const setting = this.app.setting;
    if (!setting) return;
    setting.open();
    if (typeof setting.openTabById === 'function') setting.openTabById(this.manifest.id);
  }

  getTaskProjects() {
    return (this.settings.cachedProjects || []).filter(
      project => project && project.id && !project.closed
        && String(project.kind || '').toUpperCase() !== 'NOTE'
        && String(project.viewMode || '').toLowerCase() !== 'note'
    );
  }

  getActiveProjectFilterSet() {
    const selected = Array.isArray(this.settings.selectedProjectIds) ? this.settings.selectedProjectIds : [];
    if (!selected.length) return null;
    const validIds = new Set(this.getTaskProjects().map(p => p.id));
    if (!validIds.size) return null;
    const active = selected.filter(id => validIds.has(id));
    if (!active.length || active.length >= validIds.size) return null;
    return new Set(active);
  }

  isTaskVisible(task) {
    if (!task) return false;
    const filter = this.getActiveProjectFilterSet();
    return !filter || filter.has(task.projectId);
  }

  toggleProjectFilter(projectId) {
    if (!projectId) {
      this.settings.selectedProjectIds = [];
    } else {
      const allIds = this.getTaskProjects().map(p => p.id);
      const validSet = new Set(allIds);
      const current = (Array.isArray(this.settings.selectedProjectIds) ? this.settings.selectedProjectIds : [])
        .filter(id => validSet.has(id));
      let next;
      if (!current.length) {
        next = [projectId];
      } else if (current.includes(projectId)) {
        next = current.filter(id => id !== projectId);
      } else {
        next = [...current, projectId];
      }
      this.settings.selectedProjectIds = next.length >= allIds.length ? [] : next;
    }
    void this.saveSettings();
    this.refreshViews();
  }

  getTaskById(taskId) {
    return this.getTaskIndex().byId.get(taskId) || null;
  }

  getTasksForDate(dateKey) {
    const index = this.getTaskIndex();
    const filter = this.getActiveProjectFilterSet();
    const singles = index.singleDayByDate.get(dateKey);
    const result = [];
    if (singles) {
      for (const task of singles) {
        if (!filter || filter.has(task.projectId)) result.push(task);
      }
    }
    for (const item of index.multiDay) {
      if (dateKey >= item.from && dateKey <= item.to && (!filter || filter.has(item.task.projectId))) {
        result.push(item.task);
      }
    }
    return result;
  }

  getSingleDayTasksForDate(dateKey) {
    const singles = this.getTaskIndex().singleDayByDate.get(dateKey);
    if (!singles || !singles.length) return [];
    const filter = this.getActiveProjectFilterSet();
    return filter ? singles.filter(task => filter.has(task.projectId)) : singles;
  }

  getMultiDaySpansInRange(startKey, endKey) {
    const filter = this.getActiveProjectFilterSet();
    const spans = [];
    for (const item of this.getTaskIndex().multiDay) {
      if (item.to < startKey || item.from > endKey) continue;
      if (filter && !filter.has(item.task.projectId)) continue;
      spans.push(item);
    }
    return spans;
  }

  getTimedTasksForSlot(dateKey, minute) {
    const tasks = this.getTaskIndex().timedBySlot.get(`${dateKey}|${minute}`);
    if (!tasks || !tasks.length) return [];
    const filter = this.getActiveProjectFilterSet();
    return filter ? tasks.filter(task => filter.has(task.projectId)) : tasks;
  }

  getAllDayTasksForDate(dateKey) {
    const tasks = this.getTasksForDate(dateKey);
    const out = [];
    for (const task of tasks) {
      if (task.isAllDay) {
        out.push(task);
        continue;
      }
      const range = taskDateRange(task);
      if (range && range[0] !== range[1]) {
        const anchor = task.startDate || task.dueDate;
        const parsed = anchor ? new Date(anchor) : null;
        const timedStartKey = parsed && !Number.isNaN(parsed.getTime()) ? localDateString(parsed) : '';
        if (timedStartKey !== dateKey) out.push(task);
      }
    }
    return out;
  }

  getProjectColor(projectId) {
    return this.getTaskIndex().projectColorMap.get(projectId) || '';
  }

  getAllTags(extraTasks = []) {
    const set = new Set(this.getTaskIndex().allTags || []);
    for (const task of extraTasks || []) {
      for (const tag of normalizeTaskTags(task?.tags)) set.add(tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  getNormalizedVisibleViews() {
    const validIds = new Set(BUILTIN_VIEWS.map(v => v.id));
    const raw = Array.isArray(this.settings.visibleViews) ? this.settings.visibleViews : BUILTIN_VIEWS.map(v => v.id);
    const seen = new Set();
    const out = [];
    for (const id of raw) {
      if (validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out.length ? out : ['month'];
  }

  getVisibleViewTabs() {
    const builtins = this.getNormalizedVisibleViews()
      .map(id => BUILTIN_VIEWS.find(v => v.id === id))
      .filter(Boolean)
      .map(v => ({ id: v.id, label: v.label, kind: 'builtin' }));
    const pinnedCustoms = (this.settings.customViews || [])
      .filter(v => v && v.id && v.pinned)
      .map(v => ({ id: `custom:${v.id}`, label: v.name || '自定义', kind: 'custom', preset: v }));
    return [...builtins, ...pinnedCustoms];
  }

  async setVisibleViews(ids) {
    const validIds = new Set(BUILTIN_VIEWS.map(v => v.id));
    const filtered = (ids || []).filter(id => validIds.has(id));
    this.settings.visibleViews = filtered.length ? filtered : ['month'];
    await this.saveSettings();
    this.refreshViews();
  }

  applySummaryPreset(preset, save = true) {
    if (!preset) return;
    this.settings.summaryFilter = {
      ...DEFAULT_SUMMARY_FILTER,
      rangePreset: preset.rangePreset || 'week',
      customStart: preset.customStart || '',
      customEnd: preset.customEnd || '',
      projectId: preset.projectId || '',
      tag: preset.tag || '',
      status: preset.status || 'all',
      priority: preset.priority ?? 'all',
      groupBy: preset.groupBy || 'project',
      showDesc: preset.showDesc !== false,
      activePresetId: preset.id || '',
    };
    if (save) void this.saveSettings();
  }

  async saveCustomView(entry) {
    if (!Array.isArray(this.settings.customViews)) this.settings.customViews = [];
    const id = entry.id || `cv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      name: String(entry.name || '').trim() || '自定义视图',
      pinned: Boolean(entry.pinned),
      rangePreset: entry.rangePreset || 'week',
      customStart: entry.customStart || '',
      customEnd: entry.customEnd || '',
      projectId: entry.projectId || '',
      tag: entry.tag || '',
      status: entry.status || 'all',
      priority: entry.priority ?? 'all',
      groupBy: entry.groupBy || 'project',
      showDesc: entry.showDesc !== false,
    };
    const idx = this.settings.customViews.findIndex(v => v && v.id === id);
    if (idx >= 0) this.settings.customViews[idx] = record;
    else this.settings.customViews.push(record);
    this.applySummaryPreset(record, false);
    if (record.pinned) this.settings.selectedView = `custom:${record.id}`;
    await this.saveSettings();
    this.refreshViews();
    return record;
  }

  async toggleCustomViewPinned(id, pinned) {
    const preset = (this.settings.customViews || []).find(v => v && v.id === id);
    if (!preset) return;
    preset.pinned = Boolean(pinned);
    await this.saveSettings();
    this.refreshViews();
  }

  async deleteCustomView(id) {
    this.settings.customViews = (this.settings.customViews || []).filter(v => v && v.id !== id);
    if (this.settings.summaryFilter?.activePresetId === id) {
      this.settings.summaryFilter.activePresetId = '';
    }
    if (this.settings.selectedView === `custom:${id}`) {
      this.settings.selectedView = 'summary';
    }
    await this.saveSettings();
    this.refreshViews();
  }

  getCachedCompletedTasksForRange(startKey, endKey) {
    if (!this._completedRangeCache) this._completedRangeCache = new Map();
    return this._completedRangeCache.get(`${startKey}|${endKey}`) || [];
  }

  ensureCompletedTasksForRange(startKey, endKey) {
    if (!startKey || !endKey) return false;
    if (!this._completedRangeCache) this._completedRangeCache = new Map();
    if (!this._completedRangeLoading) this._completedRangeLoading = new Set();
    const cacheKey = `${startKey}|${endKey}`;
    if (this._completedRangeCache.has(cacheKey)) return false;
    if (this._completedRangeLoading.has(cacheKey)) return true;
    const projects = (this.settings.cachedProjects || []).filter(
      project => project && project.id
        && String(project.kind || '').toUpperCase() !== 'NOTE'
        && String(project.viewMode || '').toLowerCase() !== 'note'
    );
    if (!projects.length) return false;
    this._completedRangeLoading.add(cacheKey);
    const startIso = toLocalIsoWithOffset(startKey, '00:00');
    const endIso = toLocalIsoWithOffset(endKey, '23:59').replace(/:00([+-]\d{2}:\d{2})$/, ':59$1');
    const projectMap = new Map(projects.map(p => [p.id, p]));
    this.api.getCompletedTasks(projects.map(p => p.id), startIso, endIso)
      .then(tasks => {
        const normalized = (tasks || []).filter(t => t && t.id && t.kind !== 'NOTE').map(t => {
          const proj = projectMap.get(t.projectId);
          return compactTaskForCache({
            ...t,
            status: 2,
            completed: true,
            projectName: t.projectName || proj?.name || '',
            projectColor: sanitizeProjectColor(t.projectColor || proj?.color),
            _source: 'dida',
          });
        }).filter(Boolean);
        this._completedRangeCache.set(cacheKey, normalized);
        this.refreshViews();
      })
      .catch(() => {
        // Store empty array on transient error so we don't spin infinitely on re-renders;
        // manual sync clears the cache so the user can retry anytime.
        this._completedRangeCache.set(cacheKey, []);
        this.refreshViews();
      })
      .finally(() => {
        this._completedRangeLoading.delete(cacheKey);
      });
    return true;
  }

  clearCompletedRangeCache() {
    this._completedRangeCache?.clear();
  }

  renderWeeklyFileName(info, suffix) {
    const template = this.settings.weeklyNameTemplate || DEFAULT_SETTINGS.weeklyNameTemplate;
    const raw = template
      .replace(/\{weekYear\}/g, String(info.year))
      .replace(/\{weekNo\}/g, String(info.week).padStart(2, '0'))
      .replace(/\{suffix\}/g, String(suffix ?? ''));
    return escapePathSegment(raw).replace(/\.md$/i, '');
  }

  async refreshFromRemote(showNotice = false) {
    if (this._taskSyncPromise) {
      try {
        const result = await this._taskSyncPromise;
        if (showNotice && result) new Notice(`同步完成：${result.projectCount} 个清单，${result.taskCount} 个任务。`);
      } catch (error) {
        if (showNotice) new Notice(`同步失败：${error.message}`);
        else throw error;
      }
      return;
    }
    this.isSyncingTasks = true;
    this.notifySyncState();
    const run = (async () => {
      const projects = await this.api.getProjects();
      const tasks = await this.api.loadAllTasks(projects);
      const compactProjects = projects.map(compactProjectForCache).filter(Boolean);
      const compactTasks = tasks.map(compactTaskForCache).filter(Boolean);
      const nextHash = hashText(JSON.stringify({ cachedProjects: compactProjects, cachedTasks: compactTasks }));
      const changed = nextHash !== this._lastCacheHash;
      this.settings.cachedProjects = compactProjects;
      this.settings.cachedTasks = compactTasks;
      this.settings.lastSuccessfulSync = new Date().toISOString();
      this._cacheDirtyFromSession = true;
      this._cacheLoaded = true;
      if (changed || showNotice) this.clearCompletedRangeCache();
      if (changed) {
        this.invalidateTaskIndex();
        await this.saveCache();
        this.refreshViews();
      }
      return { projectCount: projects.length, taskCount: tasks.length };
    })();
    this._taskSyncPromise = run;
    try {
      const result = await run;
      if (showNotice) new Notice(`同步完成：${result.projectCount} 个清单，${result.taskCount} 个任务。`);
    } catch (error) {
      // loadAllTasks only returns after every visible project succeeded, so the
      // previous cache stays untouched on partial failures.
      if (showNotice) new Notice(`同步失败：${error.message}`);
      else throw error;
    } finally {
      this._taskSyncPromise = null;
      this.isSyncingTasks = false;
      this.notifySyncState();
    }
  }

  async updateTaskSchedule(task, changes) {
    await this.ensureCacheLoaded();
    const payload = { ...changes };
    if (payload.isAllDay === false && !payload.timeZone) {
      payload.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
    const updated = await this.api.updateTask(task, payload);
    const merged = { ...task, ...payload };
    if (updated && typeof updated === 'object') {
      for (const [key, value] of Object.entries(updated)) {
        if (value !== undefined && value !== null) merged[key] = value;
      }
    }
    const compacted = compactTaskForCache(merged) || merged;
    const index = this.settings.cachedTasks.findIndex(item => item.id === task.id);
    if (index >= 0) this.settings.cachedTasks[index] = compacted;
    else this.settings.cachedTasks.push(compacted);
    this.invalidateTaskIndex();
    await this.saveCache();
    this.refreshViews();
    new Notice('任务已更新。');
  }

  async completeTask(task) {
    if (!task) return false;
    if (Number(task.status) === 2 || task.completed === true) {
      new Notice('首版暂不提供重新打开已完成任务，避免误改远端状态。');
      return false;
    }
    this._completingTaskIds = this._completingTaskIds || new Set();
    if (task.id && this._completingTaskIds.has(task.id)) return false;
    if (task.id) this._completingTaskIds.add(task.id);
    try {
      await this.ensureCacheLoaded();
      await this.api.completeTask(task);
      const completedAt = new Date().toISOString();
      task.status = 2;
      task.completed = true;
      if (!task.completedTime) task.completedTime = completedAt;
      const cached = (this.settings.cachedTasks || []).find(item => item && item.id === task.id);
      if (cached && cached !== task) {
        cached.status = 2;
        cached.completed = true;
        if (!cached.completedTime) cached.completedTime = completedAt;
      }
      this.invalidateTaskIndex();
      this.clearCompletedRangeCache?.();
      await this.saveCache();
      this.refreshViews();
      new Notice('任务已完成。');
      return true;
    } catch (error) {
      new Notice(`完成任务失败：${error.message}`);
      return false;
    } finally {
      if (task.id) this._completingTaskIds.delete(task.id);
    }
  }

  async moveTaskToDate(task, date, minute = null) {
    const anchorKey = getTaskCalendarDate(task) || localDateString(date);
    const anchor = parseLocalDate(anchorKey) || dateOnly(date);
    const dayDelta = Math.round((dateOnly(date).getTime() - dateOnly(anchor).getTime()) / 86400000);
    const shiftKey = key => {
      const moved = parseLocalDate(key);
      moved.setDate(moved.getDate() + dayDelta);
      return localDateString(moved);
    };
    let changes;
    if (minute === null || !Number.isFinite(minute)) {
      // Dropped on a date cell: keep the times, move the calendar dates.
      const startKey = task.startDate ? calendarDateKey(task.startDate) : localDateString(date);
      const dueKey = task.dueDate ? calendarDateKey(task.dueDate) : localDateString(date);
      if (task.isAllDay || (!task.startDate && !task.dueDate)) {
        changes = { isAllDay: true, startDate: allDayIso(shiftKey(startKey)), dueDate: allDayIso(shiftKey(dueKey)) };
      } else {
        const startTime = taskLocalParts(task.startDate, false)?.time || '00:00';
        const endTime = taskLocalParts(task.dueDate, false)?.time || '00:00';
        changes = {
          isAllDay: false,
          startDate: toLocalIsoWithOffset(shiftKey(startKey), startTime),
          dueDate: toLocalIsoWithOffset(shiftKey(dueKey), endTime),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        };
      }
    } else {
      // Dropped on a time slot: place the start at the slot and keep the duration.
      const originalStart = task.startDate && !task.isAllDay ? new Date(task.startDate) : null;
      const originalDue = task.dueDate && !task.isAllDay ? new Date(task.dueDate) : null;
      const durationMs = originalStart && originalDue && originalDue > originalStart
        ? originalDue.getTime() - originalStart.getTime()
        : 30 * 60 * 1000;
      const slotStart = dateOnly(date);
      slotStart.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
      const slotEnd = new Date(slotStart.getTime() + durationMs);
      const pad = number => String(number).padStart(2, '0');
      changes = {
        isAllDay: false,
        startDate: toLocalIsoWithOffset(localDateString(slotStart), `${pad(slotStart.getHours())}:${pad(slotStart.getMinutes())}`),
        dueDate: toLocalIsoWithOffset(localDateString(slotEnd), `${pad(slotEnd.getHours())}:${pad(slotEnd.getMinutes())}`),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      };
    }
    await this.updateTaskSchedule(task, changes);
  }

  async openLinkedNote(path) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) await this.app.workspace.getLeaf(false).openFile(file);
    else new Notice(`找不到关联笔记：${path}`);
  }

  noteSyncFolder() {
    return normalizePath(this.settings.noteSyncFolder || DEFAULT_SETTINGS.noteSyncFolder).replace(/^\/+|\/+$/g, '');
  }

  buildRenamedNotePath(folder, currentPath, newTitle) {
    // A remote title change renames only the mapped file; the mapping keeps pointing at it.
    const clean = String(newTitle || '').replace(/\.md$/i, '').replace(/[\\/:*?"<>|]/g, '-').trim();
    const name = clean || '未命名笔记';
    return normalizePath(`${folder ? `${folder}/` : ''}${name}.md`);
  }

  async ensureNoteFolder(folder) {
    if (!folder) return;
    let current = '';
    for (const part of folder.split('/')) {
      if (!part) continue;
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFile) throw new Error(`无法创建文件夹：${current} 已被同名文件占用。`);
      if (!existing) await this.app.vault.createFolder(current);
    }
  }

  async createUniqueNoteFile(folder, title, content) {
    // New remote NOTEs only ever create new files; an existing file is never overwritten.
    await this.ensureNoteFolder(folder);
    const clean = String(title || '').replace(/\.md$/i, '').replace(/[\\/:*?"<>|]/g, '-').trim() || '未命名笔记';
    let path = normalizePath(`${folder ? `${folder}/` : ''}${clean}.md`);
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder ? `${folder}/` : ''}${clean} (${suffix++}).md`);
    await this.app.vault.create(path, content);
    return path;
  }

  async renameNoteFile(oldPath, desiredPath) {
    const file = this.app.vault.getAbstractFileByPath(oldPath);
    if (!(file instanceof TFile) || desiredPath === oldPath) return oldPath;
    await this.ensureNoteFolder(normalizePath(desiredPath.slice(0, Math.max(desiredPath.lastIndexOf('/'), 0))));
    let target = desiredPath;
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(target)) target = desiredPath.replace(/\.md$/i, ` (${suffix++}).md`);
    await this.app.vault.rename(file, target);
    return target;
  }

  async syncNotesNow(showNotice = false) {
    if (this._noteSyncPromise) {
      const result = await this._noteSyncPromise;
      if (showNotice && result) {
        const summary = `NOTE 同步完成：新建 ${result.created}，远端更新 ${result.updated}，本地上传 ${result.pushed}，冲突 ${result.conflicts}，远端缺失 ${result.missing}。`;
        new Notice(result.messages.length ? `${summary}\n${result.messages.slice(0, 6).join('\n')}` : summary);
      }
      return result;
    }
    const run = this._runSyncNotes(showNotice);
    this._noteSyncPromise = run;
    try {
      return await run;
    } finally {
      this._noteSyncPromise = null;
    }
  }

  async _runSyncNotes(showNotice = false) {
    const projectId = this.settings.noteSyncProjectId;
    if (!projectId) throw new Error('请先在设置中选择一个滴答笔记（NOTE）清单。');
    const folder = this.noteSyncFolder();
    const records = this.settings.noteSyncRecords;
    const notes = await this.api.getNotes(projectId);
    const seen = new Set();
    const messages = [];
    let created = 0, updated = 0, pushed = 0, conflicts = 0;

    for (const note of notes) {
      if (!note || !note.id) continue;
      seen.add(note.id);
      const remoteTitle = String(note.title || '').trim() || '未命名笔记';
      // A missing content field is not an empty body: skip instead of treating it as blank.
      const remoteContent = typeof note.content === 'string' ? note.content : (typeof note.desc === 'string' ? note.desc : null);
      if (remoteContent === null) {
        messages.push(`${remoteTitle}：滴答未返回正文，本轮跳过。`);
        continue;
      }

      let record = records.find(item => item && item.noteId === note.id);
      if (!record) {
        const path = await this.createUniqueNoteFile(folder, remoteTitle, remoteContent);
        record = { noteId: note.id, projectId, path, lastSyncedHash: hashText(remoteContent), lastSyncedTitle: remoteTitle };
        records.push(record);
        // Persist each mapping immediately: a later failure must not re-import this NOTE.
        await this.saveSettings();
        created++;
        continue;
      }

      const file = this.app.vault.getAbstractFileByPath(record.path);
      if (!(file instanceof TFile)) {
        // The local file is gone; the remote NOTE must survive. Re-import it as a new file.
        const path = await this.createUniqueNoteFile(folder, remoteTitle, remoteContent);
        record.path = path;
        record.lastSyncedHash = hashText(remoteContent);
        record.lastSyncedTitle = remoteTitle;
        record.missing = false;
        record.conflict = false;
        await this.saveSettings();
        created++;
        messages.push(`${remoteTitle}：本地文件已丢失，已从滴答重新导入。`);
        continue;
      }

      const localContent = await this.app.vault.read(file);
      const localHash = hashText(localContent);
      const remoteHash = hashText(remoteContent);
      const baseline = record.lastSyncedHash;
      const localChanged = localHash !== baseline;
      const remoteChanged = remoteHash !== baseline;

      if (record.conflict && !localChanged) {
        // A previous conflict is still waiting to be tidied by hand; do not touch either side.
        messages.push(`${remoteTitle}：上次同步的冲突尚未整理，本轮跳过。`);
        continue;
      }

      if (localChanged && remoteChanged && localHash === remoteHash) {
        record.lastSyncedHash = remoteHash;
        record.lastSyncedTitle = remoteTitle;
        record.conflict = false;
        await this.saveSettings();
        continue;
      }

      if (localChanged && remoteChanged) {
        // Both sides moved: keep both contents, never pick a winner automatically.
        const merged = `${remoteContent}\n\n【dida 冲突】本地与滴答笔记同时修改，双方内容均保留在下方；整理完成后请删除本提示。\n\n${localContent}\n`;
        let concurrent = false;
        await this.app.vault.process(file, current => {
          if (hashText(current) !== localHash) { concurrent = true; return current; }
          return merged;
        });
        if (concurrent) {
          messages.push(`${remoteTitle}：同步期间文件又被编辑，本轮跳过，请稍后重试。`);
          continue;
        }
        record.lastSyncedHash = hashText(merged);
        record.lastSyncedTitle = remoteTitle;
        record.conflict = true;
        await this.saveSettings();
        conflicts++;
        messages.push(`${remoteTitle}：本地与滴答笔记同时修改，已保留双方内容。`);
        continue;
      }

      if (remoteChanged) {
        // Remote moved while local still sits at the baseline: safe to write remote content back.
        let concurrent = false;
        await this.app.vault.process(file, current => {
          if (hashText(current) !== localHash) { concurrent = true; return current; }
          return remoteContent;
        });
        if (concurrent) {
          messages.push(`${remoteTitle}：同步期间文件又被编辑，本轮跳过，请稍后重试。`);
          continue;
        }
        if (remoteTitle !== record.lastSyncedTitle) {
          record.path = await this.renameNoteFile(record.path, this.buildRenamedNotePath(folder, record.path, remoteTitle));
        }
        record.lastSyncedHash = remoteHash;
        record.lastSyncedTitle = remoteTitle;
        record.conflict = false;
        await this.saveSettings();
        updated++;
        continue;
      }

      if (localChanged) {
        // Local moved while remote sits at the baseline: push only losslessly convertible content.
        const blocked = hasUnsupportedNoteMarkdown(localContent);
        if (blocked.length) {
          messages.push(`${remoteTitle}：本地包含暂不支持的内容（${blocked.join('、')}），未上传，原文保留。`);
          continue;
        }
        await this.api.updateNote(note, localContent, remoteTitle);
        // Only advance the baseline after Dida confirms the exact submitted content.
        await this.api.verifyNoteUpdate(projectId, note.id, remoteTitle, localContent);
        record.lastSyncedHash = localHash;
        record.lastSyncedTitle = remoteTitle;
        record.conflict = false;
        await this.saveSettings();
        pushed++;
        continue;
      }

      // Content unchanged on both sides; only the remote title may have moved.
      if (remoteTitle !== record.lastSyncedTitle) {
        record.path = await this.renameNoteFile(record.path, this.buildRenamedNotePath(folder, record.path, remoteTitle));
        record.lastSyncedTitle = remoteTitle;
        await this.saveSettings();
      }
    }

    // A NOTE that vanished remotely is only marked missing; the local file is never deleted.
    let missing = 0;
    for (const record of records) {
      if (!record || !record.noteId) continue;
      if (record.projectId && record.projectId !== projectId) continue;
      if (!seen.has(record.noteId)) {
        if (!record.missing) {
          record.missing = true;
          missing++;
          messages.push(`${record.lastSyncedTitle || record.path}：滴答端未找到该 NOTE，已标记缺失；本地文件保留。`);
        }
      } else if (record.missing) {
        record.missing = false;
      }
    }

    this.settings.lastNoteSyncAt = new Date().toISOString();
    await this.saveSettings();
    this.updateStatusBar();
    const summary = `NOTE 同步完成：新建 ${created}，远端更新 ${updated}，本地上传 ${pushed}，冲突 ${conflicts}，远端缺失 ${missing}。`;
    if (showNotice) new Notice(messages.length ? `${summary}\n${messages.slice(0, 6).join('\n')}` : summary);
    return { created, updated, pushed, conflicts, missing, messages };
  }

  async uploadCurrentNoteAsDidaNote() {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== 'md') {
      new Notice('请先打开一篇 Markdown 笔记。');
      return;
    }
    const projectId = this.settings.noteSyncProjectId;
    if (!projectId) {
      new Notice('请先在插件设置中选择滴答笔记（NOTE）清单。');
      return;
    }
    const records = this.settings.noteSyncRecords;
    if (records.some(item => item && item.path === file.path)) {
      // Already linked: running the command again enters two-way sync instead of duplicating.
      await this.syncNotesNow(true);
      return;
    }
    const content = await this.app.vault.read(file);
    const blocked = hasUnsupportedNoteMarkdown(content);
    if (blocked.length) {
      new Notice(`无法上传：笔记包含暂不支持的内容（${blocked.join('、')}）。请先整理为受支持的普通 Markdown。`);
      return;
    }
    const created = await this.api.createNote({ title: file.basename, projectId, content });
    const noteId = created && created.id;
    if (!noteId) {
      throw new Error('滴答未返回新 NOTE 的 ID；请先到滴答清单确认是否已创建，避免重复上传。');
    }
    const record = { noteId, projectId, path: file.path, lastSyncedHash: hashText(content), lastSyncedTitle: file.basename };
    records.push(record);
    await this.saveSettings();
    new Notice(`已上传为滴答 NOTE：${file.basename}`);
  }
}

DidaObsidianPlugin.__test = {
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
};

module.exports = DidaObsidianPlugin;
