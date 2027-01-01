// Explicit isolated local SQLite adapter for tests and private development only.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
const file=process.env.PHARMACY_LOCAL_DB_PATH;
if(!file||!path.isAbsolute(file)||!path.basename(file).startsWith('pharmacy-isolated-')||!fs.existsSync(file))throw new Error('An explicitly prepared isolated database is required.');
const sqlite=new DatabaseSync(file);
sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
import {adapter} from './sqlite-adapter.js';
export const db=adapter(sqlite);
