'use strict';

const TOKEN_KEY = 'timesheet.token.v1';

// Ensure all fetch calls include Authorization header when token exists.
// This provides a safe client-side insertion point so the api() wrapper doesn't need to manage header string directly.
(function () {
  if (typeof window === 'undefined' || !window.fetch) return;
  const _fetch = window.fetch.bind(window);
  window.fetch = function (input, init = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    init = init || {};
    init.headers = init.headers || {};
    try {
      if (token) init.headers['authorization'] = `Bearer ${token}`;
    } catch (e) {
      // ignore
    }
    return _fetch(input, init);
  };
})();

const $ = (sel) => document.querySelector(sel);

const els = {
  form: $('#entry-form'),
  formHeading: $('#form-heading'),
  date: $('#entry-date'),
  entryTaskInput: $('#entry-task-input'),
  entryTaskSuggestions: $('#entry-task-suggestions'),
  description: $('#description'),
  descriptionSuggestions: $('#description-suggestions'),
  hoursPart: $('#hours-part'),
  minutesPart: $('#minutes-part'),
  saveBtn: $('#save-entry'),
  cancelEditBtn: $('#cancel-edit'),
  formError: $('#form-error'),
  taskForm: $('#task-form'),
  newTaskNameInput: $('#new-task-name-input'),
  taskAddBtn: $('#task-add-btn'),
  taskList: $('#task-list'),
  entryList: $('#entry-list'),
  entriesCount: $('#entries-count'),
  totalHours: $('#total-hours'),
  csvMonthFilter: $('#csv-month-filter'),
  downloadCsv: $('#download-csv'),
  banner: $('#banner'),
  logoutBtn: $('#logout-btn'),
  loginOverlay: $('#login-overlay'),
  loginForm: $('#login-form'),
  loginPassword: $('#login-password'),
  loginSubmitBtn: $('#login-submit-btn'),
  loginError: $('#login-error'),
  appContent: $('#app-content'),
  themeToggle: $('#theme-toggle'),
  viewListBtn: $('#view-list-btn'),
  viewCalendarBtn: $('#view-calendar-btn'),
  calendarView: $('#calendar-view'),
  calPrev: $('#cal-prev'),
  calNext: $('#cal-next'),
  calToday: $('#cal-today'),
  calMonthLabel: $('#cal-month-label'),
  calendarGrid: $('#calendar-grid'),
};

const THEME_KEY = 'timesheet.theme.v1';
const VIEW_KEY = 'timesheet.view.v1';
const CAL_COLOR_COUNT = 8;

let tasks = [];
let entries = [];
let promptTasks = [];
let promptUnits = [];
let promptNames = [];
let bannerTimer;
let editingEntryId = null;
let calendarCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

/* ---------- API ---------- */

