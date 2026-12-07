const {
  Plugin,
  ItemView,
  PluginSettingTab,
  Setting,
  Modal,
  Notice,
  TFile,
  normalizePath,
  requestUrl,
} = require('obsidian');

const VIEW_TYPE = 'dida-calendar-view';
const SECRET_KEY = 'dida-for-obsidian-api-token';
const TOKEN_SETTINGS_URL = 'https://dida365.com/webapp/#q/all/tasks?modalType=settings';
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

function taskIncludesDate(task, dateValue) {
  const start = parseLocalDate(calendarDateKey(task?.startDate || task?.dueDate));
  const end = parseLocalDate(calendarDateKey(task?.dueDate || task?.startDate));
  const date = parseLocalDate(dateValue);
  if (!start || !end || !date) return false;
  const startKey = localDateString(start);
  const endKey = localDateString(end);
  const key = localDateString(date);
  return key >= (startKey <= endKey ? startKey : endKey) && key <= (startKey <= endKey ? endKey : startKey);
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
    [/!\?\[\[/, 'Obsidian 嵌入'],
    [/\[\[[^\]]+\]\]/, 'Obsidian 双链'],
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
    // Small concurrency limit keeps the plugin polite to the API.
    for (let i = 0; i < activeProjects.length; i += 3) {
      const batch = activeProjects.slice(i, i + 3);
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

  async createTask({ title, projectId, startDate, dueDate, isAllDay, priority, repeatFlag, desc }) {
    const payload = { title, projectId, priority: Number(priority ?? 0) };
    if (startDate) payload.startDate = startDate;
    if (dueDate) payload.dueDate = dueDate;
    if (repeatFlag) payload.repeatFlag = repeatFlag;
    if (desc) { payload.desc = desc; payload.content = desc; }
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
    // 'year' was removed in v0.2.5; older saved settings fall back to month.
    this.mode = ['day', 'week', 'month', 'mini'].includes(plugin.settings.selectedView) ? plugin.settings.selectedView : 'month';
    this.selectedDate = parseLocalDate(plugin.settings.lastSelectedDate) || dateOnly(new Date());
    this.displayDate = new Date(this.selectedDate);
    this.root = null;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return '滴答日历'; }
  getIcon() { return 'check-circle'; }

  async onOpen() {
    this.render();
    this.plugin.viewRefreshers.add(this.refreshBound = () => this.render());
  }

  async onClose() {
    if (this.refreshBound) this.plugin.viewRefreshers.delete(this.refreshBound);
  }

  render() {
    const container = this.containerEl;
    container.empty();
    container.addClass('dida-calendar-view');
    this.root = container.createDiv({ cls: 'dida-calendar-root' });

    const header = this.root.createDiv({ cls: 'dida-header' });
    const brand = header.createDiv({ cls: 'dida-brand' });
    const logo = brand.createDiv({ cls: 'dida-logo', text: '✓' });
    safeText(brand, 'span', 'Dida 日历', 'dida-brand-name');
    const actions = header.createDiv({ cls: 'dida-header-actions' });
    makeButton(actions, '↻', 'dida-icon-button', () => this.plugin.refreshFromRemote(true), '立即同步');
    makeButton(actions, '⚙', 'dida-icon-button', () => this.plugin.openSettings(), '设置');

    if (!this.plugin.api.getToken()) {
      const connect = this.root.createDiv({ cls: 'dida-connect-banner' });
      safeText(connect, 'strong', '连接滴答清单');
      safeText(connect, 'div', '粘贴 dp_ API 口令即可使用，不需要填写名称或 ID。', 'dida-connect-copy');
      const links = connect.createDiv({ cls: 'dida-connect-actions' });
      makeButton(links, '获取 API 口令 ↗', 'dida-connect-link', () => openTokenSettings(this.plugin.settings.region));
      makeButton(links, '填写口令', 'dida-connect-button', () => this.plugin.openSettings());
    }

    const calendarSection = this.root.createDiv({ cls: 'dida-calendar-section' });
    const toolbar = calendarSection.createDiv({ cls: 'dida-toolbar' });
    const title = safeText(toolbar, 'div', '', 'dida-period-title');
    const nav = toolbar.createDiv({ cls: 'dida-date-nav' });
    makeButton(nav, '‹', 'dida-nav-button', () => this.shiftPeriod(-1), '上一个');
    makeButton(nav, '›', 'dida-nav-button', () => this.shiftPeriod(1), '下一个');
    makeButton(nav, '今天', 'dida-today-button', () => this.goToday());

    const tabs = calendarSection.createDiv({ cls: 'dida-view-tabs' });
    for (const [key, label] of [['day', '日'], ['week', '周'], ['month', '月'], ['mini', '迷你']]) {
      makeButton(tabs, label, `dida-view-tab ${this.mode === key ? 'is-active' : ''}`, () => {
        this.mode = key;
        this.plugin.settings.selectedView = key;
        void this.plugin.saveSettings();
        this.render();
      });
    }

    this.calendarCanvas = calendarSection.createDiv({ cls: 'dida-calendar-canvas' });
    this.updatePeriodTitle(title);
    if (this.mode === 'month') this.renderMonth(this.calendarCanvas);
    else if (this.mode === 'mini') this.renderMiniMonth(this.calendarCanvas);
    else if (this.mode === 'week') this.renderWeek(this.calendarCanvas);
    else this.renderDayTimeline(this.calendarCanvas);

    this.root.createDiv({ cls: 'dida-section-divider' });
    this.renderSelectedTasks(this.root);
  }

  updatePeriodTitle(title) {
    const d = this.displayDate;
    if (this.mode === 'month' || this.mode === 'mini') title.setText(`${d.getFullYear()}年${d.getMonth() + 1}月`);
    else if (this.mode === 'week') {
      const start = startOfIsoWeek(d);
      const end = addDays(start, 6);
      title.setText(`${start.getMonth() + 1}.${start.getDate()} — ${end.getMonth() + 1}.${end.getDate()}`);
    } else title.setText(`${d.getMonth() + 1}月${d.getDate()}日`);
  }

  shiftPeriod(direction) {
    const next = new Date(this.displayDate);
    if (this.mode === 'month' || this.mode === 'mini') next.setMonth(next.getMonth() + direction);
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
    const spans = [];
    for (const task of this.plugin.settings.cachedTasks || []) {
      const from = calendarDateKey(task.startDate || task.dueDate);
      const to = calendarDateKey(task.dueDate || task.startDate);
      if (!from || !to || to <= from) continue;
      if (to < startKey || from > endKey) continue;
      spans.push({ task, from, to });
    }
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
        const color = sanitizeProjectColor(item.task.projectColor || this.plugin.getProjectColor(item.task.projectId));
        if (color && !done) bar.style.setProperty('--dida-project-color', color);
        const check = makeButton(bar, done ? '✓' : '', 'dida-month-full-check', event => {
          event.stopPropagation();
          void this.markTaskDone(item.task);
        }, done ? '已完成' : '完成任务');
        safeText(bar, 'span', item.task.title || '未命名任务', 'dida-month-full-chiptitle');
        const timeLabel = this.taskTimeLabel(item.task);
        if (timeLabel) safeText(bar, 'span', timeLabel, 'dida-month-full-chiptime');
        bar.addEventListener('click', event => {
          if (event.target === check) return;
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
    this.attachTaskDropTarget(cell, date);

    const head = cell.createDiv({ cls: 'dida-month-full-cellhead' });
    safeText(head, 'span', String(date.getDate()), 'dida-month-full-daynum');
    const label = lunarDayLabel(date);
    if (label.text) safeText(head, 'span', label.text, `dida-month-full-lunar is-${label.type}`);

    // 单日任务进入事件条；跨天任务已由横条呈现，不再重复。
    const dayTasks = (this.plugin.settings.cachedTasks || []).filter(task => {
      const from = calendarDateKey(task.startDate || task.dueDate);
      const to = calendarDateKey(task.dueDate || task.startDate);
      return from && to && from === to && getTaskCalendarDate(task) === key;
    });
    if (!dayTasks.length) return;
    dayTasks.sort((a, b) => this.monthChipSortValue(a) - this.monthChipSortValue(b));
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
    const color = sanitizeProjectColor(task.projectColor || this.plugin.getProjectColor(task.projectId));
    if (color && !done) chip.style.setProperty('--dida-project-color', color);
    const check = makeButton(chip, done ? '✓' : '', 'dida-month-full-check', event => {
      event.stopPropagation();
      void this.markTaskDone(task);
    }, done ? '已完成' : '完成任务');
    safeText(chip, 'span', task.title || '未命名任务', 'dida-month-full-chiptitle');
    const timeLabel = this.taskTimeLabel(task);
    if (timeLabel) safeText(chip, 'span', timeLabel, 'dida-month-full-chiptime');
    chip.addEventListener('click', event => {
      if (event.target === check) return;
      new TaskDetailsModal(this.app, this.plugin, task).open();
    });
    this.attachTaskDragSource(chip, task);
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

  async markTaskDone(task) {
    if (this.isTaskDone(task)) {
      new Notice('首版暂不提供重新打开已完成任务，避免误改远端状态。');
      return;
    }
    try {
      await this.plugin.api.completeTask(task);
      task.status = 2;
      task.completed = true;
      await this.plugin.saveData(this.plugin.settings);
      this.render();
      new Notice('任务已完成。');
    } catch (error) {
      new Notice(`完成任务失败：${error.message}`);
    }
  }

  renderMiniMonth(parent) {
    const grid = parent.createDiv({ cls: 'dida-month-grid' });
    ['周', '一', '二', '三', '四', '五', '六', '日'].forEach((label, index) => {
      safeText(grid, 'div', label, `dida-weekday ${index === 0 ? 'dida-weekday-number' : ''}`);
    });
    const first = new Date(this.displayDate.getFullYear(), this.displayDate.getMonth(), 1);
    const start = startOfIsoWeek(first);
    const last = new Date(this.displayDate.getFullYear(), this.displayDate.getMonth() + 1, 0);
    const rows = Math.ceil(((last - start) / 86400000 + 1) / 7);
    for (let week = 0; week < rows; week++) {
      const weekStart = addDays(start, week * 7);
      const info = getIsoWeek(weekStart);
      makeButton(grid, String(info.week).padStart(2, '0'), 'dida-week-number', () => {
        new WeeklyReportModal(this.app, this.plugin, weekStart).open();
      }, `创建或打开 ${info.year} 年第 ${info.week} 周周报`);
      for (let day = 0; day < 7; day++) {
        const date = addDays(weekStart, day);
        const key = localDateString(date);
        const tasks = this.plugin.getTasksForDate(key);
        const isSelected = key === localDateString(this.selectedDate);
        const isToday = key === localDateString(dateOnly(new Date()));
        const cell = makeButton(grid, '', `dida-date-cell ${date.getMonth() !== this.displayDate.getMonth() ? 'is-outside' : ''} ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}`, () => this.selectDate(date));
        safeText(cell, 'span', String(date.getDate()), 'dida-date-number');
        this.attachTaskDropTarget(cell, date);
        if (tasks.length) {
          const marks = cell.createDiv({ cls: 'dida-month-task-marks' });
          for (const task of tasks.slice(0, 3)) {
            const done = Number(task.status) === 2 || task.completed === true;
            const mark = marks.createSpan({ cls: `dida-month-task-mark ${done ? 'is-complete' : ''}` });
            const color = sanitizeProjectColor(task.projectColor || this.plugin.getProjectColor(task.projectId));
            if (color && !done) mark.style.backgroundColor = color;
            this.attachTaskDragSource(mark, task);
          }
        }
      }
    }
  }

  renderWeek(parent) {
    const grid = parent.createDiv({ cls: 'dida-week-time-grid' });
    const weekStart = startOfIsoWeek(this.displayDate);
    const weekInfo = getIsoWeek(weekStart);
    // Corner cell carries the ISO week number, matching the month view column;
    // clicking it opens or creates that week's report.
    makeButton(grid, `W${String(weekInfo.week).padStart(2, '0')}`, 'dida-week-time-head dida-week-time-label dida-week-number-head', () => {
      new WeeklyReportModal(this.app, this.plugin, weekStart).open();
    }, `创建或打开 ${weekInfo.year} 年第 ${weekInfo.week} 周周报`);
    const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
    for (let index = 0; index < 7; index++) {
      const date = addDays(weekStart, index);
      const key = localDateString(date);
      const selected = key === localDateString(this.selectedDate);
      const head = makeButton(grid, '', `dida-week-time-head ${selected ? 'is-selected' : ''}`, () => this.selectDate(date));
      safeText(head, 'span', weekdays[index], 'dida-week-day-name');
      safeText(head, 'strong', String(date.getDate()), 'dida-week-day-number');
      this.attachTaskDropTarget(head, date);
    }

    for (let minute = 8 * 60; minute < 22 * 60; minute += 30) {
      const label = minute % 60 === 0 ? `${String(Math.floor(minute / 60)).padStart(2, '0')}:00` : '';
      safeText(grid, 'div', label, 'dida-week-time-label');
      for (let day = 0; day < 7; day++) {
        const date = addDays(weekStart, day);
        const slot = grid.createDiv({ cls: 'dida-time-slot dida-week-time-slot' });
        slot.dataset.date = localDateString(date);
        slot.dataset.minute = String(minute);
        this.attachTaskDropTarget(slot, date, minute);
        const task = this.plugin.getTasksForDate(localDateString(date)).find(item => {
          const value = item.startDate || item.dueDate;
          if (!value || item.isAllDay) return false;
          const parsed = new Date(value);
          return !Number.isNaN(parsed.getTime()) && localDateString(parsed) === localDateString(date) && Math.floor((parsed.getHours() * 60 + parsed.getMinutes()) / 30) * 30 === minute;
        });
        if (task) {
          const event = safeText(slot, 'span', task.title || '任务', 'dida-time-event');
          this.attachTaskDragSource(event, task);
        }
      }
    }
    this.attachTimeRangeCreation(grid);
  }

  renderDayTimeline(parent) {
    const grid = parent.createDiv({ cls: 'dida-day-timeline' });
    const dayKey = localDateString(this.selectedDate);
    const dayWeekInfo = getIsoWeek(this.selectedDate);
    // Same week-number entry point as the week and month views.
    makeButton(grid, `W${String(dayWeekInfo.week).padStart(2, '0')}`, 'dida-hour-label dida-time-head dida-week-number-head', () => {
      new WeeklyReportModal(this.app, this.plugin, this.selectedDate).open();
    }, `创建或打开 ${dayWeekInfo.year} 年第 ${dayWeekInfo.week} 周周报`);
    safeText(grid, 'div', `${formatDateLabel(this.selectedDate)} · 拖动空白时间段创建任务`, 'dida-hour-label dida-time-hint');
    for (let minute = 6 * 60; minute < 23 * 60; minute += 30) {
      const label = minute % 60 === 0 ? `${String(Math.floor(minute / 60)).padStart(2, '0')}:00` : '';
      safeText(grid, 'div', label, 'dida-hour-label');
      const slot = grid.createDiv({ cls: 'dida-time-slot dida-hour-slot' });
      slot.dataset.date = dayKey;
      slot.dataset.minute = String(minute);
      this.attachTaskDropTarget(slot, this.selectedDate, minute);
      const scheduled = this.plugin.getTasksForDate(dayKey).filter(task => {
        const value = task.startDate || task.dueDate;
        if (!value || task.isAllDay) return false;
        const parsed = new Date(value);
        return !Number.isNaN(parsed.getTime()) && localDateString(parsed) === dayKey && Math.floor((parsed.getHours() * 60 + parsed.getMinutes()) / 30) * 30 === minute;
      });
      for (const task of scheduled) {
        const event = safeText(slot, 'span', task.title || '任务', 'dida-time-event');
        this.attachTaskDragSource(event, task);
      }
    }
    this.attachTimeRangeCreation(grid);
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
      if (!taskId) return;
      const task = (this.plugin.settings.cachedTasks || []).find(item => item.id === taskId);
      if (!task) return new Notice('没有找到这条任务，请先刷新任务列表。');
      await this.plugin.moveTaskToDate(task, date, minute);
      this.selectedDate = dateOnly(date);
      this.displayDate = new Date(this.selectedDate);
      await this.persistSelectedDate();
      this.render();
    });
  }

  attachTimeRangeCreation(grid) {
    let drag = null;
    const readSlot = (x, y) => {
      const element = document.elementFromPoint(x, y)?.closest('.dida-time-slot');
      if (!element || !grid.contains(element)) return null;
      const date = parseLocalDate(element.dataset.date);
      const minute = Number(element.dataset.minute);
      if (!date || !Number.isFinite(minute)) return null;
      date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
      return { date, timestamp: date.getTime() };
    };
    const updateSelection = () => {
      const low = Math.min(drag.start.timestamp, drag.end.timestamp);
      const high = Math.max(drag.start.timestamp, drag.end.timestamp);
      grid.querySelectorAll('.dida-time-slot').forEach(slot => {
        const date = parseLocalDate(slot.dataset.date);
        const minute = Number(slot.dataset.minute);
        if (!date) return;
        date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
        const timestamp = date.getTime();
        slot.toggleClass('is-time-selected', timestamp >= low && timestamp <= high);
      });
    };
    grid.addEventListener('pointerdown', event => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest?.('.dida-time-event')) return; // existing task chips use native drag-and-drop
      const point = readSlot(event.clientX, event.clientY);
      if (!point) return;
      drag = { start: point, end: point, pointerId: event.pointerId };
      event.preventDefault();
      try { event.target.setPointerCapture?.(event.pointerId); } catch (_) { /* pointer capture is optional */ }
      updateSelection();
    });
    grid.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const point = readSlot(event.clientX, event.clientY);
      if (!point) return;
      drag.end = point;
      updateSelection();
    });
    const finish = event => {
      if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
      const first = Math.min(drag.start.timestamp, drag.end.timestamp);
      let last = Math.max(drag.start.timestamp, drag.end.timestamp);
      if (last === first) last = first + 30 * 60 * 1000;
      drag = null;
      grid.querySelectorAll('.dida-time-slot.is-time-selected').forEach(slot => slot.removeClass('is-time-selected'));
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
      grid.querySelectorAll('.dida-time-slot.is-time-selected').forEach(slot => slot.removeClass('is-time-selected'));
    });
  }

  renderSelectedTasks(parent) {
    const section = parent.createDiv({ cls: 'dida-task-section' });
    const info = getIsoWeek(this.selectedDate);
    const header = section.createDiv({ cls: 'dida-task-section-header' });
    const titleWrap = header.createDiv();
    safeText(titleWrap, 'div', formatDateLabel(this.selectedDate), 'dida-selected-date');
    safeText(titleWrap, 'div', `${info.year} 年第 ${info.week} 周 · 点任务改时间，拖动可改日期`, 'dida-selected-subtitle');
    makeButton(header, '＋ 添加任务', 'dida-add-button', () => new AddTaskModal(this.app, this.plugin, this.selectedDate).open());
    const tasks = this.plugin.getTasksForDate(localDateString(this.selectedDate));
    const completed = tasks.filter(task => Number(task.status) === 2 || task.completed === true).length;
    const summary = section.createDiv({ cls: 'dida-task-summary' });
    safeText(summary, 'span', `${tasks.length - completed} 项未完成`);
    safeText(summary, 'span', `${completed} 项已完成`);
    const legend = section.createDiv({ cls: 'dida-task-legend' });
    safeText(legend, 'span', '● 清单颜色');
    safeText(legend, 'span', '● 灰色表示已完成');

    const list = section.createDiv({ cls: 'dida-task-list' });
    if (!tasks.length) {
      safeText(list, 'div', '这一天还没有任务\n点击「添加任务」开始安排', 'dida-empty-state');
    } else {
      tasks.sort((a, b) => String(a.startDate || a.dueDate || '').localeCompare(String(b.startDate || b.dueDate || '')));
      for (const task of tasks) this.renderTaskRow(list, task);
    }
  }

  renderTaskRow(parent, task) {
    const done = Number(task.status) === 2 || task.completed === true;
    const row = parent.createDiv({ cls: `dida-task-row ${done ? 'is-complete' : ''}` });
    const projectColor = sanitizeProjectColor(task.projectColor || this.plugin.getProjectColor(task.projectId));
    if (projectColor && !done) row.style.setProperty('--dida-project-color', projectColor);
    row.setAttribute('aria-label', '拖动任务可调整日期');
    this.attachTaskDragSource(row, task);
    const check = makeButton(row, done ? '✓' : '', `dida-task-check ${done ? 'is-checked' : ''}`, event => {
      event?.stopPropagation?.();
      void this.markTaskDone(task);
    }, done ? '已完成' : '完成任务');
    const body = row.createDiv({ cls: 'dida-task-main' });
    safeText(body, 'div', task.title || '未命名任务', 'dida-task-title');
    const descText = String(task.desc ?? task.content ?? '').trim();
    if (descText) {
      const firstLine = descText.split('\n').map(line => line.trim()).find(Boolean) || '';
      safeText(body, 'div', firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine, 'dida-task-desc');
    }
    const meta = body.createDiv({ cls: 'dida-task-meta' });
    const projectDot = meta.createSpan({ cls: `dida-project-dot ${done ? 'is-complete' : ''}` });
    if (projectColor && !done) projectDot.style.backgroundColor = projectColor;
    const timeValue = task.startDate || task.dueDate;
    let timeLabel = '全天';
    if (timeValue && !task.isAllDay) {
      const parsed = new Date(timeValue);
      if (!Number.isNaN(parsed.getTime())) timeLabel = parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    safeText(meta, 'span', `${timeLabel} · ${task.projectName || '滴答清单'}`);
    const repeatText = formatRepeatRule(task.repeatFlag);
    if (repeatText) safeText(meta, 'span', `↻ ${repeatText}`, 'dida-task-repeat');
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

}

class TaskScheduleModal extends Modal {
  constructor(app, plugin, selectedDate, options = {}) {
    super(app);
    this.plugin = plugin;
    this.selectedDate = dateOnly(selectedDate || new Date());
    this.task = options.task || null;
    this.range = options.range || null;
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
        const projects = (this.plugin.settings.cachedProjects || []).filter(project => String(project.kind || '').toUpperCase() !== 'NOTE' && String(project.viewMode || '').toLowerCase() !== 'note');
        if (!projects.length) dropdown.addOption('', '请先连接并读取任务清单');
        for (const project of projects) dropdown.addOption(project.id, project.name || project.id);
        if (projects.length) dropdown.setValue(projects[0].id);
      });
    }
    new Setting(contentEl).setName('优先级').addDropdown(dropdown => {
      this.priorityInput = dropdown;
      dropdown.addOption('0', '普通').addOption('5', '高').addOption('3', '中').addOption('1', '低');
      dropdown.setValue(String(this.task?.priority ?? 0));
    });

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

    new Setting(contentEl).setName('关联笔记（可选）').setDesc('只建立关联，不复制或修改笔记正文。').addDropdown(dropdown => {
      this.noteInput = dropdown;
      dropdown.addOption('', '暂不关联');
      for (const file of this.app.vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path))) dropdown.addOption(file.path, file.path);
      const current = this.plugin.settings.taskNoteLinks?.[this.task?.id]?.path || '';
      dropdown.setValue(current);
    });

    const buttons = contentEl.createDiv({ cls: 'dida-modal-buttons' });
    makeButton(buttons, '取消', 'dida-button-muted', () => this.close());
    makeButton(buttons, this.task ? '保存时间' : '创建任务', 'dida-button-primary', () => this.submit());
  }

  resolveLinkedNotePath() {
    // Prefer the dropdown's current value so a just-chosen link works before saving.
    const fromDropdown = this.noteInput?.getValue();
    if (fromDropdown) return fromDropdown;
    return this.plugin.settings.taskNoteLinks?.[this.task?.id]?.path || '';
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
    if (this.descHint) this.descHint.setText(text || '');
  }

  async refreshDescBaseline() {
    const path = this.resolveLinkedNotePath();
    if (!path || !this.descInput) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      this.setDescHint(`关联笔记不存在：${path}`);
      return;
    }
    const link = this.plugin.settings.taskNoteLinks?.[this.task.id] || {};
    const baseline = link.descHash || '';
    let block = null;
    try {
      block = this.extractDescBlock(await this.app.vault.read(file));
    } catch (_) {
      this.setDescHint('暂时无法读取关联笔记。');
      return;
    }
    if (block === null) {
      this.setDescHint('笔记中还没有描述区块；保存任务或点「描述 → 笔记」即可创建。');
      return;
    }
    const descNow = this.descInput.getValue();
    if (baseline && hashText(block) !== baseline && hashText(descNow) === baseline) {
      // The note block moved ahead while the saved description is unchanged:
      // show the newest content right away, matching what the note displays.
      this.descInput.setValue(block);
      this.setDescHint('已从笔记载入较新的描述；点「保存时间」写回滴答。');
      return;
    }
    if (!baseline) this.setDescHint('尚未建立同步基线：点「⇄ 与笔记同步」自动判断方向。');
    else this.setDescHint('');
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
        await this.plugin.updateTaskSchedule(this.task, { ...schedule, title, priority: Number(this.priorityInput?.getValue() || 0), desc, content: desc });
      } else {
        const title = this.titleInput?.getValue().trim();
        const projectId = this.projectInput?.getValue();
        if (!title) return new Notice('请填写任务名称。');
        if (!projectId) return new Notice('请先连接滴答清单并读取清单。');
        const created = await this.plugin.api.createTask({
          title, projectId, ...schedule, priority: Number(this.priorityInput?.getValue() || 0),
          desc: this.descInput?.getValue() ?? '',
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
        const cached = { ...schedule, ...resolved, projectId, projectName: resolved.projectName || project?.name || '', _source: 'dida' };
        const index = this.plugin.settings.cachedTasks.findIndex(task => task.id === cached.id);
        if (index >= 0) this.plugin.settings.cachedTasks[index] = cached;
        else this.plugin.settings.cachedTasks.push(cached);
        const notePath = this.noteInput?.getValue();
        const newDesc = this.descInput?.getValue() ?? '';
        if (notePath) {
          const file = this.app.vault.getAbstractFileByPath(notePath);
          this.plugin.settings.taskNoteLinks[cached.id] = { path: notePath, title: notePath.split('/').pop(), descHash: hashText(newDesc) };
          if (newDesc && file instanceof TFile) {
            try { await this.writeDescBlock(file, newDesc); } catch (_) { /* the task itself is saved; mirroring can be retried later */ }
          }
        }
        await this.plugin.saveSettings();
        this.plugin.refreshViews();
        new Notice('任务已创建。');
      }
      if (this.task) {
        const notePath = this.noteInput?.getValue();
        if (notePath) {
          const file = this.app.vault.getAbstractFileByPath(notePath);
          this.plugin.settings.taskNoteLinks[this.task.id] = { path: notePath, title: file instanceof TFile ? file.basename : notePath.split('/').pop() };
        } else {
          delete this.plugin.settings.taskNoteLinks[this.task.id];
        }
        await this.plugin.saveSettings();
        await this.mirrorDescAfterSave(this.descInput?.getValue() ?? '');
        this.plugin.refreshViews();
      }
      this.close();
    } catch (error) {
      new Notice(`${this.task ? '修改任务时间' : '创建任务'}失败：${error.message}`);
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
          await this.plugin.saveData(this.plugin.settings);
        }));

    new Setting(containerEl)
      .setName('测试连接并读取清单')
      .setDesc('验证 API 口令，并读取清单列表。')
      .addButton(button => button.setButtonText('测试连接').setCta().onClick(async () => {
        button.setDisabled(true);
        button.setButtonText('正在连接…');
        try {
          const projects = await this.plugin.api.getProjects();
          this.plugin.settings.cachedProjects = projects;
          await this.plugin.saveData(this.plugin.settings);
          new Notice(`连接成功，读取到 ${projects.length} 个清单。`);
        } catch (error) {
          new Notice(`连接失败：${error.message}`);
        } finally {
          button.setDisabled(false);
          button.setButtonText('测试连接');
        }
      }));

    containerEl.createEl('h3', { text: '周报' });
    new Setting(containerEl)
      .setName('周报保存目录')
      .setDesc('相对于当前 Vault 的路径。')
      .addText(text => text.setPlaceholder('工作管理/周报').setValue(this.plugin.settings.weeklyFolder).onChange(async value => {
        this.plugin.settings.weeklyFolder = value.trim();
        await this.plugin.saveData(this.plugin.settings);
      }));
    new Setting(containerEl)
      .setName('命名模板')
      .setDesc('支持 {weekYear}、{weekNo}、{suffix}。例如：{weekYear}W{weekNo}-{suffix}')
      .addText(text => text.setValue(this.plugin.settings.weeklyNameTemplate).onChange(async value => {
        this.plugin.settings.weeklyNameTemplate = value || DEFAULT_SETTINGS.weeklyNameTemplate;
        await this.plugin.saveData(this.plugin.settings);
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
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.api = new DidaApiClient(this);
    this.viewRefreshers = new Set();
    await this.migrateLegacyTokenSecret();

    this.registerView(VIEW_TYPE, leaf => new DidaCalendarView(leaf, this));
    this.addSettingTab(new DidaSettingTab(this.app, this));
    this.addRibbonIcon('check-circle', '打开滴答日历', () => { void this.activateCalendarView(); });

    this.addCommand({ id: 'open-dida-calendar', name: '打开滴答日历', callback: () => { void this.activateCalendarView(); } });
    this.addCommand({ id: 'sync-dida-tasks', name: '同步滴答任务', callback: () => { void this.refreshFromRemote(true); } });
    this.addCommand({ id: 'add-dida-task', name: '添加滴答任务', callback: () => { new AddTaskModal(this.app, this, dateOnly(new Date())).open(); } });
    this.addCommand({ id: 'sync-dida-notes', name: '同步滴答 NOTE 与 Obsidian', callback: () => { this.syncNotesNow(true).catch(error => new Notice(`NOTE 同步失败：${error.message}`)); } });
    this.addCommand({ id: 'upload-current-dida-note', name: '上传当前笔记为滴答 NOTE', callback: () => { this.uploadCurrentNoteAsDidaNote().catch(error => new Notice(`上传失败：${error.message}`)); } });

    this.setupNoteSyncAutomation();
    if (this.api.getToken()) this.refreshFromRemote(false).catch(() => {});
  }

  setupNoteSyncAutomation() {
    // Quick paths for NOTE sync: a status-bar click, an optional startup sync
    // and an optional interval. The command stays available for hotkeys.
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
    if (!this.settings.noteSyncProjectId) return;
    if (this.settings.noteAutoSyncOnStartup !== false) {
      this.syncNotesNow(false).catch(error => new Notice(`NOTE 自动同步失败：${error.message}`));
    }
    const minutes = Math.max(0, Math.floor(Number(this.settings.noteAutoSyncMinutes) || 0));
    if (minutes > 0) {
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
    this.viewRefreshers.clear();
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

  async saveSettings() {
    await this.saveData(this.settings);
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

  getTasksForDate(dateKey) {
    return (this.settings.cachedTasks || []).filter(task => taskIncludesDate(task, dateKey));
  }

  getProjectColor(projectId) {
    const project = (this.settings.cachedProjects || []).find(item => item && item.id === projectId);
    return sanitizeProjectColor(project?.color);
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
    try {
      const projects = await this.api.getProjects();
      const tasks = await this.api.loadAllTasks(projects);
      this.settings.cachedProjects = projects;
      this.settings.cachedTasks = tasks;
      this.settings.lastSuccessfulSync = new Date().toISOString();
      await this.saveSettings();
      this.refreshViews();
      if (showNotice) new Notice(`同步完成：${projects.length} 个清单，${tasks.length} 个任务。`);
    } catch (error) {
      // loadAllTasks only returns after every visible project succeeded, so the
      // previous cache stays untouched on partial failures.
      this.refreshViews();
      if (showNotice) new Notice(`同步失败：${error.message}`);
      else throw error;
    }
  }

  async updateTaskSchedule(task, changes) {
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
    const index = this.settings.cachedTasks.findIndex(item => item.id === task.id);
    if (index >= 0) this.settings.cachedTasks[index] = merged;
    else this.settings.cachedTasks.push(merged);
    await this.saveSettings();
    this.refreshViews();
    new Notice('任务已更新。');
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
    this.refreshViews();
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
  DidaApiClient,
};

module.exports = DidaObsidianPlugin;
