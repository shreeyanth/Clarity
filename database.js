const createDatabase = require('./database-adapter');
const path = require('path');
const fs = require('fs');

class ClarityDatabase {
    constructor(userDataPath) {
        this.dbPath = path.join(userDataPath, 'clarity.db');
        this.db = null;
    }

    async initialize() {
        const isFirstRun = !fs.existsSync(this.dbPath);
        this.db = await createDatabase(this.dbPath);

        if (isFirstRun) {
            this.createSchema();
        }

        this.runMigrations();
    }

    createSchema() {
        const schema = `
            -- Tasks table (definitions)
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL CHECK(type IN ('daily', 'deadline')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                active_days TEXT,
                deadline DATE,
                is_deleted BOOLEAN DEFAULT 0
            );

            -- Task instances (for day-specific data)
            CREATE TABLE IF NOT EXISTS task_instances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id INTEGER NOT NULL,
                date DATE NOT NULL,
                custom_name TEXT,
                completed BOOLEAN DEFAULT 0,
                completed_at DATETIME,
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
                UNIQUE(task_id, date)
            );

            -- Habits
            CREATE TABLE IF NOT EXISTS habits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                is_deleted BOOLEAN DEFAULT 0
            );

            -- Habit completion logs
            CREATE TABLE IF NOT EXISTS habit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                habit_id INTEGER NOT NULL,
                date DATE NOT NULL,
                completed BOOLEAN DEFAULT 1,
                logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (habit_id) REFERENCES habits(id) ON DELETE CASCADE,
                UNIQUE(habit_id, date)
            );

            -- Timer sessions
            CREATE TABLE IF NOT EXISTS timer_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id INTEGER,
                start_time DATETIME NOT NULL,
                end_time DATETIME,
                pause_time DATETIME,
                total_duration_ms INTEGER DEFAULT 0,
                elapsed_ms INTEGER DEFAULT 0,
                status TEXT DEFAULT 'active' CHECK(status IN ('active', 'paused', 'completed', 'interrupted')),
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
            );

            -- Notifications log
            CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL CHECK(type IN ('task_reminder', 'deadline_alert', 'habit_reminder', 'timer_complete')),
                title TEXT NOT NULL,
                message TEXT,
                related_entity_id INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                dismissed BOOLEAN DEFAULT 0,
                dismissed_at DATETIME
            );

            -- Settings
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            -- Daily progress aggregation
            CREATE TABLE IF NOT EXISTS daily_progress (
                date DATE PRIMARY KEY,
                total_tasks INTEGER DEFAULT 0,
                completed_tasks INTEGER DEFAULT 0,
                total_habits INTEGER DEFAULT 0,
                completed_habits INTEGER DEFAULT 0,
                timer_duration_ms INTEGER DEFAULT 0,
                completion_percentage INTEGER DEFAULT 0
            );

            -- Schema version tracking
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            -- Focus lock sessions
            CREATE TABLE IF NOT EXISTS focus_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                start_timestamp INTEGER NOT NULL,
                end_timestamp INTEGER,
                duration_seconds INTEGER,
                interrupted BOOLEAN DEFAULT 0,
                forced_exit BOOLEAN DEFAULT 0,
                password_attempts INTEGER DEFAULT 0,
                created_at INTEGER DEFAULT (strftime('%s', 'now'))
            );

            -- Focus lock exit attempts log
            CREATE TABLE IF NOT EXISTS focus_exit_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER,
                timestamp INTEGER NOT NULL,
                success BOOLEAN NOT NULL,
                FOREIGN KEY (session_id) REFERENCES focus_sessions(id)
            );

            -- Indexes for performance
            CREATE INDEX IF NOT EXISTS idx_task_instances_date ON task_instances(date);
            CREATE INDEX IF NOT EXISTS idx_task_instances_task_id ON task_instances(task_id);
            CREATE INDEX IF NOT EXISTS idx_habit_logs_date ON habit_logs(date);
            CREATE INDEX IF NOT EXISTS idx_habit_logs_habit_id ON habit_logs(habit_id);
            CREATE INDEX IF NOT EXISTS idx_timer_sessions_task_id ON timer_sessions(task_id);
            CREATE INDEX IF NOT EXISTS idx_timer_sessions_status ON timer_sessions(status);
            CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at);
            CREATE INDEX IF NOT EXISTS idx_daily_progress_date ON daily_progress(date);
            CREATE INDEX IF NOT EXISTS idx_focus_sessions_start ON focus_sessions(start_timestamp);
        `;

        this.db.exec(schema);
        this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(1);
    }