async function api(path, options = {}) {
  const headers = {
    'content-type': 'application/json',
  };

  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    headers,
    ...options,
  });

  if (res.status === 401 && path !== '/api/login') {
    // Session expired or invalid token (on routes other than login itself)
    localStorage.removeItem(TOKEN_KEY);
    showLoginOverlay();
    throw new Error('Session expired. Please log in again.');
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }

  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (HTTP ${res.status})`);
  }

  return data;
}

async function loadEntries() {
  const data = await api('/api/entries');
  entries = data.entries;
}

async function loadTasks() {
  tasks = (await api('/api/tasks')).tasks;
}

async function loadPrompts() {
  const [taskData, unitData, nameData] = await Promise.all([
    api('/api/prompts?type=task'),
    api('/api/prompts?type=unit'),
    api('/api/prompts?type=name'),
  ]);
  promptTasks = taskData.prompts;
  promptUnits = unitData.prompts;
  promptNames = nameData.prompts;
  populatePromptSelect('prompt-task-input', promptTasks, 'a purpose');
  populatePromptSelect('prompt-unit-input', promptUnits, 'a unit');
  populatePromptSelect('prompt-name-input', promptNames, 'a name');
}

function populatePromptSelect(id, values, placeholder) {
  const select = document.getElementById(id);
  const selected = select.value;
  select.textContent = '';

  const emptyOption = el('option');
  emptyOption.value = '';
  emptyOption.textContent = `Select ${placeholder}…`;
  select.appendChild(emptyOption);

  for (const value of values) {
    const option = el('option');
    option.value = value;
    option.textContent = value;
    select.appendChild(option);
  }

  if (values.includes(selected)) select.value = selected;
}

async function addPrompt(type, value) {
  await api('/api/prompts', { method: 'POST', body: JSON.stringify({ type, value }) });
  await loadPrompts();
}

async function removePrompt(type, value) {
  await api(`/api/prompts?type=${encodeURIComponent(type)}&value=${encodeURIComponent(value)}`, { method: 'DELETE' });
  if (type === 'task') promptTasks = promptTasks.filter((p) => p !== value);
  else if (type === 'unit') promptUnits = promptUnits.filter((p) => p !== value);
  else if (type === 'name') promptNames = promptNames.filter((p) => p !== value);
  if (type === 'task') populatePromptSelect('prompt-task-input', promptTasks, 'a purpose');
  else if (type === 'unit') populatePromptSelect('prompt-unit-input', promptUnits, 'a unit');
  else if (type === 'name') populatePromptSelect('prompt-name-input', promptNames, 'a name');
}

async function handlePromptAdd(type, selectId, inputId, label) {
  const input = document.getElementById(inputId);
  const value = input.value.trim();
  if (!value) return;

  try {
    await addPrompt(type, value);
    document.getElementById(selectId).value = value;
    input.value = '';
    showBanner(`${label} option added`);
  } catch (err) {
    showBanner(`Couldn't add prompt: ${err.message}`);
  }
}

async function saveEntry(entry) {
  const data = await api('/api/entries', { method: 'POST', body: JSON.stringify(entry) });
  entries.push(data.entry);
}

async function updateEntry(id, fields) {
  await api(`/api/entries/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(fields) });
  const idx = entries.findIndex((e) => e.id === id);
  if (idx !== -1) entries[idx] = { ...entries[idx], ...fields };
}

async function deleteEntry(id) {
  await api(`/api/entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
  entries = entries.filter((e) => e.id !== id);
}

async function addTask(name) {
  await api('/api/tasks', { method: 'POST', body: JSON.stringify({ name }) });
  tasks = (await api('/api/tasks')).tasks;
}

async function removeTask(name) {
  await api(`/api/tasks?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
  tasks = tasks.filter((t) => t !== name);
}

function showBanner(message) {
  els.banner.textContent = message;
  els.banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    els.banner.hidden = true;
  }, 8000);
}

/* ---------- Authentication UI ---------- */

function showLoginOverlay() {
  els.loginOverlay.hidden = false;
  els.appContent.style.opacity = '0.15';
  els.appContent.style.pointerEvents = 'none';
  els.logoutBtn.classList.add('hidden');
  els.loginPassword.value = '';
  els.loginPassword.focus();
}

function hideLoginOverlay() {
  els.loginOverlay.hidden = true;
  els.appContent.style.opacity = '';
  els.appContent.style.pointerEvents = '';
  els.logoutBtn.classList.remove('hidden');
  els.loginError.hidden = true;
}

async function handleLogin(ev) {
  ev.preventDefault();
  els.loginError.hidden = true;
  const password = els.loginPassword.value;
  if (!password) return;

  els.loginSubmitBtn.disabled = true;
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });

    localStorage.setItem(TOKEN_KEY, data.token);
    hideLoginOverlay();
    await loadAppData();
  } catch (err) {
    els.loginError.textContent = err.message;
    els.loginError.hidden = false;
    els.loginPassword.focus();
  } finally {
    els.loginSubmitBtn.disabled = false;
  }
}

function handleLogout() {
  localStorage.removeItem(TOKEN_KEY);
  entries = [];
  tasks = [];
  cancelEdit();
  renderTasks();
  renderEntries();
  showLoginOverlay();
}

/* ---------- Dates ---------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toISODate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function todayISO() {
  return toISODate(new Date());
}

function formatDateLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const label = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return iso === todayISO() ? `Today · ${label}` : label;
}

/* ---------- Small DOM helpers ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDuration(hoursDecimal) {
  const totalMinutes = Math.round(hoursDecimal * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, '0')}m`;
}

function setDurationInputs(hoursDecimal) {
  const totalMinutes = Math.round(hoursDecimal * 60);
  els.hoursPart.value = Math.floor(totalMinutes / 60);
  els.minutesPart.value = totalMinutes % 60;
}

function clearDurationInputs() {
  els.hoursPart.value = '';
  els.minutesPart.value = '';
}

function getDurationHours() {
  const hRaw = els.hoursPart.value.trim();
  const mRaw = els.minutesPart.value.trim();
  const h = hRaw === '' ? 0 : Number(hRaw);
  const m = mRaw === '' ? 0 : Number(mRaw);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || m < 0 || m > 59) return NaN;
  const total = h + m / 60;
  if (total <= 0) return NaN; // reject zero-duration entries
  return total;
}

function showError(msg) {
  els.formError.textContent = msg;
  els.formError.hidden = false;
}

function clearError() {
  els.formError.textContent = '';
  els.formError.hidden = true;
}

/* ---------- Configured tasks ---------- */

function renderTasks() {
  els.taskList.textContent = '';
  if (!tasks.length) {
    els.taskList.appendChild(
      el('li', 'empty-note', 'No configured tasks yet. Add one above, or pick “New task…” when logging an entry.')
    );
    return;
  }
  for (const name of tasks) {
    const chip = el('li', 'task-chip');
    chip.appendChild(el('span', null, name));
    const remove = el('button', 'btn-icon task-remove', '×');
    remove.type = 'button';
    remove.title = `Remove task "${name}"`;
    remove.setAttribute('aria-label', `Remove task ${name}`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await removeTask(name);
        renderTasks();
      } catch (err) {
        showBanner(`Couldn't remove task: ${err.message}`);
      } finally {
        remove.disabled = false;
      }
    });
    chip.appendChild(remove);
    els.taskList.appendChild(chip);
  }
}

