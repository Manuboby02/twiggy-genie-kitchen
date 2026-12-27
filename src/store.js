import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { demand } from './catalog.js';

const path = process.env.DB_PATH || 'var/twiggy.sqlite';
if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
export const db = new DatabaseSync(path);
db.exec(`
 PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, conversation TEXT NOT NULL DEFAULT '{}');
 CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS cart(user_id TEXT NOT NULL REFERENCES users,dish_id TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 99), PRIMARY KEY(user_id,dish_id));
 CREATE TABLE IF NOT EXISTS cart_limits(user_id TEXT PRIMARY KEY REFERENCES users,limits TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users,revision INTEGER NOT NULL,expires INTEGER NOT NULL,reviewed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users,created INTEGER NOT NULL,snapshot TEXT NOT NULL,cancelled INTEGER);
 CREATE INDEX IF NOT EXISTS order_history ON orders(user_id,created DESC);
`);
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export const user = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);
export const profile = (id) => JSON.parse(user(id).profile);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const derive = promisify(scrypt);
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + '.' + (await derive(password, salt, 64)).toString('hex');
}
export async function checkPassword(password, stored) {
  const [salt, key] = (stored || '0'.repeat(32) + '.' + '0'.repeat(128)).split('.');
  return (
    timingSafeEqual(await derive(password, salt, 64), Buffer.from(key, 'hex')) && Boolean(stored)
  );
}
export function issue(id) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(hash(token), id, Date.now() + 86400000 * 7);
  return token;
}
export function create(p, email = null, password = null) {
  return tx(() => {
    demand(
      !email || !db.prepare('SELECT id FROM users WHERE email=?').get(email),
      'EMAIL_EXISTS',
      'This email is already registered.',
      409,
    );
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,email,password,profile) VALUES(?,?,?,?)').run(
      id,
      email,
      password,
      JSON.stringify(p),
    );
    return issue(id);
  });
}
export function identify(token) {
  return (
    token &&
    db.prepare('SELECT user_id FROM tokens WHERE hash=? AND expires>?').get(hash(token), Date.now())
      ?.user_id
  );
}
export const revoke = (token) => db.prepare('DELETE FROM tokens WHERE hash=?').run(hash(token));
export function invalidate(id) {
  db.prepare('UPDATE users SET revision=revision+1 WHERE id=?').run(id);
  db.prepare('DELETE FROM previews WHERE user_id=?').run(id);
}
export function updateProfile(id, p) {
  tx(() => {
    db.prepare("UPDATE users SET profile=?,conversation='{}' WHERE id=?").run(
      JSON.stringify(p),
      id,
    );
    db.prepare('DELETE FROM cart WHERE user_id=?').run(id);
    db.prepare('DELETE FROM cart_limits WHERE user_id=?').run(id);
    invalidate(id);
  });
}
