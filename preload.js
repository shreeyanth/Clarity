const { contextBridge, ipcRenderer } = require('electron');

// Focus Mode API (Legacy - for Electron-only shortcuts)
contextBridge.exposeInMainWorld('focusMode', {
    startLock: (allowedWindow) => ipcRenderer.send('focus-lock-start', allowedWindow),
    endLock: () => ipcRenderer.send('focus-lock-end'),
    getWindows: () => ipcRenderer.invoke('get-windows'),
    onLockStarted: (callback) => ipcRenderer.on('focus-lock-started', callback),
    onLockEnded: (callback) => ipcRenderer.on('focus-lock-ended', callback)
});

// Focus Lock API (New - Native keyboard hook with password protection)
contextBridge.exposeInMainWorld('focusLock', {
    setPassword: (password) => ipcRenderer.invoke('focus-lock:set-password', password),
    hasPassword: () => ipcRenderer.invoke('focus-lock:has-password'),
    start: (password, duration) => ipcRenderer.invoke('focus-lock:start', { password, duration }),
    end: (password) => ipcRenderer.invoke('focus-lock:end', { password }),
    getStatus: () => ipcRenderer.invoke('focus-lock:status')
});

// Tasks API
contextBridge.exposeInMainWorld('tasks', {
    create: (data) => ipcRenderer.invoke('tasks:create', data),
    getAll: () => ipcRenderer.invoke('tasks:getAll'),
    update: (id, updates) => ipcRenderer.invoke('tasks:update', id, updates),
    delete: (id) => ipcRenderer.invoke('tasks:delete', id),
    getForDate: (date) => ipcRenderer.invoke('tasks:getForDate', date),
    getInstance: (taskId, date) => ipcRenderer.invoke('tasks:getInstance', taskId, date),
    updateInstance: (taskId, date, data) => ipcRenderer.invoke('tasks:updateInstance', taskId, date, data)
});

// Habits API
contextBridge.exposeInMainWorld('habits', {
    create: (data) => ipcRenderer.invoke('habits:create', data),
    getAll: () => ipcRenderer.invoke('habits:getAll'),
    delete: (id) => ipcRenderer.invoke('habits:delete', id),
    logCompletion: (habitId, date, completed) => ipcRenderer.invoke('habits:logCompletion', habitId, date, completed),
    getStreak: (habitId) => ipcRenderer.invoke('habits:getStreak', habitId),
    getLogs: (habitId, startDate, endDate) => ipcRenderer.invoke('habits:getLogs', habitId, startDate, endDate)
});

// Timers API
contextBridge.exposeInMainWorld('timers', {
    start: (taskId) => ipcRenderer.invoke('timer:start', taskId),
    pause: (sessionId) => ipcRenderer.invoke('timer:pause', sessionId),
    resume: (sessionId) => ipcRenderer.invoke('timer:resume', sessionId),
    stop: (sessionId) => ipcRenderer.invoke('timer:stop', sessionId),
    getActive: () => ipcRenderer.invoke('timer:getActive'),
    getHistory: (taskId) => ipcRenderer.invoke('timer:getHistory', taskId),
    onTick: (callback) => ipcRenderer.on('timer:tick', callback),
    onComplete: (callback) => ipcRenderer.on('timer:completed', callback)
});

// Progress API
contextBridge.exposeInMainWorld('progress', {
    getDaily: (date) => ipcRenderer.invoke('progress:getDaily', date),
    getMonthly: (year, month) => ipcRenderer.invoke('progress:getMonthly', year, month),
    getYearly: (year) => ipcRenderer.invoke('progress:getYearly', year)
});

// Settings API
contextBridge.exposeInMainWorld('settings', {
    get: (key) => ipcRenderer.invoke('settings:get', key),
    set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
    getAll: () => ipcRenderer.invoke('settings:getAll')
});

// Notifications API
contextBridge.exposeInMainWorld('notifications', {
    onShow: (callback) => ipcRenderer.on('notification:show', callback)
});

// Window controls for frameless window
contextBridge.exposeInMainWorld('windowControls', {
    minimize: () => ipcRenderer.send('window-minimize'),
    maximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close')
});
