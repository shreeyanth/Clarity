/* Clarity - App Logic with Database Integration */

// ===== STATE =====
let currentTaskType = 'daily';
let isLightMode = false;
let notificationsEnabled = true;
let notificationPosition = 'top-right';
let currentProgressYear = new Date().getFullYear();

const state = {
    timer: {
        mode: 'focus',
        durations: { focus: 25 * 60, short: 5 * 60, long: 15 * 60 },
        timeRemaining: 25 * 60,
        isRunning: false,
        interval: null
    },
    activeTaskTimers: new Map() // taskId -> { sessionId, elapsedMs, interval }
};

// ===== HELPER FUNCTIONS =====
function getTodayKey() {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function formatDate(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
        return `${hours}h ${minutes % 60}m`;
    } else if (minutes > 0) {
        return `${minutes}m`;
    } else {
        return `${seconds}s`;
    }
}

// ===== INITIALIZATION =====
document.addEventListener('DOMContentLoaded', async () => {
    updateDate();
    updateTimerDisplay();
    initDragScroll();
    initCalendar();

    // Load settings
    await loadSettings();

    // Load data
    await loadAllData();

    // Setup notification listener
    if (window.notifications) {
        window.notifications.onShow((event, notification) => {
            notificationManager.show(notification);
        });
    }

    // Setup timer tick listener
    if (window.timers) {
        window.timers.onTick((event, data) => {
            updateTaskTimerDisplay(data.taskId, data.elapsedMs);
        });

        window.timers.onComplete((event, data) => {
            handleTimerComplete(data);
        });
    }
});

// ===== SETTINGS =====
async function loadSettings() {
    try {
        const settings = await window.settings.getAll();

        // Apply theme
        isLightMode = settings.light_mode === 'true';
        document.body.classList.toggle('light-mode', isLightMode);
        document.getElementById('theme-toggle').textContent = isLightMode ? 'ON' : 'OFF';

        // Apply notification settings
        notificationsEnabled = settings.notifications_enabled !== 'false';
        document.getElementById('notifications-toggle').textContent = notificationsEnabled ? 'ON' : 'OFF';

        notificationPosition = settings.notification_position || 'top-right';
        document.getElementById('notification-position').value = notificationPosition;
        updateNotificationPosition(notificationPosition);

        const notificationSound = settings.notification_sound === 'true';
        document.getElementById('notification-sound-toggle').textContent = notificationSound ? 'ON' : 'OFF';

        // Apply startup settings
        const startupEnabled = settings.startup_enabled === 'true';
        document.getElementById('startup-toggle').textContent = startupEnabled ? 'ON' : 'OFF';

        const startupMode = settings.startup_mode || 'normal';
        document.getElementById('startup-mode').value = startupMode;
    } catch (e) {
        console.error('Error loading settings:', e);
    }
}

async function toggleTheme() {
    isLightMode = !isLightMode;
    document.body.classList.toggle('light-mode', isLightMode);
    document.getElementById('theme-toggle').textContent = isLightMode ? 'ON' : 'OFF';
    await window.settings.set('light_mode', String(isLightMode));
}

async function toggleNotifications() {
    notificationsEnabled = !notificationsEnabled;
    document.getElementById('notifications-toggle').textContent = notificationsEnabled ? 'ON' : 'OFF';
    await window.settings.set('notifications_enabled', String(notificationsEnabled));
}

async function updateNotificationPosition(position) {
    notificationPosition = position;
    const container = document.getElementById('notification-container');
    container.className = `notification-stack ${position}`;
    await window.settings.set('notification_position', position);
}

async function toggleNotificationSound() {
    const current = await window.settings.get('notification_sound');
    const newValue = current === 'true' ? 'false' : 'true';
    await window.settings.set('notification_sound', newValue);
    document.getElementById('notification-sound-toggle').textContent = newValue === 'true' ? 'ON' : 'OFF';
}

async function toggleStartup() {
    const current = await window.settings.get('startup_enabled');
    const newValue = current === 'true' ? 'false' : 'true';
    await window.settings.set('startup_enabled', newValue);
    document.getElementById('startup-toggle').textContent = newValue === 'true' ? 'ON' : 'OFF';
}

async function updateStartupMode(mode) {
    await window.settings.set('startup_mode', mode);
}

