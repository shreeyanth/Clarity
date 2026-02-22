const { app, BrowserWindow, Menu, ipcMain, globalShortcut, screen, desktopCapturer, Tray, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const ClarityDatabase = require('./database');
const NotificationManager = require('./notification-manager');
const TimerManager = require('./timer-manager');
const FocusLockController = require('./focus-lock-controller');

// Initialize database and managers
let db;
let notificationManager;
let timerManager;
let focusLockController;
let mainWindow;
let tray = null;
let isLocked = false;
let blockerWindows = [];

// Get list of open windows with thumbnails
ipcMain.handle('get-windows', async () => {
    try {
        const sources = await desktopCapturer.getSources({
            types: ['window'],
            thumbnailSize: { width: 200, height: 150 }
        });
        return sources
            .filter(source => source.name && source.name.trim() !== '')
            .map(source => ({
                name: source.name,
                id: source.id,
                thumbnail: source.thumbnail.toDataURL()
            }));
    } catch (e) {
        console.log('Error getting windows:', e.message);
        return [];
    }
});

// Initialize database and check for migration
async function initializeDatabase() {
    const userDataPath = app.getPath('userData');
    db = new ClarityDatabase(userDataPath);
    await db.initialize();

    // Check if migration needed from old JSON format
    const oldDataFile = path.join(userDataPath, 'data.json');
    const migrationCompleted = db.getSetting('migration_completed');

    if (!migrationCompleted && fs.existsSync(oldDataFile)) {
        try {
            // Backup old file
            const backupFile = path.join(userDataPath, `data.json.backup.${Date.now()}`);
            fs.copyFileSync(oldDataFile, backupFile);

            // Migrate data
            const jsonData = JSON.parse(fs.readFileSync(oldDataFile, 'utf8'));
            db.migrateFromJSON(jsonData);

            console.log('Migration from JSON completed successfully');
        } catch (e) {
            console.error('Migration failed:', e);
        }
    }

    // Initialize managers
    notificationManager = new NotificationManager(db);
    timerManager = new TimerManager(db, notificationManager);

    // Recover any interrupted timer sessions
    timerManager.recoverSessions();

    // Note: FocusLockController will be initialized after mainWindow is created
}

// Create system tray
function createTray() {
    if (tray) return; // Already created

    // Create a simple icon (you can replace with an actual icon file)
    const iconPath = path.join(__dirname, 'icon.png');
    let trayIcon;

    if (fs.existsSync(iconPath)) {
        trayIcon = nativeImage.createFromPath(iconPath);
    } else {
        // Create a simple placeholder icon
        trayIcon = nativeImage.createEmpty();
    }

    tray = new Tray(trayIcon);
    tray.setToolTip('Clarity - Productivity App');

    tray.on('click', () => {
        if (mainWindow) {
            if (mainWindow.isVisible()) {
                mainWindow.hide();
            } else {
                mainWindow.show();
                mainWindow.focus();
            }
        }
    });

    const contextMenu = Menu.buildFromTemplate([
        { label: 'Show App', click: () => mainWindow?.show() },
        { label: 'Hide App', click: () => mainWindow?.hide() },
        { type: 'separator' },
        {
            label: 'Quit', click: () => {
                app.isQuitting = true;
                app.quit();
            }
        }
    ]);

    tray.setContextMenu(contextMenu);
}

function createWindow() {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;

    mainWindow = new BrowserWindow({
        width: width,
        height: height,
        x: 0,
        y: 0,
        frame: false,
        transparent: false,
        backgroundColor: '#0A0A0A',
        show: false,
        resizable: true,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js')
        }
    });

    mainWindow.maximize();
    mainWindow.loadFile('html.html');
    mainWindow.once('ready-to-show', () => {
        // Check if should start hidden
        const startHidden = process.argv.includes('--hidden');
        if (!startHidden) {
            mainWindow.show();
        }

        // Set managers' window reference
        notificationManager.setWindow(mainWindow);
        timerManager.setWindow(mainWindow);
        notificationManager.flushQueue();

        // Initialize FocusLockController now that mainWindow exists
        focusLockController = new FocusLockController(db, mainWindow, notificationManager);
    });

    mainWindow.on('closed', () => { mainWindow = null; });
    Menu.setApplicationMenu(null);

    // Handle minimize to tray
    mainWindow.on('minimize', (event) => {
        const startupMode = db.getSetting('startup_mode');
        if (startupMode === 'minimized' && tray) {
            event.preventDefault();
            mainWindow.hide();
        }
    });

    // Prevent closing during focus lock
    mainWindow.on('close', (e) => {
        if (isLocked) {
            e.preventDefault();
            return;
        }

        // Check if should minimize to tray instead of closing
        if (!app.isQuitting && tray) {
            const startupMode = db.getSetting('startup_mode');
            if (startupMode === 'minimized') {
                e.preventDefault();
                mainWindow.hide();
                return;
            }
        }
    });
}

