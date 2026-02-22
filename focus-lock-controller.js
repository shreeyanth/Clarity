const bcrypt = require('bcryptjs');
const path = require('path');

const SALT_ROUNDS = 12;
const MAX_ATTEMPTS = 3;
const LOCKOUT_DURATION = 300000; // 5 minutes in ms
const MAX_SESSION_DURATION = 21600000; // 6 hours in ms
const EMERGENCY_KEY_COMBO = 'Ctrl+Shift+F12'; // Disabled in production

class FocusLockController {
    constructor(database, mainWindow, notificationManager) {
        this.db = database;
        this.mainWindow = mainWindow;
        this.notificationManager = notificationManager;

        this.isActive = false;
        this.currentSessionId = null;
        this.sessionStartTime = null;
        this.lockTimer = null;
        this.emergencyTimer = null;

        this.failedAttempts = 0;
        this.lastAttemptTime = 0;
        this.isLockedOut = false;

        // Load native hook module
        try {
            this.nativeHook = require('./native');
            console.log('Native focus hook module loaded successfully');
        } catch (e) {
            console.error('Failed to load native hook module:', e);
            this.nativeHook = null;
        }

        // Ensure hook is disabled on startup (crash recovery)
        if (this.nativeHook) {
            try {
                this.nativeHook.disableHook();
            } catch (e) {
                console.error('Error disabling hook on startup:', e);
            }
        }

        // Check for incomplete sessions
        this.recoverIncompleteSessions();
    }

    async recoverIncompleteSessions() {
        try {
            const incomplete = this.db.getIncompleteFocusSessions();

            if (incomplete.length > 0) {
                console.log(`Found ${incomplete.length} incomplete focus session(s)`);

                for (const session of incomplete) {
                    const endTime = Date.now();
                    const duration = Math.floor((endTime - session.start_timestamp) / 1000);

                    this.db.updateFocusSession(session.id, {
                        end_timestamp: endTime,
                        interrupted: true,
                        duration_seconds: duration
                    });
                }

                // Show recovery notification
                if (this.notificationManager) {
                    this.notificationManager.send({
                        type: 'focus_recovery',
                        title: 'Focus Session Recovered',
                        message: `Detected ${incomplete.length} interrupted session(s) from previous crash`
                    });
                }
            }
        } catch (e) {
            console.error('Error recovering incomplete sessions:', e);
        }
    }

    async setPassword(password) {
        if (!password || password.length < 8) {
            throw new Error('Password must be at least 8 characters');
        }

        const hash = await bcrypt.hash(password, SALT_ROUNDS);
        this.db.setSetting('focus_lock_password_hash', hash);
        return true;
    }

    async hasPassword() {
        const hash = await this.db.getSetting('focus_lock_password_hash');
        return !!hash;
    }

    async validatePassword(attempt) {
        const hash = await this.db.getSetting('focus_lock_password_hash');

        if (!hash) {
            throw new Error('No password set for focus lock');
        }

        return await bcrypt.compare(attempt, hash);
    }

    checkRateLimit() {
        const now = Date.now();

        // Reset if lockout period expired
        if (this.isLockedOut && (now - this.lastAttemptTime) > LOCKOUT_DURATION) {
            this.isLockedOut = false;
            this.failedAttempts = 0;
        }

        // Check if locked out
        if (this.isLockedOut) {
            const remaining = Math.ceil((LOCKOUT_DURATION - (now - this.lastAttemptTime)) / 1000);
            throw new Error(`Too many failed attempts. Try again in ${remaining} seconds`);
        }

        // Reset failed attempts after 1 minute of no attempts
        if ((now - this.lastAttemptTime) > 60000) {
            this.failedAttempts = 0;
        }
    }

    async startFocusLock(password, duration = null) {
        if (this.isActive) {
            throw new Error('Focus lock is already active');
        }

        // Validate native hook is available
        if (!this.nativeHook) {
            throw new Error('Native hook module not available. Please rebuild the native module.');
        }

        // Validate password
        const isValid = await this.validatePassword(password);
        if (!isValid) {
            throw new Error('Invalid password');
        }

        try {
            // Create session in database
            this.currentSessionId = this.db.createFocusSession();
            this.sessionStartTime = Date.now();
            this.isActive = true;

            // Activate native keyboard hook
            const hookResult = this.nativeHook.enableHook();
            if (!hookResult) {
                throw new Error('Failed to enable keyboard hook');
            }

            // Enforce window state
            this._enforceWindowState();

            // Set up timer if duration specified
            if (duration) {
                this.lockTimer = setTimeout(() => {
                    this.endFocusLock(password, true); // Auto-exit
                }, duration * 1000);
            }

            // Emergency timeout (6 hours max)
            this.emergencyTimer = setTimeout(() => {
                console.warn('Emergency timeout reached - force ending focus lock');
                this._emergencyShutdown();
            }, MAX_SESSION_DURATION);

            // Send notification
            if (this.notificationManager) {
                this.notificationManager.send({
                    type: 'focus_start',
                    title: 'Focus Lock Activated',
                    message: 'System shortcuts are now blocked. Enter password to exit.'
                });
            }

            return {
                success: true,
                sessionId: this.currentSessionId,
                startTime: this.sessionStartTime
            };

        } catch (e) {
            // Rollback on failure
            this.isActive = false;
            if (this.nativeHook) {
                this.nativeHook.disableHook();
            }
            throw e;
        }
    }