// ===== DATA LOADING =====
async function loadAllData() {
    try {
        await loadTasks();
        await loadHabits();
        updateStats();
        await drawGraph();
    } catch (e) {
        console.error('Error loading data:', e);
    }
}

async function loadTasks() {
    const today = getTodayKey();
    const tasks = await window.tasks.getForDate(today);

    // Render daily tasks
    const dailyContainer = document.getElementById('home-daily-tasks');
    dailyContainer.innerHTML = '';
    tasks.daily.forEach(task => renderDailyTask(task, today));

    // Render deadline tasks
    const deadlineContainer = document.getElementById('home-deadline-tasks');
    deadlineContainer.innerHTML = '';
    tasks.deadline.forEach(task => renderDeadlineTask(task, today));
}

function renderDailyTask(task, date) {
    const tr = document.createElement('tr');
    tr.dataset.taskId = task.id;
    tr.dataset.date = date;

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const daysDisplay = task.activeDays?.length === 7 ? 'Daily' : (task.activeDays || []).map(d => dayNames[d]).join(', ');

    const today = new Date().getDay();
    const isActiveToday = task.activeDays?.includes(today) !== false;

    if (!isActiveToday) {
        tr.classList.add('task-inactive');
    } else {
        tr.onclick = function () { toggleTaskCompletion(task.id, date); };
    }

    if (task.completed) tr.classList.add('completed');

    tr.innerHTML = `
        <td class="checkbox-cell"><div class="checkbox ${task.completed ? 'checked' : ''}"></div></td>
        <td class="task-text">${task.displayName || task.name}</td>
        <td class="date-cell"><span class="badge badge-daily">${daysDisplay}</span></td>
        <td class="delete-cell"><button class="delete-btn" onclick="event.stopPropagation(); deleteTask(${task.id})">✕</button></td>
    `;

    document.getElementById('home-daily-tasks').appendChild(tr);
}

