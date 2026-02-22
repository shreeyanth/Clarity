const initSqlJs = require('sql.js');
const fs = require('fs');

// Wrapper to make sql.js API compatible with better-sqlite3
class SqlJsDatabase {
    constructor(dbPath, SQL, db) {
        this.dbPath = dbPath;
        this.SQL = SQL;
        this.db = db;
    }

    // Save database to disk
    _save() {
        try {
            const data = this.db.export();
            const buffer = Buffer.from(data);
            fs.writeFileSync(this.dbPath, buffer);
        } catch (e) {
            console.error('Failed to save database:', e);
        }
    }

    prepare(sql) {
        const self = this;

        return {
            run: (...params) => {
                try {
                    const stmt = self.db.prepare(sql);
                    if (params.length > 0) {
                        stmt.bind(params);
                    }
                    stmt.step();
                    stmt.free();
                    self._save();

                    // Return lastInsertRowid for INSERT statements
                    if (sql.trim().toUpperCase().startsWith('INSERT')) {
                        const result = self.db.exec('SELECT last_insert_rowid() as id');
                        return {
                            lastInsertRowid: result.length > 0 ? result[0].values[0][0] : 0
                        };
                    }
                    return { changes: self.db.getRowsModified() };
                } catch (e) {
                    console.error('SQL run error:', sql, params, e.message);
                    throw e;
                }
            },

            get: (...params) => {
                try {
                    const stmt = self.db.prepare(sql);
                    if (params.length > 0) {
                        stmt.bind(params);
                    }

                    if (stmt.step()) {
                        const columns = stmt.getColumnNames();
                        const row = stmt.get();
                        stmt.free();

                        const obj = {};
                        columns.forEach((col, i) => {
                            obj[col] = row[i];
                        });
                        return obj;
                    }

                    stmt.free();
                    return null;
                } catch (e) {
                    console.error('SQL get error:', sql, params, e.message);
                    throw e;
                }
            },

            all: (...params) => {
                try {
                    const stmt = self.db.prepare(sql);
                    if (params.length > 0) {
                        stmt.bind(params);
                    }

                    const results = [];
                    const columns = stmt.getColumnNames();

                    while (stmt.step()) {
                        const row = stmt.get();
                        const obj = {};
                        columns.forEach((col, i) => {
                            obj[col] = row[i];
                        });
                        results.push(obj);
                    }

                    stmt.free();
                    return results;
                } catch (e) {
                    console.error('SQL all error:', sql, params, e.message);
                    throw e;
                }
            }
        };
    }

    exec(sql) {
        try {
            this.db.exec(sql);
            this._save();
        } catch (e) {
            console.error('SQL exec error:', sql, e.message);
            throw e;
        }
    }

    pragma(sql) {
        try {
            this.db.exec('PRAGMA ' + sql);
        } catch (e) {
            // Ignore pragma errors - some pragmas not supported
        }
        return null;
    }

    transaction(fn) {
        const self = this;
        return (...args) => {
            try {
                fn(...args);
                self._save();
            } catch (e) {
                console.error('Transaction error:', e.message);
                throw e;
            }
        };
    }

    close() {
        this._save();
        this.db.close();
    }
}

// Factory function to create database
async function createDatabase(dbPath) {
    const SQL = await initSqlJs();
    const isFirstRun = !fs.existsSync(dbPath);

    let db;
    if (isFirstRun) {
        db = new SQL.Database();
    } else {
        const buffer = fs.readFileSync(dbPath);
        db = new SQL.Database(buffer);
    }

    return new SqlJsDatabase(dbPath, SQL, db);
}

module.exports = createDatabase;