    async endFocusLock(passwordAttempt, isAutoExit = false) {
        if (!this.isActive) {
            throw new Error('Focus lock is not active');
        }

        // Skip password check for auto-exit
        if (!isAutoExit) {
            // Check rate limit
            this.checkRateLimit();

            // Validate password
            const isValid = await this.validatePassword(passwordAttempt);

            if (!isValid) {
                this.failedAttempts++;
                this.lastAttemptTime = Date.now();

                // Log failed attempt
                this.db.logFocusExitAttempt(this.currentSessionId, false);

                // Check if should lock out
                if (this.failedAttempts >= MAX_ATTEMPTS) {
                    this.isLockedOut = true;

                    if (this.notificationManager) {
                        this.notificationManager.send({
                            type: 'focus_lockout',
                            title: 'Too Many Failed Attempts',
                            message: `Locked out for ${LOCKOUT_DURATION / 1000} seconds`
                        });
                    }
                }

                throw new Error(`Invalid password (${this.failedAttempts}/${MAX_ATTEMPTS} attempts)`);
            }

            // Log successful attempt
            this.db.logFocusExitAttempt(this.currentSessionId, true);
        }

        // Disable hook
        if (this.nativeHook) {
            const unhookResult = this.nativeHook.disableHook();
            if (!unhookResult) {
                console.error('Failed to disable hook');
            }
        }

        // Clear timers
        if (this.lockTimer) {
            clearTimeout(this.lockTimer);
            this.lockTimer = null;
        }

        if (this.emergencyTimer) {
            clearTimeout(this.emergencyTimer);
            this.emergencyTimer = null;
        }

        // Calculate duration
        const endTime = Date.now();
        const duration = Math.floor((endTime - this.sessionStartTime) / 1000);

        // Update session in database
        this.db.updateFocusSession(this.currentSessionId, {
            end_timestamp: endTime,
            duration_seconds: duration,
            forced_exit: false,
            interrupted: false
        });

        // Reset window state
        this._resetWindowState();

        // Update progress analytics
        const today = new Date().toISOString().split('T')[0];
        this.db.updateDailyProgress(today);

        // Reset state
        this.isActive = false;
        this.failedAttempts = 0;
        this.isLockedOut = false;
        const sessionId = this.currentSessionId;
        this.currentSessionId = null;
        this.sessionStartTime = null;

        // Send completion notification
        if (this.notificationManager) {
            const hours = Math.floor(duration / 3600);
            const minutes = Math.floor((duration % 3600) / 60);
            let durationStr = '';
            if (hours > 0) durationStr += `${hours}h `;
            durationStr += `${minutes}m`;

            this.notificationManager.send({
                type: 'focus_complete',
                title: 'Focus Session Complete',
                message: `You stayed focused for ${durationStr}!`
            });
        }

        return {
            success: true,
            sessionId: sessionId,
            duration: duration,
            autoExit: isAutoExit
        };
    }

    _enforceWindowState() {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;

        this.mainWindow.setFullScreen(true);
        this.mainWindow.setKiosk(true);
        this.mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
        this.mainWindow.setClosable(false);
        this.mainWindow.setMinimizable(false);
        this.mainWindow.setMaximizable(false);

        try {
            this.mainWindow.setMovable(false);
            this.mainWindow.setResizable(false);
        } catch (e) {
            console.log('Could not disable window movement/resize:', e.message);
        }

        // Monitor focus loss
        this.focusHandler = () => {
            if (this.isActive && this.mainWindow && !this.mainWindow.isDestroyed()) {
                this.mainWindow.focus();
                this.mainWindow.moveTop();
            }
        };

        this.mainWindow.on('blur', this.focusHandler);
    }

    _resetWindowState() {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;

        this.mainWindow.setKiosk(false);
        this.mainWindow.setFullScreen(false);
        this.mainWindow.setAlwaysOnTop(false);
        this.mainWindow.setClosable(true);
        this.mainWindow.setMinimizable(true);
        this.mainWindow.setMaximizable(true);

        try {
            this.mainWindow.setMovable(true);
            this.mainWindow.setResizable(true);
        } catch (e) {
            console.log('Could not re-enable window movement/resize:', e.message);
        }

        // Remove focus handler
        if (this.focusHandler) {
            this.mainWindow.removeListener('blur', this.focusHandler);
            this.focusHandler = null;
        }
    }

    _emergencyShutdown() {
        console.error('EMERGENCY SHUTDOWN: Force ending focus lock');

        // Disable hook
        if (this.nativeHook) {
            try {
                this.nativeHook.disableHook();
            } catch (e) {
                console.error('Error disabling hook in emergency shutdown:', e);
            }
        }

        // Mark session as forced exit
        if (this.currentSessionId) {
            const endTime = Date.now();
            const duration = Math.floor((endTime - this.sessionStartTime) / 1000);

            this.db.updateFocusSession(this.currentSessionId, {
                end_timestamp: endTime,
                duration_seconds: duration,
                forced_exit: true,
                interrupted: false
            });
        }

        // Reset window state
        this._resetWindowState();

        // Reset state
        this.isActive = false;
        this.currentSessionId = null;
        this.sessionStartTime = null;

        if (this.lockTimer) clearTimeout(this.lockTimer);
        if (this.emergencyTimer) clearTimeout(this.emergencyTimer);
    }

    getStatus() {
        return {
            isActive: this.isActive,
            sessionId: this.currentSessionId,
            startTime: this.sessionStartTime,
            duration: this.sessionStartTime ? Math.floor((Date.now() - this.sessionStartTime) / 1000) : 0,
            isLockedOut: this.isLockedOut,
            failedAttempts: this.failedAttempts
        };
    }

    cleanup() {
        if (this.isActive && this.nativeHook) {
            console.log('Cleaning up focus lock controller');
            try {
                this.nativeHook.disableHook();
            } catch (e) {
                console.error('Error during cleanup:', e);
            }
        }

        if (this.lockTimer) clearTimeout(this.lockTimer);
        if (this.emergencyTimer) clearTimeout(this.emergencyTimer);
    }
}

module.exports = FocusLockController;