function renderDeadlineTask(task, date) {
    const tr = document.createElement('tr');
    tr.dataset.taskId = task.id;
    tr.dataset.date = date;
    tr.onclick = function () { toggleTaskCompletion(task.id, date); };

    if (task.completed) tr.classList.add('completed');

    const dateStr = task.deadline ? new Date(task.deadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No date';

    tr.innerHTML = `
        <td class="checkbox-cell"><div class="checkbox ${task.completed ? 'checked' : ''}"></div></td>
        <td class="task-text">${task.displayName || task.name}</td>
        <td class="date-cell">${dateStr}</td>
        <td class="delete-cell"><button class="delete-btn" onclick="event.stopPropagation(); deleteTask(${task.id})">✕</button></td>
    `;

    document.getElementById('home-deadline-tasks').appendChild(tr);
}

async function loadHabits() {
    try {
        const habits = await window.habits.getAll();
        const habitsContainer = document.getElementById('habits-grid');
        habitsContainer.innerHTML = '';

        for (const habit of habits) {
            await renderHabit(habit);
        }
    } catch (e) {
        console.error('Error loading habits:', e);
    }
}

async function renderHabit(habit) {
    const card = document.createElement('div');
    card.className = 'habit-card';
    card.dataset.habitId = habit.id;

    // Get streak data
    const streak = await window.habits.getStreak(habit.id);

    // Get recent logs for mini view
    const today = new Date();
    const sevenDaysAgo = new Date(today);
    sevenDaysAgo.setDate(today.getDate() - 6);

    const logs = await window.habits.getLogs(
        habit.id,
        sevenDaysAgo.toISOString().split('T')[0],
        today.toISOString().split('T')[0]
    );

    // Build streak mini view
    let streakHtml = '';
    for (let i = 0; i < 7; i++) {
        const date = new Date(today);
        date.setDate(today.getDate() - (6 - i));
        const dateStr = date.toISOString().split('T')[0];
        const log = logs.find(l => l.date === dateStr);
        const isDone = log && log.completed;
        streakHtml += `<div class="day ${isDone ? 'done' : ''}"></div>`;
    }

    const todayLog = logs.find(l => l.date === today.toISOString().split('T')[0]);
    const completedToday = todayLog && todayLog.completed;

    card.innerHTML = `
        <div class="habit-header">
            <span class="habit-name">${habit.name}</span>
            <div class="checkbox ${completedToday ? 'done' : ''}" onclick="toggleHabit(${habit.id})"></div>
        </div>
        <div class="habit-streak">${streak.current} days</div>
        <div class="streak-mini">${streakHtml}</div>
        <button class="delete-btn" onclick="deleteHabit(${habit.id})">✕</button>
    `;

    document.getElementById('habits-grid').appendChild(card);
}

// ===== NAVIGATION =====
function updateDate() {
    const el = document.getElementById('current-date');
    if (el) {
        const d = new Date();
        el.textContent = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    }
}

function showScreen(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(id)?.classList.add('active');
    document.querySelectorAll('.nav-item').forEach(n => {
        n.classList.toggle('active', n.dataset.screen === id);
    });

    // Load progress page data if switching to it
    if (id === 'progress') {
        renderProgressPage(currentProgressYear);
    }
}

// ===== TASKS =====
async function toggleTaskCompletion(taskId, date) {
    try {
        const instance = await window.tasks.getInstance(taskId, date) || {};
        const newCompleted = !instance.completed;

        await window.tasks.updateInstance(taskId, date, { completed: newCompleted });

        // Update UI
        const row = document.querySelector(`tr[data-task-id="${taskId}"]`);
        if (row) {
            const checkbox = row.querySelector('.checkbox');
            checkbox.classList.toggle('checked', newCompleted);
            row.classList.toggle('completed', newCompleted);
        }

        updateStats();
        await drawGraph();
        renderCalendar();
    } catch (e) {
        console.error('Error toggling task:', e);
    }
}

function updateStats() {
    const dailyTotal = document.querySelectorAll('#home-daily-tasks tr').length;
    const dailyDone = document.querySelectorAll('#home-daily-tasks .checkbox.checked').length;
    document.getElementById('stats-daily').textContent = dailyDone + '/' + dailyTotal;

    const deadlineTotal = document.querySelectorAll('#home-deadline-tasks tr').length;
    const deadlineDone = document.querySelectorAll('#home-deadline-tasks .checkbox.checked').length;
    document.getElementById('stats-deadline').textContent = deadlineDone + '/' + deadlineTotal;

    const total = dailyTotal + deadlineTotal;
    const done = dailyDone + deadlineDone;
    const pct = total ? Math.round((done / total) * 100) : 0;
    document.getElementById('progress-percent').textContent = pct + '%';
    document.getElementById('progress-bar').style.width = pct + '%';
}

function openAddTaskModal(type) {
    currentTaskType = type;
    document.getElementById('modal-task-title').textContent = type === 'daily' ? 'New Daily Task' : 'New Deadline Task';
    document.getElementById('deadline-input-group').style.display = type === 'deadline' ? 'block' : 'none';
    document.getElementById('days-input-group').style.display = type === 'daily' ? 'block' : 'none';
    document.getElementById('new-task-name').value = '';

    document.querySelectorAll('#days-input-group .day-toggle input').forEach(cb => cb.checked = true);

    document.getElementById('add-task-modal').classList.add('active');
    document.getElementById('new-task-name').focus();
}

async function addTask() {
    const input = document.getElementById('new-task-name');
    const name = input.value.trim();
    if (!name) return;

    try {
        const taskData = {
            name: name,
            type: currentTaskType
        };

        if (currentTaskType === 'daily') {
            const selectedDays = [];
            document.querySelectorAll('#days-input-group .day-toggle input:checked').forEach(cb => {
                selectedDays.push(parseInt(cb.value));
            });
            taskData.activeDays = selectedDays;
        } else {
            const deadline = document.getElementById('new-task-deadline').value;
            if (deadline) taskData.deadline = deadline;
        }

        await window.tasks.create(taskData);
        await loadTasks();
        updateStats();

        input.value = '';
        closeModal('add-task-modal');
    } catch (e) {
        console.error('Error adding task:', e);
    }
}

async function deleteTask(taskId) {
    try {
        await window.tasks.delete(taskId);
        await loadTasks();
        updateStats();
    } catch (e) {
        console.error('Error deleting task:', e);
    }
}

// ===== HABITS =====
function openAddHabitModal() {
    document.getElementById('new-habit-name').value = '';
    document.getElementById('add-habit-modal').classList.add('active');
    document.getElementById('new-habit-name').focus();
}

async function addHabit() {
    const name = document.getElementById('new-habit-name').value.trim();
    if (!name) return;

    try {
        await window.habits.create({ name });
        await loadHabits();
        closeModal('add-habit-modal');
    } catch (e) {
        console.error('Error adding habit:', e);
    }
}

async function toggleHabit(habitId) {
    try {
        const today = getTodayKey();
        const card = document.querySelector(`.habit-card[data-habit-id="${habitId}"]`);
        const checkbox = card.querySelector('.checkbox');
        const wasCompleted = checkbox.classList.contains('done');

        await window.habits.logCompletion(habitId, today, !wasCompleted);

        // Reload habit to update streak
        await loadHabits();
    } catch (e) {
        console.error('Error toggling habit:', e);
    }
}

async function deleteHabit(habitId) {
    try {
        await window.habits.delete(habitId);
        await loadHabits();
    } catch (e) {
        console.error('Error deleting habit:', e);
    }
}

// ===== POMODORO TIMER (Focus page) =====
function setTimerMode(mode) {
    state.timer.mode = mode;
    state.timer.timeRemaining = state.timer.durations[mode];
    state.timer.isRunning = false;
    clearInterval(state.timer.interval);

    ['focus', 'short', 'long'].forEach(m => {
        const btn = document.getElementById('mode-' + m);
        if (btn) {
            btn.style.background = m === mode ? 'var(--accent)' : '';
            btn.style.color = m === mode ? 'var(--bg-primary)' : '';
        }
    });

    document.getElementById('focus-label').textContent =
        mode === 'focus' ? 'Focus Session' : mode === 'short' ? 'Short Break' : 'Long Break';
    updateTimerDisplay();
    document.getElementById('timer-btn').textContent = 'Start';
}

function setCustomTime() {
    const hoursInput = document.getElementById('custom-time-hours');
    const minutesInput = document.getElementById('custom-time-minutes');
    const secondsInput = document.getElementById('custom-time-seconds');

    const h = parseInt(hoursInput.value) || 0;
    const m = parseInt(minutesInput.value) || 0;
    const s = parseInt(secondsInput.value) || 0;

    const totalSeconds = (h * 3600) + (m * 60) + s;

    if (totalSeconds < 1) {
        alert('Please enter a valid time (at least 1 second)');
        return;
    }

    ['focus', 'short', 'long'].forEach(mode => {
        const btn = document.getElementById('mode-' + mode);
        if (btn) {
            btn.style.background = '';
            btn.style.color = '';
        }
    });

    state.timer.mode = 'custom';
    state.timer.durations.custom = totalSeconds;
    state.timer.timeRemaining = totalSeconds;
    state.timer.isRunning = false;
    clearInterval(state.timer.interval);

    let label = 'Custom: ';
    if (h > 0) label += h + 'h ';
    if (m > 0 || h > 0) label += m + 'm ';
    label += s + 's';

    document.getElementById('focus-label').textContent = label;
    updateTimerDisplay();
    document.getElementById('timer-btn').textContent = 'Start';
}

function toggleTimer() {
    state.timer.isRunning ? pauseTimer() : startTimer();
}

function startTimer() {
    state.timer.isRunning = true;
    document.getElementById('timer-btn').textContent = 'Pause';
    state.timer.interval = setInterval(() => {
        if (state.timer.timeRemaining > 0) {
            state.timer.timeRemaining--;
            updateTimerDisplay();
        } else {
            pauseTimer();
            setTimerMode(state.timer.mode === 'focus' ? 'short' : 'focus');
        }
    }, 1000);
}

function pauseTimer() {
    state.timer.isRunning = false;
    clearInterval(state.timer.interval);
    document.getElementById('timer-btn').textContent = 'Start';
}

function resetTimer() {
    pauseTimer();
    state.timer.timeRemaining = state.timer.durations[state.timer.mode];
    updateTimerDisplay();
}

function updateTimerDisplay() {
    const m = Math.floor(state.timer.timeRemaining / 60);
    const s = state.timer.timeRemaining % 60;
    document.getElementById('focus-timer').textContent =
        m.toString().padStart(2, '0') + ':' + s.toString().padStart(2, '0');
}

// ===== TASK TIMERS =====
function updateTaskTimerDisplay(taskId, elapsedMs) {
    // This would be called by timer tick events
    // Update any timer displays in the UI for this task
}

function handleTimerComplete(data) {
    // Remove from active timers
    state.activeTaskTimers.delete(data.taskId);

    // Update UI to show timer completed
    console.log('Timer completed for task:', data.taskId, 'Duration:', data.totalDuration);
}

// ===== PROGRESS PAGE =====
async function renderProgressPage(year) {
    currentProgressYear = year;
    document.getElementById('progress-year').textContent = year;

    try {
        const yearData = await window.progress.getYearly(year);
        const container = document.getElementById('progress-calendar');
        container.innerHTML = '';

        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
            'July', 'August', 'September', 'October', 'November', 'December'];

        for (let month = 0; month < 12; month++) {
            const row = document.createElement('div');
            row.className = 'progress-month-row';

            // Month label
            const label = document.createElement('div');
            label.className = 'month-label';
            label.textContent = monthNames[month].substring(0, 3).toUpperCase();
            row.appendChild(label);

            // Day cells
            const daysInMonth = getDaysInMonth(year, month);
            for (let day = 1; day <= daysInMonth; day++) {
                const dateStr = formatDate(year, month, day);
                const dayData = yearData.find(d => d.date === dateStr);

                const cell = document.createElement('div');
                cell.className = 'progress-day-cell';
                cell.textContent = day;

                if (dayData && dayData.completion_percentage > 0) {
                    cell.classList.add('has-data');
                    cell.style.opacity = 0.3 + (dayData.completion_percentage / 100) * 0.7;
                }

                cell.onclick = () => showDayDetail(year, month, day);
                row.appendChild(cell);
            }

            container.appendChild(row);
        }

        // Render monthly consistency graph
        renderMonthlyConsistencyGraph(yearData);
    } catch (e) {
        console.error('Error rendering progress page:', e);
    }
}

