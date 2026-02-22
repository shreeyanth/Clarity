class NotificationManager {
    constructor(database) {
        this.db = database;
        this.mainWindow = null;
        this.queue = [];
        this.isEnabled = true;
    }

    setWindow(window) {
        this.mainWindow = window;
    }

    setEnabled(enabled) {
        this.isEnabled = enabled;
    }

    send(notification) {
        if (!this.isEnabled) return;

        // Log to database
        this.db.logNotification({
            type: notification.type,
            title: notification.title,
            message: notification.message,
            relatedEntityId: notification.relatedEntityId
        });

        // Send to renderer if window exists
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('notification:show', notification);
        } else {
            // Queue for later if window not ready
            this.queue.push(notification);
        }
    }

    flushQueue() {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            while (this.queue.length > 0) {
                const notification = this.queue.shift();
                this.mainWindow.webContents.send('notification:show', notification);
            }
        }
    }

    // Notification types
    sendTaskReminder(taskName, taskId) {
        this.send({
            type: 'task_reminder',
            title: 'Task Reminder',
            message: `Don't forget: ${taskName}`,
            relatedEntityId: taskId
        });
    }

    sendDeadlineAlert(taskName, taskId, deadline) {
        this.send({
            type: 'deadline_alert',
            title: 'Deadline Alert',
            message: `${taskName} is due ${deadline}`,
            relatedEntityId: taskId
        });
    }

    sendHabitReminder(habitName, habitId) {
        this.send({
            type: 'habit_reminder',
            title: 'Habit Reminder',
            message: `Time to complete: ${habitName}`,
            relatedEntityId: habitId
        });
    }

    sendTimerComplete(taskName, duration, sessionId) {
        this.send({
            type: 'timer_complete',
            title: 'Timer Complete!',
            message: `You completed ${duration} on ${taskName || 'your task'}`,
            relatedEntityId: sessionId
        });
    }
}

module.exports = NotificationManager;