async function handleTaskAdd(ev) {
  ev.preventDefault();
  const name = els.newTaskNameInput.value.trim();
  if (!name) return;
  els.taskAddBtn.disabled = true;
  try {
    await addTask(name);
    els.newTaskNameInput.value = '';
    renderTasks();
  } catch (err) {
    showBanner(`Couldn't add task: ${err.message}`);
  } finally {
    els.taskAddBtn.disabled = false;
  }
}

/* ---------- Entries ---------- */

function sortedEntries() {
  return [...entries].sort((a, b) =>
    a.date === b.date ? b.createdAt.localeCompare(a.createdAt) : a.date < b.date ? 1 : -1
  );
}

function renderEntries() {
  els.entryList.textContent = '';
  els.entriesCount.textContent = String(entries.length);

  const total = entries.reduce((sum, e) => sum + e.hours, 0);
  els.totalHours.textContent = entries.length ? `${formatDuration(total)} total` : '';
  els.downloadCsv.disabled = !entries.length;
  renderCsvMonthOptions();

  if (!entries.length) {
    els.entryList.appendChild(el('p', 'empty-note', 'No entries yet. Log your first one above — it will appear here.'));
    renderCalendar();
    return;
  }

  const groups = new Map();
  for (const e of sortedEntries()) {
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }

  for (const [date, items] of groups) {
    const day = el('div', 'day');
    const head = el('div', 'day-head');
    head.appendChild(el('h3', null, formatDateLabel(date)));
    head.appendChild(el('span', 'day-total', formatDuration(items.reduce((s, e) => s + e.hours, 0))));
    day.appendChild(head);
    for (const item of items) day.appendChild(entryRow(item));
    els.entryList.appendChild(day);
  }

  renderCalendar();
}

function renderCsvMonthOptions() {
  const selected = els.csvMonthFilter.value || 'all';
  const months = [...new Set(entries.map((entry) => entry.date.slice(0, 7)))].sort().reverse();
  els.csvMonthFilter.textContent = '';

  const allMonths = el('option');
  allMonths.value = 'all';
  allMonths.textContent = 'All months';
  els.csvMonthFilter.appendChild(allMonths);

  for (const month of months) {
    const option = el('option');
    option.value = month;
    option.textContent = new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });
    els.csvMonthFilter.appendChild(option);
  }

  els.csvMonthFilter.value = selected === 'all' || months.includes(selected) ? selected : 'all';
}