// Apply startup settings
function applyStartupSettings() {
    const startupEnabled = db.getSetting('startup_enabled') === 'true';
    const startupMode = db.getSetting('startup_mode') || 'normal';

    app.setLoginItemSettings({
        openAtLogin: startupEnabled,
        path: app.getPath('exe'),
        args: startupMode === 'minimized' ? ['--hidden'] : []
    });
}

// Create blocker windows for all secondary displays
function createBlockerWindows() {
    const displays = screen.getAllDisplays();
    const primaryDisplay = screen.getPrimaryDisplay();

    displays.forEach(display => {
        if (display.id === primaryDisplay.id) return;

        const bounds = display.bounds;

        const blocker = new BrowserWindow({
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            frame: false,
            transparent: false,
            backgroundColor: '#0A0A0A',
            alwaysOnTop: true,
            skipTaskbar: true,
            resizable: false,
            movable: false,
            minimizable: false,
            closable: false,
            focusable: false,
            fullscreenable: true,
            enableLargerThanScreen: true,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true
            }
        });

        blocker.loadURL(`data:text/html,
            <html>
            <body style="
                margin: 0;
                padding: 0;
                background: #0A0A0A;
                display: flex;
                align-items: center;
                justify-content: center;
                width: 100vw;
                height: 100vh;
                overflow: hidden;
                font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
            ">
                <div style="text-align: center; color: #333;">
                    <div style="font-size: 48px; font-weight: 700; color: #555;">FOCUS MODE</div>
                    <div style="font-size: 16px; margin-top: 16px; color: #444;">This display is locked</div>
                </div>
            </body>
            </html>
        `);

        blocker.once('ready-to-show', () => {
            blocker.setBounds({
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height
            });
        });

        blocker.setFullScreen(true);
        blocker.setKiosk(true);
        blocker.setAlwaysOnTop(true, 'screen-saver');
        try {
            blocker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        } catch (e) {
            console.log('Failed to set blocker workspace visibility:', e.message);
        }
        blocker.show();

        blocker.on('close', (e) => {
            if (isLocked) e.preventDefault();
        });

        blockerWindows.push(blocker);
    });
}

function closeBlockerWindows() {
    blockerWindows.forEach(win => {
        if (win && !win.isDestroyed()) {
            win.setClosable(true);
            win.close();
        }
    });
    blockerWindows = [];
}

// ===== WINDOW CONTROL IPC HANDLERS =====

ipcMain.on('window-minimize', () => {
    if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
    if (mainWindow) {
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        } else {
            mainWindow.maximize();
        }
    }
});

ipcMain.on('window-close', () => {
    if (mainWindow && !isLocked) mainWindow.close();
});

// ===== FOCUS LOCK IPC HANDLERS (NATIVE HOOK) =====

