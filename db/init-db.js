const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const sqlPath = path.join(__dirname, 'init.sql');
const dbPath = path.join(__dirname, 'database.db');

const sql = fs.readFileSync(sqlPath, 'utf-8');
const db = new sqlite3.Database(dbPath);

db.exec(sql, (err) => {
  if (err) {
    console.error('Error initializing database:', err);
    db.close();
    process.exit(1);
  }
  console.log('Database initialized successfully');
  db.close();
});