function entryRow(item) {
  const row = el('div', 'entry');
  row.appendChild(el('span', 'entry-task', item.task));
  row.appendChild(el('span', 'entry-hours', formatDuration(item.hours)));

  const edit = el('button', 'btn-icon entry-edit', '✎');
  edit.type = 'button';
  edit.title = 'Edit entry';
  edit.setAttribute('aria-label', `Edit ${item.task} entry on ${item.date}`);
  edit.addEventListener('click', () => startEdit(item));
  row.appendChild(edit);

  const remove = el('button', 'btn-icon entry-remove', '×');
  remove.type = 'button';
  remove.title = 'Delete entry';
  remove.setAttribute('aria-label', `Delete ${item.task} entry on ${item.date}`);
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    try {
      await deleteEntry(item.id);
      if (editingEntryId === item.id) cancelEdit();
      renderEntries();
    } catch (err) {
      showBanner(`Couldn't delete entry: ${err.message}`);
    } finally {
      remove.disabled = false;
    }
  });
  row.appendChild(remove);

  row.appendChild(el('span', 'entry-desc', item.description || '—'));
  return row;
}

async function handleSave(ev) {
  ev.preventDefault();
  clearError();

  const date = els.date.value;
  if (!date) return showError('Please pick a date.');

  const task = els.entryTaskInput.value.trim();
  if (!task) return showError('Enter or select a task.');

  const hours = getDurationHours();
  if (!Number.isFinite(hours) || hours <= 0) return showError('Enter how much time you worked (hours and/or minutes).');
  if (hours > 24) return showError("A single entry can't be more than 24 hours.");

  const description = els.description.value.trim();

  els.saveBtn.disabled = true;
  try {
    if (!tasks.some((t) => t.toLowerCase() === task.toLowerCase())) {
      try {
        await addTask(task); // make it a configured task for next time
      } catch {
        /* non-fatal: the entry itself still gets saved */
      }
    }

    if (editingEntryId) {
      await updateEntry(editingEntryId, { date, task, description, hours });
      finishEdit();
    } else {
      const id =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `e-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      await saveEntry({ id, date, task, description, hours, createdAt: new Date().toISOString() });
    }

    renderTasks();
    renderEntries();
    resetEntryForm();
    els.entryTaskInput.focus();
  } catch (err) {
    showError(`Couldn't save entry: ${err.message}`);
  } finally {
    els.saveBtn.disabled = false;
  }
}

function startEdit(item) {
  editingEntryId = item.id;
  els.date.value = item.date;
  els.entryTaskInput.value = item.task;
  els.description.value = item.description || '';
  setDurationInputs(item.hours);
  els.saveBtn.textContent = 'Update entry';
  els.cancelEditBtn.classList.remove('hidden');
  if (els.formHeading) els.formHeading.textContent = 'Edit entry';
  clearError();
  els.form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  els.entryTaskInput.focus();
}

function finishEdit() {
  editingEntryId = null;
  els.saveBtn.textContent = 'Save entry';
  els.cancelEditBtn.classList.add('hidden');
  if (els.formHeading) els.formHeading.textContent = 'New entry';
}

function cancelEdit() {
  resetEntryForm();
}

function resetEntryForm() {
  finishEdit();
  els.date.value = todayISO();
  els.entryTaskInput.value = '';
  els.description.value = '';
  clearDurationInputs();
  document.getElementById('prompt-task-input').value = '';
  document.getElementById('prompt-unit-input').value = '';
  document.getElementById('prompt-name-input').value = '';
  document.getElementById('prompt-task-new-input').value = '';
  document.getElementById('prompt-unit-new-input').value = '';
  document.getElementById('prompt-name-new-input').value = '';
  clearError();
}

/* ---------- Calendar view ---------- */

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function taskColorClass(task) {
  return `cal-color-${hashString(task.toLowerCase()) % CAL_COLOR_COUNT}`;
}

function setView(view) {
  const isCalendar = view === 'calendar';
  els.entryList.classList.toggle('hidden', isCalendar);
  els.calendarView.classList.toggle('hidden', !isCalendar);
  els.viewListBtn.classList.toggle('active', !isCalendar);
  els.viewCalendarBtn.classList.toggle('active', isCalendar);
  els.viewListBtn.setAttribute('aria-selected', String(!isCalendar));
  els.viewCalendarBtn.setAttribute('aria-selected', String(isCalendar));
  localStorage.setItem(VIEW_KEY, view);
  if (isCalendar) renderCalendar();
}

function changeCalendarMonth(delta) {
  calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + delta, 1);
  renderCalendar();
}