    runMigrations() {
        const currentVersion = this.getCurrentSchemaVersion();
        // Future migrations will go here
    }

    getCurrentSchemaVersion() {
        try {
            const result = this.db.prepare('SELECT MAX(version) as version FROM schema_version').get();
            return result?.version || 0;
        } catch (e) {
            return 0;
        }
    }

    // ===== TASK OPERATIONS =====

    createTask(taskData) {
        const stmt = this.db.prepare(`
            INSERT INTO tasks (name, type, active_days, deadline)
            VALUES (?, ?, ?, ?)
        `);
        const result = stmt.run(
            taskData.name,
            taskData.type,
            taskData.activeDays ? JSON.stringify(taskData.activeDays) : null,
            taskData.deadline || null
        );
        return { id: result.lastInsertRowid, ...taskData };
    }

    getAllTasks(includeDeleted = false) {
        const query = includeDeleted
            ? 'SELECT * FROM tasks'
            : 'SELECT * FROM tasks WHERE is_deleted = 0';
        const tasks = this.db.prepare(query).all();
        return tasks.map(task => ({
            ...task,
            activeDays: task.active_days ? JSON.parse(task.active_days) : null
        }));
    }

    updateTask(taskId, updates) {
        const fields = [];
        const values = [];

        if (updates.name !== undefined) {
            fields.push('name = ?');
            values.push(updates.name);
        }
        if (updates.activeDays !== undefined) {
            fields.push('active_days = ?');
            values.push(JSON.stringify(updates.activeDays));
        }
        if (updates.deadline !== undefined) {
            fields.push('deadline = ?');
            values.push(updates.deadline);
        }

        if (fields.length === 0) return;

        values.push(taskId);
        const stmt = this.db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`);
        stmt.run(...values);
    }

    deleteTask(taskId) {
        this.db.prepare('UPDATE tasks SET is_deleted = 1 WHERE id = ?').run(taskId);
    }

    // Task Instances
    getTaskInstance(taskId, date) {
        return this.db.prepare(`
            SELECT * FROM task_instances 
            WHERE task_id = ? AND date = ?
        `).get(taskId, date);
    }

    createOrUpdateTaskInstance(taskId, date, data) {
        const existing = this.getTaskInstance(taskId, date);

        if (existing) {
            const updates = [];
            const values = [];

            if (data.customName !== undefined) {
                updates.push('custom_name = ?');
                values.push(data.customName);
            }
            if (data.completed !== undefined) {
                updates.push('completed = ?');
                values.push(data.completed ? 1 : 0);
                if (data.completed) {
                    updates.push('completed_at = CURRENT_TIMESTAMP');
                }
            }

            if (updates.length > 0) {
                values.push(taskId, date);
                this.db.prepare(`
                    UPDATE task_instances 
                    SET ${updates.join(', ')}
                    WHERE task_id = ? AND date = ?
                `).run(...values);
            }
        } else {
            this.db.prepare(`
                INSERT INTO task_instances (task_id, date, custom_name, completed, completed_at)
                VALUES (?, ?, ?, ?, ?)
            `).run(
                taskId,
                date,
                data.customName || null,
                data.completed ? 1 : 0,
                data.completed ? new Date().toISOString() : null
            );
        }
    }

    getTasksForDate(date) {
        const dayOfWeek = new Date(date).getDay();

        // Get all active daily tasks for this day
        const dailyTasks = this.db.prepare(`
            SELECT t.*, ti.custom_name, ti.completed, ti.completed_at
            FROM tasks t
            LEFT JOIN task_instances ti ON t.id = ti.task_id AND ti.date = ?
            WHERE t.type = 'daily' AND t.is_deleted = 0
        `).all(date);

        // Filter by active days
        const activeDailyTasks = dailyTasks.filter(task => {
            if (!task.active_days) return true;
            const activeDays = JSON.parse(task.active_days);
            return activeDays.includes(dayOfWeek);
        });

        // Get deadline tasks
        const deadlineTasks = this.db.prepare(`
            SELECT t.*, ti.custom_name, ti.completed, ti.completed_at
            FROM tasks t
            LEFT JOIN task_instances ti ON t.id = ti.task_id AND ti.date = ?
            WHERE t.type = 'deadline' AND t.is_deleted = 0
        `).all(date);

        return {
            daily: activeDailyTasks.map(t => ({
                ...t,
                activeDays: t.active_days ? JSON.parse(t.active_days) : null,
                displayName: t.custom_name || t.name
            })),
            deadline: deadlineTasks.map(t => ({
                ...t,
                displayName: t.custom_name || t.name
            }))
        };
    }

    // ===== HABIT OPERATIONS =====

    createHabit(habitData) {
        const stmt = this.db.prepare('INSERT INTO habits (name) VALUES (?)');
        const result = stmt.run(habitData.name);
        return { id: result.lastInsertRowid, ...habitData };
    }

    getAllHabits(includeDeleted = false) {
        const query = includeDeleted
            ? 'SELECT * FROM habits'
            : 'SELECT * FROM habits WHERE is_deleted = 0';
        return this.db.prepare(query).all();
    }

    deleteHabit(habitId) {
        this.db.prepare('UPDATE habits SET is_deleted = 1 WHERE id = ?').run(habitId);
    }

    logHabitCompletion(habitId, date, completed = true) {
        const stmt = this.db.prepare(`
            INSERT INTO habit_logs (habit_id, date, completed)
            VALUES (?, ?, ?)
            ON CONFLICT(habit_id, date) DO UPDATE SET completed = ?
        `);
        stmt.run(habitId, date, completed ? 1 : 0, completed ? 1 : 0);
    }

    getHabitLogs(habitId, startDate, endDate) {
        return this.db.prepare(`
            SELECT * FROM habit_logs
            WHERE habit_id = ? AND date BETWEEN ? AND ?
            ORDER BY date DESC
        `).all(habitId, startDate, endDate);
    }

    getHabitStreak(habitId) {
        const logs = this.db.prepare(`
            SELECT date, completed FROM habit_logs
            WHERE habit_id = ? AND completed = 1
            ORDER BY date DESC
            LIMIT 365
        `).all(habitId);

        if (logs.length === 0) return { current: 0, longest: 0 };

        let currentStreak = 0;
        let longestStreak = 0;
        let tempStreak = 0;
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        for (let i = 0; i < logs.length; i++) {
            const logDate = new Date(logs[i].date);
            logDate.setHours(0, 0, 0, 0);

            if (i === 0) {
                const daysDiff = Math.floor((today - logDate) / (1000 * 60 * 60 * 24));
                if (daysDiff <= 1) {
                    currentStreak = 1;
                    tempStreak = 1;
                }
            } else {
                const prevDate = new Date(logs[i - 1].date);
                prevDate.setHours(0, 0, 0, 0);
                const daysDiff = Math.floor((prevDate - logDate) / (1000 * 60 * 60 * 24));

                if (daysDiff === 1) {
                    tempStreak++;
                    if (currentStreak > 0) currentStreak++;
                } else {
                    longestStreak = Math.max(longestStreak, tempStreak);
                    tempStreak = 1;
                }
            }
        }

        longestStreak = Math.max(longestStreak, tempStreak, currentStreak);

        return { current: currentStreak, longest: longestStreak };
    }

    // ===== TIMER OPERATIONS =====

    startTimerSession(taskId) {
        const stmt = this.db.prepare(`
            INSERT INTO timer_sessions (task_id, start_time, status)
            VALUES (?, CURRENT_TIMESTAMP, 'active')
        `);
        const result = stmt.run(taskId || null);
        return this.db.prepare('SELECT * FROM timer_sessions WHERE id = ?').get(result.lastInsertRowid);
    }

    pauseTimerSession(sessionId, elapsedMs) {
        this.db.prepare(`
            UPDATE timer_sessions
            SET status = 'paused', pause_time = CURRENT_TIMESTAMP, elapsed_ms = ?
            WHERE id = ?
        `).run(elapsedMs, sessionId);
    }

    resumeTimerSession(sessionId) {
        this.db.prepare(`
            UPDATE timer_sessions
            SET status = 'active', pause_time = NULL
            WHERE id = ?
        `).run(sessionId);
    }

    completeTimerSession(sessionId, totalDurationMs) {
        this.db.prepare(`
            UPDATE timer_sessions
            SET status = 'completed', end_time = CURRENT_TIMESTAMP, total_duration_ms = ?
            WHERE id = ?
        `).run(totalDurationMs, sessionId);
    }

    interruptTimerSession(sessionId, elapsedMs) {
        this.db.prepare(`
            UPDATE timer_sessions
            SET status = 'interrupted', end_time = CURRENT_TIMESTAMP, elapsed_ms = ?
            WHERE id = ?
        `).run(elapsedMs, sessionId);
    }

    getActiveTimerSessions() {
        return this.db.prepare(`
            SELECT * FROM timer_sessions
            WHERE status IN ('active', 'paused')
        `).all();
    }

    getTimerSessionsForTask(taskId) {
        return this.db.prepare(`
            SELECT * FROM timer_sessions
            WHERE task_id = ?
            ORDER BY start_time DESC
        `).all(taskId);
    }

    getTotalTimerDurationForDate(date) {
        const result = this.db.prepare(`
            SELECT SUM(total_duration_ms) as total
            FROM timer_sessions
            WHERE DATE(start_time) = ? AND status = 'completed'
        `).get(date);
        return result?.total || 0;
    }

    // ===== NOTIFICATION OPERATIONS =====

    logNotification(notificationData) {
        const stmt = this.db.prepare(`
            INSERT INTO notifications (type, title, message, related_entity_id)
            VALUES (?, ?, ?, ?)
        `);
        return stmt.run(
            notificationData.type,
            notificationData.title,
            notificationData.message || null,
            notificationData.relatedEntityId || null
        );
    }

    dismissNotification(notificationId) {
        this.db.prepare(`
            UPDATE notifications
            SET dismissed = 1, dismissed_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(notificationId);
    }