function getDaysInMonth(year, month) {
    if (month === 1) { // February
        return isLeapYear(year) ? 29 : 28;
    }
    return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
}

function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
}

function prevProgressYear() {
    renderProgressPage(currentProgressYear - 1);
}

function nextProgressYear() {
    renderProgressPage(currentProgressYear + 1);
}

async function showDayDetail(year, month, day) {
    const dateStr = formatDate(year, month, day);

    try {
        const dailyData = await window.progress.getDaily(dateStr);

        document.getElementById('detail-date').textContent =
            new Date(year, month, day).toLocaleDateString('en-US', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric'
            });

        const content = document.getElementById('detail-content');
        content.innerHTML = `
            <div style="padding: 16px;">
                <h3 style="font-size: 14px; margin-bottom: 12px; color: var(--text-secondary);">Completion</h3>
                <div style="font-size: 32px; font-weight: 700; margin-bottom: 24px;">${dailyData.completion_percentage}%</div>
                
                <h3 style="font-size: 14px; margin-bottom: 8px; color: var(--text-secondary);">Tasks</h3>
                <div style="margin-bottom: 16px;">
                    ${dailyData.completed_tasks} of ${dailyData.total_tasks} completed
                </div>
                
                <h3 style="font-size: 14px; margin-bottom: 8px; color: var(--text-secondary);">Habits</h3>
                <div style="margin-bottom: 16px;">
                    ${dailyData.completed_habits} of ${dailyData.total_habits} completed
                </div>
                
                <h3 style="font-size: 14px; margin-bottom: 8px; color: var(--text-secondary);">Timer Sessions</h3>
                <div>
                    ${formatDuration(dailyData.timer_duration_ms || 0)}
                </div>
            </div>
        `;

        const modal = document.getElementById('progress-detail-modal');
        modal.classList.add('active', 'zoom-in');
        setTimeout(() => modal.classList.remove('zoom-in'), 300);
    } catch (e) {
        console.error('Error showing day detail:', e);
    }
}