function goToCurrentMonth() {
  const now = new Date();
  calendarCursor = new Date(now.getFullYear(), now.getMonth(), 1);
  renderCalendar();
}

function renderCalendar() {
  if (!els.calendarGrid) return;

  const year = calendarCursor.getFullYear();
  const month = calendarCursor.getMonth();

  els.calMonthLabel.textContent = calendarCursor.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const entriesByDate = new Map();
  for (const e of entries) {
    if (!entriesByDate.has(e.date)) entriesByDate.set(e.date, []);
    entriesByDate.get(e.date).push(e);
  }

  // Monday-first grid: figure out how many leading cells from the previous month we need.
  const firstOfMonth = new Date(year, month, 1);
  const firstWeekdayMonBased = (firstOfMonth.getDay() + 6) % 7;

  const gridStart = new Date(year, month, 1 - firstWeekdayMonBased);

  els.calendarGrid.textContent = '';

  const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  for (const name of weekdayNames) {
    els.calendarGrid.appendChild(el('div', 'calendar-weekday', name));
  }

  const totalCells = 42;
  const todayIso = todayISO();

  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const iso = toISODate(cellDate);
    const inCurrentMonth = cellDate.getMonth() === month;

    const cellClasses = ['calendar-cell'];
    if (!inCurrentMonth) cellClasses.push('other-month');
    if (iso === todayIso) cellClasses.push('today');
    const cell = el('div', cellClasses.join(' '));

    const head = el('div', 'calendar-cell-head');
    head.appendChild(el('span', 'calendar-day-number', String(cellDate.getDate())));

    const dayEntries = entriesByDate.get(iso) || [];
    if (dayEntries.length) {
      const dayTotal = dayEntries.reduce((sum, e) => sum + e.hours, 0);
      head.appendChild(el('span', 'calendar-day-total', formatDuration(dayTotal)));
    }
    cell.appendChild(head);

    if (dayEntries.length) {
      const list = el('div', 'calendar-entries');
      const maxVisible = 3;
      dayEntries.slice(0, maxVisible).forEach((entry) => {
        const chip = el('button', `calendar-entry ${taskColorClass(entry.task)}`, entry.task);
        chip.type = 'button';
        chip.title = `${entry.task} — ${formatDuration(entry.hours)}${entry.description ? '\n' + entry.description : ''}`;
        chip.addEventListener('click', () => {
          setView('list');
          startEdit(entry);
        });
        list.appendChild(chip);
      });
      if (dayEntries.length > maxVisible) {
        const more = el('button', 'calendar-more', `+${dayEntries.length - maxVisible} more`);
        more.type = 'button';
        more.addEventListener('click', () => {
          setView('list');
        });
        list.appendChild(more);
      }
      cell.appendChild(list);
    }

    els.calendarGrid.appendChild(cell);
  }
}