// Set or update focus lock password
ipcMain.handle('focus-lock:set-password', async (event, password) => {
    try {
        if (!focusLockController) {
            throw new Error('Focus lock controller not initialized');
        }
        await focusLockController.setPassword(password);
        return { success: true };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

// Check if password is set
ipcMain.handle('focus-lock:has-password', async () => {
    try {
        if (!focusLockController) {
            return { hasPassword: false };
        }
        const hasPassword = await focusLockController.hasPassword();
        return { hasPassword };
    } catch (e) {
        return { hasPassword: false, error: e.message };
    }
});

// Start focus lock session
ipcMain.handle('focus-lock:start', async (event, { password, duration }) => {
    try {
        if (!focusLockController) {
            throw new Error('Focus lock controller not initialized');
        }
        const result = await focusLockController.startFocusLock(password, duration);
        isLocked = true; // Update global lock state
        return result;
    } catch (e) {
        return { success: false, error: e.message };
    }
});

// End focus lock session
ipcMain.handle('focus-lock:end', async (event, { password }) => {
    try {
        if (!focusLockController) {
            throw new Error('Focus lock controller not initialized');
        }
        const result = await focusLockController.endFocusLock(password);
        isLocked = false; // Update global lock state
        return result;
    } catch (e) {
        return { success: false, error: e.message };
    }
});

// Get focus lock status
ipcMain.handle('focus-lock:status', () => {
    try {
        if (!focusLockController) {
            return { isActive: false };
        }
        return focusLockController.getStatus();
    } catch (e) {
        return { isActive: false, error: e.message };
    }
});

// Legacy focus lock handlers (for old non-password UI - kept for backwards compatibility)
ipcMain.on('focus-lock-start', (event, allowedWindow) => {
    if (mainWindow && !isLocked) {
        isLocked = true;
        createBlockerWindows();

        if (allowedWindow && allowedWindow.trim() !== '') {
            mainWindow.setAlwaysOnTop(true, 'floating');
            mainWindow.setMinimizable(false);
            mainWindow.setClosable(false);
            try {
                mainWindow.setMovable(false);
                mainWindow.setResizable(false);
                mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
            } catch (e) {
                console.log('Failed to set window properties:', e.message);
            }

            mainWindow.allowedWindow = allowedWindow.trim().toLowerCase();

            try {
                globalShortcut.register('Alt+F4', () => { });
                globalShortcut.register('CommandOrControl+W', () => { });
                globalShortcut.register('CommandOrControl+Q', () => { });
            } catch (e) {
                console.log('Some shortcuts could not be registered:', e.message);
            }
        } else {
            mainWindow.setKiosk(true);
            mainWindow.setAlwaysOnTop(true, 'screen-saver');
            mainWindow.setFullScreen(true);
            mainWindow.setClosable(false);
            mainWindow.setMinimizable(false);
            try {
                mainWindow.setMovable(false);
                mainWindow.setResizable(false);
                mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
            } catch (e) {
                console.log('Failed to set window properties:', e.message);
            }

            try {
                globalShortcut.register('Alt+Tab', () => { });
                globalShortcut.register('Alt+F4', () => { });
                globalShortcut.register('CommandOrControl+W', () => { });
                globalShortcut.register('CommandOrControl+Q', () => { });
                globalShortcut.register('Alt+Escape', () => { });
                globalShortcut.register('CommandOrControl+Escape', () => { });
            } catch (e) {
                console.log('Some shortcuts could not be registered:', e.message);
            }
        }

        mainWindow.webContents.send('focus-lock-started');
    }
});

ipcMain.on('focus-lock-end', () => {
    if (mainWindow && isLocked) {
        isLocked = false;
        closeBlockerWindows();

        mainWindow.setKiosk(false);
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setFullScreen(false);
        mainWindow.setClosable(true);
        mainWindow.setMinimizable(true);
        try {
            mainWindow.setMovable(true);
            mainWindow.setResizable(true);
            mainWindow.setVisibleOnAllWorkspaces(false);
        } catch (e) {
            console.log('Failed to revert window properties:', e.message);
        }

        globalShortcut.unregisterAll();
        mainWindow.webContents.send('focus-lock-ended');
    }
});

// ===== TASK IPC HANDLERS =====

ipcMain.handle('tasks:create', async (event, taskData) => {
    try {
        return db.createTask(taskData);
    } catch (e) {
        console.error('Error creating task:', e);
        throw e;
    }
});

ipcMain.handle('tasks:getAll', async () => {
    try {
        return db.getAllTasks();
    } catch (e) {
        console.error('Error getting tasks:', e);
        throw e;
    }
});

ipcMain.handle('tasks:update', async (event, taskId, updates) => {
    try {
        db.updateTask(taskId, updates);
        return { success: true };
    } catch (e) {
        console.error('Error updating task:', e);
        throw e;
    }
});

ipcMain.handle('tasks:delete', async (event, taskId) => {
    try {
        db.deleteTask(taskId);
        return { success: true };
    } catch (e) {
        console.error('Error deleting task:', e);
        throw e;
    }
});

ipcMain.handle('tasks:getForDate', async (event, date) => {
    try {
        return db.getTasksForDate(date);
    } catch (e) {
        console.error('Error getting tasks for date:', e);
        throw e;
    }
});

ipcMain.handle('tasks:getInstance', async (event, taskId, date) => {
    try {
        return db.getTaskInstance(taskId, date);
    } catch (e) {
        console.error('Error getting task instance:', e);
        throw e;
    }
});

ipcMain.handle('tasks:updateInstance', async (event, taskId, date, data) => {
    try {
        db.createOrUpdateTaskInstance(taskId, date, data);

        // Update daily progress
        db.updateDailyProgress(date);

        return { success: true };
    } catch (e) {
        console.error('Error updating task instance:', e);
        throw e;
    }
});

// ===== HABIT IPC HANDLERS =====

ipcMain.handle('habits:create', async (event, habitData) => {
    try {
        return db.createHabit(habitData);
    } catch (e) {
        console.error('Error creating habit:', e);
        throw e;
    }
});

ipcMain.handle('habits:getAll', async () => {
    try {
        return db.getAllHabits();
    } catch (e) {
        console.error('Error getting habits:', e);
        throw e;
    }
});

ipcMain.handle('habits:delete', async (event, habitId) => {
    try {
        db.deleteHabit(habitId);
        return { success: true };
    } catch (e) {
        console.error('Error deleting habit:', e);
        throw e;
    }
});

ipcMain.handle('habits:logCompletion', async (event, habitId, date, completed) => {
    try {
        db.logHabitCompletion(habitId, date, completed);

        // Update daily progress
        db.updateDailyProgress(date);

        return { success: true };
    } catch (e) {
        console.error('Error logging habit completion:', e);
        throw e;
    }
});

ipcMain.handle('habits:getStreak', async (event, habitId) => {
    try {
        return db.getHabitStreak(habitId);
    } catch (e) {
        console.error('Error getting habit streak:', e);
        throw e;
    }
});

ipcMain.handle('habits:getLogs', async (event, habitId, startDate, endDate) => {
    try {
        return db.getHabitLogs(habitId, startDate, endDate);
    } catch (e) {
        console.error('Error getting habit logs:', e);
        throw e;
    }
});

// ===== TIMER IPC HANDLERS =====

ipcMain.handle('timer:start', async (event, taskId) => {
    try {
        return timerManager.start(taskId);
    } catch (e) {
        console.error('Error starting timer:', e);
        throw e;
    }
});

ipcMain.handle('timer:pause', async (event, sessionId) => {
    try {
        return timerManager.pause(sessionId);
    } catch (e) {
        console.error('Error pausing timer:', e);
        throw e;
    }
});

ipcMain.handle('timer:resume', async (event, sessionId) => {
    try {
        return timerManager.resume(sessionId);
    } catch (e) {
        console.error('Error resuming timer:', e);
        throw e;
    }
});

ipcMain.handle('timer:stop', async (event, sessionId) => {
    try {
        const result = timerManager.stop(sessionId);

        // Update daily progress
        const today = new Date().toISOString().split('T')[0];
        db.updateDailyProgress(today);

        return result;
    } catch (e) {
        console.error('Error stopping timer:', e);
        throw e;
    }
});

ipcMain.handle('timer:getActive', async () => {
    try {
        return timerManager.getActive();
    } catch (e) {
        console.error('Error getting active timers:', e);
        throw e;
    }
});

ipcMain.handle('timer:getHistory', async (event, taskId) => {
    try {
        return db.getTimerSessionsForTask(taskId);
    } catch (e) {
        console.error('Error getting timer history:', e);
        throw e;
    }
});

// ===== PROGRESS IPC HANDLERS =====

ipcMain.handle('progress:getDaily', async (event, date) => {
    try {
        return db.getDailyProgress(date);
    } catch (e) {
        console.error('Error getting daily progress:', e);
        throw e;
    }
});

ipcMain.handle('progress:getMonthly', async (event, year, month) => {
    try {
        return db.getMonthlyProgress(year, month);
    } catch (e) {
        console.error('Error getting monthly progress:', e);
        throw e;
    }
});

ipcMain.handle('progress:getYearly', async (event, year) => {
    try {
        return db.getYearlyProgress(year);
    } catch (e) {
        console.error('Error getting yearly progress:', e);
        throw e;
    }
});

// ===== SETTINGS IPC HANDLERS =====

ipcMain.handle('settings:get', async (event, key) => {
    try {
        return db.getSetting(key);
    } catch (e) {
        console.error('Error getting setting:', e);
        throw e;
    }
});

ipcMain.handle('settings:set', async (event, key, value) => {
    try {
        db.setSetting(key, value);

        // Apply certain settings immediately
        if (key === 'startup_enabled' || key === 'startup_mode') {
            applyStartupSettings();
        }

        if (key === 'notifications_enabled') {
            notificationManager.setEnabled(value === 'true');
        }

        return { success: true };
    } catch (e) {
        console.error('Error setting setting:', e);
        throw e;
    }
});

ipcMain.handle('settings:getAll', async () => {
    try {
        return db.getAllSettings();
    } catch (e) {
        console.error('Error getting all settings:', e);
        throw e;
    }
});

// ===== APP LIFECYCLE =====

app.whenReady().then(async () => {
    await initializeDatabase();

    // Check if should start with tray (minimized mode)
    const startHidden = process.argv.includes('--hidden');
    if (startHidden) {
        createTray();
    }

    createWindow();

    // Apply startup settings
    applyStartupSettings();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        timerManager.cleanup();
        db.close();
        app.quit();
    }
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});

app.on('before-quit', () => {
    app.isQuitting = true;
    timerManager.cleanup();
});

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (db) {
        db.close();
    }
});