    // ===== SETTINGS OPERATIONS =====

    getSetting(key) {
        const result = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return result?.value;
    }

    setSetting(key, value) {
        this.db.prepare(`
            INSERT INTO settings (key, value, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = ?, updated_at = CURRENT_TIMESTAMP
        `).run(key, value, value);
    }

    getAllSettings() {
        const rows = this.db.prepare('SELECT key, value FROM settings').all();
        const settings = {};
        rows.forEach(row => {
            settings[row.key] = row.value;
        });
        return settings;
    }

    // ===== PROGRESS OPERATIONS =====

    updateDailyProgress(date) {
        const tasks = this.getTasksForDate(date);
        const totalTasks = tasks.daily.length + tasks.deadline.length;
        const completedTasks = tasks.daily.filter(t => t.completed).length +
            tasks.deadline.filter(t => t.completed).length;

        const habits = this.getAllHabits();
        const totalHabits = habits.length;
        const habitLogs = this.db.prepare(`
            SELECT COUNT(*) as count FROM habit_logs
            WHERE date = ? AND completed = 1
        `).get(date);
        const completedHabits = habitLogs?.count || 0;

        const timerDuration = this.getTotalTimerDurationForDate(date);

        const totalItems = totalTasks + totalHabits;
        const completedItems = completedTasks + completedHabits;
        const percentage = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

        this.db.prepare(`
            INSERT INTO daily_progress (date, total_tasks, completed_tasks, total_habits, completed_habits, timer_duration_ms, completion_percentage)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(date) DO UPDATE SET
                total_tasks = ?,
                completed_tasks = ?,
                total_habits = ?,
                completed_habits = ?,
                timer_duration_ms = ?,
                completion_percentage = ?
        `).run(
            date, totalTasks, completedTasks, totalHabits, completedHabits, timerDuration, percentage,
            totalTasks, completedTasks, totalHabits, completedHabits, timerDuration, percentage
        );

        return { totalTasks, completedTasks, totalHabits, completedHabits, timerDuration, percentage };
    }