/* ---------- Downloads ---------- */

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createXlsx(rows) {
  const encoder = new TextEncoder();
  const files = [
    {
      name: '[Content_Types].xml',
      content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Timesheet" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'xl/styles.xml',
      content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
        '<font><sz val="12"/><name val="Arial"/><family val="2"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        '</styleSheet>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: (() => {
        const columnName = (index) => String.fromCharCode(65 + index);
        const sheetRows = rows.map((row, rowIndex) => {
          const cells = row.map((value, columnIndex) => {
            const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
            if (columnIndex === 3 && rowIndex > 0 && Number.isFinite(Number(value))) {
              return `<c r="${reference}" s="1"><v>${Number(value)}</v></c>`;
            }
            return `<c r="${reference}" s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
          }).join('');
          return `<row r="${rowIndex + 1}">${cells}</row>`;
        }).join('');
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<cols><col min="1" max="1" width="14" customWidth="1"/>' +
          '<col min="2" max="2" width="25" customWidth="1"/>' +
          '<col min="3" max="3" width="50" customWidth="1"/>' +
          '<col min="4" max="4" width="12" customWidth="1"/></cols>' +
          `<sheetData>${sheetRows}</sheetData></worksheet>`;
      })(),
    },
  ];

  const write16 = (view, offset, value) => view.setUint16(offset, value, true);
  const write32 = (view, offset, value) => view.setUint32(offset, value, true);
  const chunks = [];
  const centralDirectory = [];
  let offset = 0;
  const dosDate = (1 << 5) | 1;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.content);
    const checksum = crc32(data);
    const localHeader = new Uint8Array(30 + name.length);
    const localView = new DataView(localHeader.buffer);
    write32(localView, 0, 0x04034b50);
    write16(localView, 4, 20);
    write16(localView, 6, 0);
    write16(localView, 8, 0);
    write16(localView, 10, 0);
    write16(localView, 12, dosDate);
    write32(localView, 14, checksum);
    write32(localView, 18, data.length);
    write32(localView, 22, data.length);
    write16(localView, 26, name.length);
    write16(localView, 28, 0);
    localHeader.set(name, 30);
    chunks.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + name.length);
    const centralView = new DataView(centralHeader.buffer);
    write32(centralView, 0, 0x02014b50);
    write16(centralView, 4, 20);
    write16(centralView, 6, 20);
    write16(centralView, 8, 0);
    write16(centralView, 10, 0);
    write16(centralView, 12, 0);
    write16(centralView, 14, dosDate);
    write32(centralView, 16, checksum);
    write32(centralView, 20, data.length);
    write32(centralView, 24, data.length);
    write16(centralView, 28, name.length);
    write16(centralView, 30, 0);
    write16(centralView, 32, 0);
    write16(centralView, 34, 0);
    write16(centralView, 36, 0);
    write32(centralView, 38, 0);
    write32(centralView, 42, offset);
    centralHeader.set(name, 46);
    centralDirectory.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralDirectory.reduce((size, header) => size + header.length, 0);
  const endRecord = new Uint8Array(22);
  const endView = new DataView(endRecord.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, files.length);
  write16(endView, 10, files.length);
  write32(endView, 12, centralSize);
  write32(endView, 16, offset);
  write16(endView, 20, 0);

  return new Blob([...chunks, ...centralDirectory, endRecord], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function exportXlsx() {
  const selectedMonth = els.csvMonthFilter.value || 'all';
  const selectedEntries = sortedEntries().filter(
    (entry) => selectedMonth === 'all' || entry.date.slice(0, 7) === selectedMonth
  );
  if (!selectedEntries.length) {
    showBanner(selectedMonth === 'all' ? 'No entries to export.' : 'No entries for the selected month.');
    return;
  }

  const rows = [['Date', 'Task', 'Works Attended', 'Hours']];
  for (const e of selectedEntries) rows.push([e.date, e.task, e.description, e.hours]);
  const filenameMonth = selectedMonth === 'all' ? 'all-months' : selectedMonth;
  const blob = createXlsx(rows);
  const url = URL.createObjectURL(blob);
  const link = el('a');
  link.href = url;
  link.download = `timesheet-${filenameMonth}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}


/* ---------- App Loader ---------- */

async function loadAppData() {
  try {
    await loadEntries();
  } catch (err) {
    showBanner(`Couldn't load entries: ${err.message}`);
  }
  try {
    await loadTasks();
  } catch (err) {
    showBanner(`Couldn't load tasks: ${err.message}`);
  }
  try {
    await loadPrompts();
  } catch (err) {
    showBanner(`Couldn't load prompts: ${err.message}`);
  }

  renderTasks();
  renderEntries();
}

/* ---------- Autocomplete ---------- */

function highlightMatch(label, query) {
  const q = query.trim();
  if (!q) return document.createTextNode(label);
  const idx = label.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return document.createTextNode(label);

  const frag = document.createDocumentFragment();
  const before = label.slice(0, idx);
  const match = label.slice(idx, idx + q.length);
  const after = label.slice(idx + q.length);
  if (before) frag.appendChild(document.createTextNode(before));
  frag.appendChild(el('mark', null, match));
  if (after) frag.appendChild(document.createTextNode(after));
  return frag;
}

function createAutocomplete({ input, list, getSuggestions }) {
  let items = [];
  let activeIndex = -1;

  function render() {
    list.textContent = '';
    if (!items.length) {
      list.classList.add('hidden');
      activeIndex = -1;
      return;
    }
    items.forEach((item, i) => {
      const li = el('li', 'autocomplete-item' + (i === activeIndex ? ' active' : ''));
      li.appendChild(highlightMatch(item.label, input.value));
      if (item.meta) li.appendChild(el('span', 'ac-meta', item.meta));
      li.addEventListener('mousedown', (ev) => {
        ev.preventDefault(); // keep focus on the input so blur doesn't fire first
        select(item.value);
      });
      list.appendChild(li);
    });
    list.classList.remove('hidden');
  }

  function select(value) {
    input.value = value;
    close();
    input.dispatchEvent(new Event('change'));
    input.focus();
  }

  function close() {
    items = [];
    activeIndex = -1;
    list.textContent = '';
    list.classList.add('hidden');
  }

  function update() {
    items = getSuggestions(input.value).slice(0, 8);
    activeIndex = items.length ? 0 : -1;
    render();
  }

  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  input.addEventListener('keydown', (ev) => {
    if (list.classList.contains('hidden') || !items.length) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      render();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      render();
    } else if (ev.key === 'Enter') {
      if (activeIndex >= 0) {
        ev.preventDefault();
        select(items[activeIndex].value);
      }
    } else if (ev.key === 'Escape') {
      close();
    }
  });
  input.addEventListener('blur', close);

  return { close };
}

function getTaskSuggestions(query) {
  const q = query.trim().toLowerCase();
  const matches = q ? tasks.filter((t) => t.toLowerCase().includes(q)) : tasks.slice();
  return matches
    .filter((t) => t.toLowerCase() !== q)
    .map((t) => ({ value: t, label: t }));
}

function getDescriptionSuggestions(query) {
  const q = query.trim().toLowerCase();
  const currentTask = els.entryTaskInput.value.trim().toLowerCase();

  const sameTask = new Map();
  const otherTask = new Map();
  for (const e of entries) {
    if (!e.description) continue;
    const bucket = currentTask && e.task.toLowerCase() === currentTask ? sameTask : otherTask;
    bucket.set(e.description, (bucket.get(e.description) || 0) + 1);
  }

  const rank = (map) =>
    [...map.entries()]
      .filter(([desc]) => !q || desc.toLowerCase().includes(q))
      .sort((a, b) => b[1] - a[1])
      .map(([desc]) => desc);

  const seen = new Set();
  const suggestions = [];
  for (const desc of [...rank(sameTask), ...rank(otherTask)]) {
    if (seen.has(desc) || desc.toLowerCase() === q) continue;
    seen.add(desc);
    suggestions.push({ value: desc, label: desc, meta: currentTask && sameTask.has(desc) ? 'Used for this task' : 'Previously used' });
  }
  return suggestions;
}

// Compose a natural sentence from Task (entry task), Purpose, Unit and Name fragments.
function composeSentence(entryTask, purposeFrag, unitFrag, nameFrag) {
  const task = entryTask && entryTask.trim() ? entryTask.trim() : '';
  let rest = purposeFrag && purposeFrag.trim() ? purposeFrag.trim() : '';

  if (unitFrag && unitFrag.trim()) {
    rest = rest ? `${rest} at ${unitFrag.trim()}` : unitFrag.trim();
  }

  if (nameFrag && nameFrag.trim()) {
    rest = rest ? `${rest} with ${nameFrag.trim()}` : nameFrag.trim();
  }

  let sentence = task && rest ? `${task} - ${rest}` : task || rest;
  sentence = sentence.replace(/\s+/g, ' ').trim();
  if (!sentence) return '';
  if (!/[.!?]$/.test(sentence)) sentence += '.';
  return sentence;
}

// Normalize string for comparison: collapse whitespace and strip trailing punctuation.
function _normalizeForCompare(s) {
  return (s || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
}

// Append composed sentence to existing description while preventing duplicates and enforcing length limit.
// Returns the new description string, or null if append would exceed limits (caller should show banner).
function appendToDescription(existingDesc, composedSentence) {
  if (!composedSentence) return existingDesc;
  const existingTrim = (existingDesc || '').replace(/\s+/g, ' ').trim();
  const composedTrim = composedSentence.replace(/\s+/g, ' ').trim();

  if (!existingTrim) {
    // empty -> just insert composed (but ensure length)
    if (composedTrim.length > 2000) return null;
    return composedTrim;
  }

  // Duplicate prevention: if existing already ends with the composed sentence, do nothing
  const normExisting = _normalizeForCompare(existingTrim);
  const normComposed = _normalizeForCompare(composedTrim);
  if (normExisting.endsWith(normComposed)) return existingDesc;

  // Decide separator: always a single space (existing punctuation preserved)
  const space = ' ';
  let result = existingTrim + space + composedTrim;

  if (result.length > 2000) return null;
  return result;
}

/** ---------- Theme Toggle ---------- */

function getPreferredTheme() {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored) return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(THEME_KEY, theme);
}

function handleThemeToggle() {
  const current = document.documentElement.getAttribute('data-theme');
  const isDark = current === 'dark' || (!current && window.matchMedia('(prefers-color-scheme: dark)').matches);
  applyTheme(isDark ? 'light' : 'dark');
}

/* ---------- Init ---------- */

async function init() {
  els.date.value = todayISO();
  els.date.max = todayISO();

  els.form.addEventListener('submit', handleSave);
  els.cancelEditBtn.addEventListener('click', cancelEdit);
  els.taskForm.addEventListener('submit', handleTaskAdd);
  els.downloadCsv.addEventListener('click', exportXlsx);

  // Calendar / list view toggle
  els.viewListBtn.addEventListener('click', () => setView('list'));
  els.viewCalendarBtn.addEventListener('click', () => setView('calendar'));
  els.calPrev.addEventListener('click', () => changeCalendarMonth(-1));
  els.calNext.addEventListener('click', () => changeCalendarMonth(1));
  els.calToday.addEventListener('click', goToCurrentMonth);
  setView(localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list');

  // Intelligent autocomplete for the task and description fields
  createAutocomplete({
    input: els.entryTaskInput,
    list: els.entryTaskSuggestions,
    getSuggestions: getTaskSuggestions,
  });
  createAutocomplete({
    input: els.description,
    list: els.descriptionSuggestions,
    getSuggestions: getDescriptionSuggestions,
  });

  // Add prompt buttons
  document.getElementById('prompt-task-add').addEventListener('click', () =>
    handlePromptAdd('task', 'prompt-task-input', 'prompt-task-new-input', 'Purpose')
  );
  document.getElementById('prompt-unit-add').addEventListener('click', () =>
    handlePromptAdd('unit', 'prompt-unit-input', 'prompt-unit-new-input', 'Unit')
  );
  document.getElementById('prompt-name-add').addEventListener('click', () =>
    handlePromptAdd('name', 'prompt-name-input', 'prompt-name-new-input', 'Name')
  );

  // Apply prompts button: append the composed sentence to the description (never replace)
  document.getElementById('apply-prompts-btn').addEventListener('click', () => {
    const taskVal = (els.entryTaskInput && els.entryTaskInput.value) ? els.entryTaskInput.value : '';
    const purpose = document.getElementById('prompt-task-input').value;
    const unit = document.getElementById('prompt-unit-input').value;
    const name = document.getElementById('prompt-name-input').value;
    const composed = composeSentence(taskVal, purpose, unit, name);
    if (!composed) return;
    const newDesc = appendToDescription(els.description.value, composed);
    if (newDesc === null) {
      showBanner('Description too long to append prompt.');
      return;
    }
    // No-op if append would duplicate
    if (newDesc === els.description.value) return;
    els.description.value = newDesc;
    els.description.focus();
  });

  // Theme toggle listener
  els.themeToggle.addEventListener('click', handleThemeToggle);

  // Authentication listeners
  els.loginForm.addEventListener('submit', handleLogin);
  els.logoutBtn.addEventListener('click', handleLogout);

  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    showLoginOverlay();
  } else {
    hideLoginOverlay();
    await loadAppData();
  }

  // Apply saved theme or system preference
  applyTheme(getPreferredTheme());
}

init();
