class TimerManager {
    constructor(database, notificationManager) {
        this.db = database;
        this.notificationManager = notificationManager;
        this.activeSessions = new Map(); // sessionId -> { interval, startTime, elapsedMs, taskId }
        this.mainWindow = null;
    }

    setWindow(window) {
        this.mainWindow = window;
    }

    start(taskId) {
        // Check for existing active timers for this task
        const existingActive = Array.from(this.activeSessions.values())
            .find(session => session.taskId === taskId);

        if (existingActive) {
            throw new Error('Timer already running for this task');
        }

        // Create new session in database
        const session = this.db.startTimerSession(taskId);

        // Start tracking
        const sessionData = {
            taskId: taskId,
            startTime: Date.now(),
            elapsedMs: 0,
            interval: setInterval(() => {
                this.updateSession(session.id);
            }, 1000)
        };

        this.activeSessions.set(session.id, sessionData);

        return session;
    }

    pause(sessionId) {
        const sessionData = this.activeSessions.get(sessionId);
        if (!sessionData) {
            throw new Error('Session not found');
        }

        // Stop interval
        clearInterval(sessionData.interval);

        // Calculate elapsed time
        const elapsed = sessionData.elapsedMs + (Date.now() - sessionData.startTime);

        // Update database
        this.db.pauseTimerSession(sessionId, elapsed);

        // Update session data
        sessionData.elapsedMs = elapsed;
        sessionData.interval = null;

        return { sessionId, elapsedMs: elapsed };
    }

    resume(sessionId) {
        const sessionData = this.activeSessions.get(sessionId);
        if (!sessionData) {
            throw new Error('Session not found');
        }

        if (sessionData.interval) {
            throw new Error('Timer is already running');
        }

        // Update database
        this.db.resumeTimerSession(sessionId);

        // Restart tracking
        sessionData.startTime = Date.now();
        sessionData.interval = setInterval(() => {
            this.updateSession(sessionId);
        }, 1000);

        return { sessionId, elapsedMs: sessionData.elapsedMs };
    }

    stop(sessionId) {
        const sessionData = this.activeSessions.get(sessionId);
        if (!sessionData) {
            throw new Error('Session not found');
        }

        // Stop interval
        if (sessionData.interval) {
            clearInterval(sessionData.interval);
        }

        // Calculate total duration
        const totalDuration = sessionData.elapsedMs + (Date.now() - sessionData.startTime);

        // Update database
        this.db.completeTimerSession(sessionId, totalDuration);

        // Remove from active sessions
        this.activeSessions.delete(sessionId);

        // Get task name for notification
        const session = this.db.db.prepare('SELECT * FROM timer_sessions WHERE id = ?').get(sessionId);
        let taskName = 'your task';
        if (session.task_id) {
            const task = this.db.db.prepare('SELECT name FROM tasks WHERE id = ?').get(session.task_id);
            if (task) taskName = task.name;
        }

        // Send notification
        const durationStr = this.formatDuration(totalDuration);
        this.notificationManager.sendTimerComplete(taskName, durationStr, sessionId);

        // Notify renderer
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('timer:completed', {
                sessionId,
                totalDuration,
                taskId: sessionData.taskId
            });
        }

        return { sessionId, totalDuration };
    }

    updateSession(sessionId) {
        const sessionData = this.activeSessions.get(sessionId);
        if (!sessionData || !sessionData.interval) return;

        const currentElapsed = sessionData.elapsedMs + (Date.now() - sessionData.startTime);

        // Send update to renderer
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('timer:tick', {
                sessionId,
                elapsedMs: currentElapsed,
                taskId: sessionData.taskId
            });
        }
    }

    getActive() {
        const active = [];
        for (const [sessionId, data] of this.activeSessions.entries()) {
            const currentElapsed = data.elapsedMs + (data.interval ? (Date.now() - data.startTime) : 0);
            active.push({
                sessionId,
                taskId: data.taskId,
                elapsedMs: currentElapsed,
                isPaused: !data.interval
            });
        }
        return active;
    }

    // Recovery on app restart
    recoverSessions() {
        const activeSessions = this.db.getActiveTimerSessions();

        activeSessions.forEach(session => {
            // Mark as interrupted if status was active (app crashed mid-timer)
            if (session.status === 'active') {
                const elapsed = session.elapsed_ms || 0;
                this.db.interruptTimerSession(session.id, elapsed);
            }
            // Paused sessions remain paused and can be resumed
        });
    }

    // Cleanup on app close
    cleanup() {
        // Stop all intervals
        for (const [sessionId, data] of this.activeSessions.entries()) {
            if (data.interval) {
                clearInterval(data.interval);
            }

            // Save current state
            const elapsed = data.elapsedMs + (Date.now() - data.startTime);
            this.db.pauseTimerSession(sessionId, elapsed);
        }

        this.activeSessions.clear();
    }

    formatDuration(ms) {
        const seconds = Math.floor(ms / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);

        if (hours > 0) {
            return `${hours}h ${minutes % 60}m`;
        } else if (minutes > 0) {
            return `${minutes}m ${seconds % 60}s`;
        } else {
            return `${seconds}s`;
        }
    }
}

module.exports = TimerManager;