function renderMonthlyConsistencyGraph(yearData) {
    const canvas = document.getElementById('monthly-consistency-graph');
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const pad = 40;

    ctx.fillStyle = '#1A1A1A';
    ctx.fillRect(0, 0, w, h);

    // Group by month
    const monthlyData = [];
    for (let month = 0; month < 12; month++) {
        const monthData = yearData.filter(d => {
            const date = new Date(d.date);
            return date.getMonth() === month;
        });
        const avgPercentage = monthData.length > 0
            ? monthData.reduce((sum, d) => sum + d.completion_percentage, 0) / monthData.length
            : 0;
        monthlyData.push(avgPercentage);
    }

    const max = Math.max(100, ...monthlyData);
    const barW = (w - pad * 2) / 12 * 0.6;
    const gap = (w - pad * 2) / 12;

    // Bars
    monthlyData.forEach((percent, i) => {
        const x = pad + gap * i + (gap - barW) / 2;
        const bh = (percent / max) * (h - pad * 2);
        ctx.fillStyle = '#444';
        ctx.fillRect(x, h - pad - bh, barW, bh);

        ctx.fillStyle = '#555';
        ctx.font = '10px Inter';
        ctx.textAlign = 'center';
        const monthName = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'][i];
        ctx.fillText(monthName, x + barW / 2, h - 8);
    });

    // Line
    ctx.beginPath();
    ctx.strokeStyle = '#AAA';
    ctx.lineWidth = 2;
    monthlyData.forEach((percent, i) => {
        const x = pad + gap * i + gap / 2;
        const y = h - pad - (percent / max) * (h - pad * 2);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
}

// ===== GRAPH =====
async function drawGraph() {
    const canvas = document.getElementById('activity-graph');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const pad = 25;

    const dayNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    const today = new Date();
    const data = [];

    // Fetch last 7 days of data from the database
    for (let i = 6; i >= 0; i--) {
        const date = new Date(today);
        date.setDate(today.getDate() - i);
        const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        const dayIndex = date.getDay();

        let completedTasks = 0;
        try {
            if (window.progress && window.progress.getDaily) {
                const dailyData = await window.progress.getDaily(dateKey);
                completedTasks = dailyData?.completed_tasks || 0;
            }
        } catch (e) {
            // Fallback: for today, use DOM count
            if (i === 0) {
                completedTasks = document.querySelectorAll('#home-daily-tasks .checkbox.checked, #home-deadline-tasks .checkbox.checked').length;
            }
        }

        // For today, also check DOM count in case DB hasn't been updated yet
        if (i === 0) {
            const domCount = document.querySelectorAll('#home-daily-tasks .checkbox.checked, #home-deadline-tasks .checkbox.checked').length;
            completedTasks = Math.max(completedTasks, domCount);
        }

        data.push({
            day: dayNames[dayIndex],
            tasks: completedTasks
        });
    }

    ctx.fillStyle = '#1A1A1A';
    ctx.fillRect(0, 0, w, h);

    const max = Math.max(1, ...data.map(d => d.tasks));
    const barW = (w - pad * 2) / data.length * 0.6;
    const gap = (w - pad * 2) / data.length;

    data.forEach((d, i) => {
        const x = pad + gap * i + (gap - barW) / 2;
        const bh = (d.tasks / max) * (h - pad * 2);
        ctx.fillStyle = i === 6 ? '#888' : '#444';
        ctx.fillRect(x, h - pad - bh, barW, bh);

        ctx.fillStyle = i === 6 ? '#AAA' : '#555';
        ctx.font = '10px Inter';
        ctx.textAlign = 'center';
        ctx.fillText(d.day, x + barW / 2, h - 8);
    });

    ctx.beginPath();
    ctx.strokeStyle = '#AAA';
    ctx.lineWidth = 2;
    data.forEach((d, i) => {
        const x = pad + gap * i + gap / 2;
        const y = h - pad - (d.tasks / max) * (h - pad * 2);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();

    data.forEach((d, i) => {
        const x = pad + gap * i + gap / 2;
        const y = h - pad - (d.tasks / max) * (h - pad * 2);
        ctx.beginPath();
        ctx.fillStyle = i === 6 ? '#FFF' : '#AAA';
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
    });
}

// ===== NOTIFICATIONS =====
class NotificationManager {
    constructor() {
        this.container = document.getElementById('notification-container');
    }

    show(notification) {
        if (!notificationsEnabled) return;

        const notifEl = this.createNotificationElement(notification);
        this.container.appendChild(notifEl);

        setTimeout(() => this.dismiss(notifEl), 5000);
    }

    createNotificationElement(notif) {
        const el = document.createElement('div');
        el.className = 'notification notification-' + notif.type;
        el.innerHTML = `
            <div class="notification-title">${notif.title}</div>
            <div class="notification-message">${notif.message || ''}</div>
            <button class="notification-close" onclick="dismissNotification(this)">✕</button>
        `;
        return el;
    }

    dismiss(element) {
        element.classList.add('notification-exit');
        setTimeout(() => element.remove(), 300);
    }
}

const notificationManager = new NotificationManager();

function dismissNotification(btn) {
    const notification = btn.closest('.notification');
    if (notification) {
        notificationManager.dismiss(notification);
    }
}

// ===== MODALS =====
function closeModal(id) {
    document.getElementById(id).classList.remove('active');
}

document.addEventListener('click', e => {
    if (e.target.classList.contains('modal-overlay')) {
        e.target.classList.remove('active');
    }
});

document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay.active').forEach(m => m.classList.remove('active'));
    }
});

document.addEventListener('keypress', e => {
    if (e.key === 'Enter') {
        if (e.target.id === 'new-task-name') addTask();
        if (e.target.id === 'new-habit-name') addHabit();
    }
});

// ===== CALENDAR =====
let calendarYear = new Date().getFullYear();
let calendarMonth = new Date().getMonth();

function initCalendar() {
    updateLiveClock();
    setInterval(updateLiveClock, 1000);
    renderCalendar();
}

function updateLiveClock() {
    const el = document.getElementById('live-clock');
    if (el) {
        const now = new Date();
        el.textContent = now.toLocaleTimeString('en-US', { hour12: true, hour: 'numeric', minute: '2-digit', second: '2-digit' });
    }
}

function getProgressColor(progress) {
    const val = Math.round(26 + (progress / 100) * (255 - 26));
    const hex = val.toString(16).padStart(2, '0');
    return `#${hex}${hex}${hex}`;
}

function getTextColor(progress) {
    return progress > 50 ? '#0A0A0A' : '#888888';
}

async function renderCalendar() {
    const grid = document.getElementById('calendar-grid');
    if (!grid) return;

    const monthLabel = document.getElementById('calendar-month');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    monthLabel.textContent = monthNames[calendarMonth] + ' ' + calendarYear;

    const firstDay = new Date(calendarYear, calendarMonth, 1).getDay();
    const daysInMonth = new Date(calendarYear, calendarMonth + 1, 0).getDate();
    const today = new Date();

    let html = '';

    const dayNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    dayNames.forEach(d => {
        html += `<div class="day-header">${d}</div>`;
    });

    for (let i = 0; i < firstDay; i++) {
        html += `<div class="day-cell" style="background: transparent;"></div>`;
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const date = new Date(calendarYear, calendarMonth, d);
        const dateKey = formatDate(calendarYear, calendarMonth, d);

        if (date.toDateString() === today.toDateString()) {
            html += `<div class="day-cell today">${d}</div>`;
        } else if (date < today) {
            try {
                const progress = await window.progress.getDaily(dateKey);
                const percentage = progress?.completion_percentage || 0;
                const bgColor = getProgressColor(percentage);
                const textColor = getTextColor(percentage);
                html += `<div class="day-cell" style="background: ${bgColor}; color: ${textColor};">${d}</div>`;
            } catch (e) {
                html += `<div class="day-cell">${d}</div>`;
            }
        } else {
            html += `<div class="day-cell future">${d}</div>`;
        }
    }

    grid.innerHTML = html;
}

function prevMonth() {
    calendarMonth--;
    if (calendarMonth < 0) {
        calendarMonth = 11;
        calendarYear--;
    }
    renderCalendar();
}

function nextMonth() {
    calendarMonth++;
    if (calendarMonth > 11) {
        calendarMonth = 0;
        calendarYear++;
    }
    renderCalendar();
}

// ===== FOCUS LOCK =====
let focusLockInterval = null;
let focusLockTimeRemaining = 0;

async function refreshWindowList() {
    const grid = document.getElementById('window-picker-grid');
    if (!grid) return;

    grid.innerHTML = `
        <div class="window-picker-item none-selected" onclick="selectAllowedWindow(this, '')" data-window="">
            <div class="window-picker-thumb none-thumb">
                <span style="font-size: 24px;">🚫</span>
            </div>
            <div class="window-picker-name">Block All</div>
        </div>
    `;

    if (window.focusMode && window.focusMode.getWindows) {
        const windows = await window.focusMode.getWindows();
        windows.forEach(win => {
            if (win.name.toLowerCase().includes('html.html') ||
                win.name.toLowerCase().includes('clarity') ||
                win.name === '') return;

            const item = document.createElement('div');
            item.className = 'window-picker-item';
            item.dataset.window = win.name;
            item.onclick = function () { selectAllowedWindow(this, win.name); };

            const displayName = win.name.length > 18 ? win.name.substring(0, 18) + '...' : win.name;

            item.innerHTML = `
                <div class="window-picker-thumb">
                    <img src="${win.thumbnail}" alt="${displayName}">
                </div>
                <div class="window-picker-name">${displayName}</div>
            `;
            grid.appendChild(item);
        });
    }
}

function selectAllowedWindow(element, windowName) {
    document.querySelectorAll('.window-picker-item').forEach(item => {
        item.classList.remove('selected', 'none-selected');
    });

    if (windowName === '') {
        element.classList.add('none-selected');
    } else {
        element.classList.add('selected');
    }

    document.getElementById('allowed-window-select').value = windowName;
}

function showFocusWarning1() {
    document.getElementById('focus-warning-1').classList.add('active');
}

function showFocusWarning2() {
    closeModal('focus-warning-1');
    const duration = state.timer.durations[state.timer.mode] || state.timer.timeRemaining;
    const m = Math.floor(duration / 60);
    const s = duration % 60;
    document.getElementById('lock-duration-display').textContent =
        m.toString().padStart(2, '0') + ':' + s.toString().padStart(2, '0');
    document.getElementById('focus-warning-2').classList.add('active');
}

function startFocusLock() {
    closeModal('focus-warning-2');

    focusLockTimeRemaining = state.timer.durations[state.timer.mode] || state.timer.timeRemaining;

    const overlay = document.getElementById('focus-lock-overlay');
    overlay.style.display = 'flex';

    updateLockTimerDisplay();
    focusLockInterval = setInterval(() => {
        if (focusLockTimeRemaining > 0) {
            focusLockTimeRemaining--;
            updateLockTimerDisplay();
        } else {
            endFocusLock();
        }
    }, 1000);

    if (window.focusMode && window.focusMode.startLock) {
        const allowedWindow = document.getElementById('allowed-window-select')?.value || '';
        window.focusMode.startLock(allowedWindow);
    }
}

function updateLockTimerDisplay() {
    const m = Math.floor(focusLockTimeRemaining / 60);
    const s = focusLockTimeRemaining % 60;
    document.getElementById('lock-timer-display').textContent =
        m.toString().padStart(2, '0') + ':' + s.toString().padStart(2, '0');
}

function endFocusLock() {
    if (focusLockInterval) {
        clearInterval(focusLockInterval);
        focusLockInterval = null;
    }

    document.getElementById('focus-lock-overlay').style.display = 'none';

    if (window.focusMode && window.focusMode.endLock) {
        window.focusMode.endLock();
    }

    document.getElementById('focus-complete-popup').style.display = 'flex';
}

function closeFocusComplete() {
    document.getElementById('focus-complete-popup').style.display = 'none';
}

if (window.focusMode) {
    window.focusMode.onLockStarted(() => {
        console.log('Focus lock started');
    });

    window.focusMode.onLockEnded(() => {
        console.log('Focus lock ended');
    });
}

// ===== DRAG SCROLL =====
function initDragScroll() {
    const scrollables = document.querySelectorAll('.main-content, .right-panel, .sidebar, .habits-grid, .data-table');

    scrollables.forEach(el => {
        el.classList.add('drag-scroll');

        let isDown = false;
        let startY;
        let scrollTop;

        el.addEventListener('mousedown', (e) => {
            if (e.target.closest('button, input, a, .checkbox, .nav-item')) return;

            isDown = true;
            el.classList.add('dragging');
            startY = e.pageY - el.offsetTop;
            scrollTop = el.scrollTop;
        });

        el.addEventListener('mouseleave', () => {
            isDown = false;
            el.classList.remove('dragging');
        });

        el.addEventListener('mouseup', () => {
            isDown = false;
            el.classList.remove('dragging');
        });

        el.addEventListener('mousemove', (e) => {
            if (!isDown) return;
            e.preventDefault();
            const y = e.pageY - el.offsetTop;
            const walk = (y - startY) * 1.5;
            el.scrollTop = scrollTop - walk;
        });
    });
}