    getDailyProgress(date) {
        const progress = this.db.prepare('SELECT * FROM daily_progress WHERE date = ?').get(date);
        if (!progress) {
            return this.updateDailyProgress(date);
        }
        return progress;
    }

    getMonthlyProgress(year, month) {
        const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
        const endDate = `${year}-${String(month + 1).padStart(2, '0')}-31`;

        return this.db.prepare(`
            SELECT * FROM daily_progress
            WHERE date BETWEEN ? AND ?
            ORDER BY date
        `).all(startDate, endDate);
    }

    getYearlyProgress(year) {
        const startDate = `${year}-01-01`;
        const endDate = `${year}-12-31`;

        return this.db.prepare(`
            SELECT * FROM daily_progress
            WHERE date BETWEEN ? AND ?
            ORDER BY date
        `).all(startDate, endDate);
    }

    // ===== FOCUS LOCK OPERATIONS =====

    createFocusSession() {
        const stmt = this.db.prepare(`
            INSERT INTO focus_sessions (start_timestamp)
           VALUES (?)
        `);
        const result = stmt.run(Date.now());
        return result.lastInsertRowid;
    }

    updateFocusSession(sessionId, updates) {
        const fields = [];
        const values = [];

        if (updates.end_timestamp !== undefined) {
            fields.push('end_timestamp = ?');
            values.push(updates.end_timestamp);
        }
        if (updates.duration_seconds !== undefined) {
            fields.push('duration_seconds = ?');
            values.push(updates.duration_seconds);
        }
        if (updates.interrupted !== undefined) {
            fields.push('interrupted = ?');
            values.push(updates.interrupted ? 1 : 0);
        }
        if (updates.forced_exit !== undefined) {
            fields.push('forced_exit = ?');
            values.push(updates.forced_exit ? 1 : 0);
        }
        if (updates.password_attempts !== undefined) {
            fields.push('password_attempts = ?');
            values.push(updates.password_attempts);
        }

        if (fields.length === 0) return;

        values.push(sessionId);
        this.db.prepare(`UPDATE focus_sessions SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    }

    getIncompleteFocusSessions() {
        return this.db.prepare(`
            SELECT * FROM focus_sessions
            WHERE end_timestamp IS NULL
        `).all();
    }

    logFocusExitAttempt(sessionId, success) {
        this.db.prepare(`
            INSERT INTO focus_exit_attempts (session_id, timestamp, success)
            VALUES (?, ?, ?)
        `).run(sessionId, Date.now(), success ? 1 : 0);

        // Increment password attempts counter on session
        if (!success) {
            this.db.prepare(`
                UPDATE focus_sessions
                SET password_attempts = password_attempts + 1
                WHERE id = ?
            `).run(sessionId);
        }
    }

    // ===== MIGRATION FROM JSON =====

    migrateFromJSON(jsonData) {
        const migrate = this.db.transaction(() => {
            // Migrate daily tasks
            if (jsonData.dailyTasks) {
                jsonData.dailyTasks.forEach(task => {
                    this.createTask({
                        name: task.name,
                        type: 'daily',
                        activeDays: task.activeDays || [0, 1, 2, 3, 4, 5, 6]
                    });
                });
            }

            // Migrate deadline tasks
            if (jsonData.deadlineTasks) {
                jsonData.deadlineTasks.forEach(task => {
                    this.createTask({
                        name: task.name,
                        type: 'deadline',
                        deadline: task.deadline
                    });
                });
            }

            // Migrate habits
            if (jsonData.habits) {
                jsonData.habits.forEach(habit => {
                    const newHabit = this.createHabit({ name: habit.name });

                    // Migrate streak data
                    if (habit.completedToday) {
                        const today = new Date().toISOString().split('T')[0];
                        this.logHabitCompletion(newHabit.id, today, true);
                    }
                });
            }

            // Migrate daily progress
            if (jsonData.dailyProgress) {
                Object.entries(jsonData.dailyProgress).forEach(([date, percentage]) => {
                    this.db.prepare(`
                        INSERT INTO daily_progress (date, completion_percentage)
                        VALUES (?, ?)
                    `).run(date, percentage);
                });
            }

            // Migrate settings
            if (jsonData.isLightMode !== undefined) {
                this.setSetting('light_mode', String(jsonData.isLightMode));
            }

            // Set default settings
            this.setSetting('notifications_enabled', 'true');
            this.setSetting('notification_position', 'top-right');
            this.setSetting('notification_sound', 'false');
            this.setSetting('startup_enabled', 'false');
            this.setSetting('startup_mode', 'normal');
            this.setSetting('migration_completed', 'true');
        });

        migrate();
    }

    close() {
        if (this.db) {
            this.db.close();
        }
    }
}

module.exports = ClarityDatabase;
