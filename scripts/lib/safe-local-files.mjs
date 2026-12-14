// Symlink- and hardlink-safe reads and atomic writes below one root. Callers
// inject `fail` so each module keeps its own error namespace.
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const sha256Hex = value => createHash('sha256').update(value).digest('hex');
export const isIsoTimestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

// Folders and names the local note browser never shows, shared with every
// writer that must stay inside what the owner sees as notes.
export const BLOCKED_DIRS = new Set(['privado', 'private', 'node_modules', 'build', 'dist', 'vendor', '__pycache__']);
export const CREDENTIAL_NAME = /(?:^|[-_. ])(?:credentials?|secrets?|tokens?|passwords?|passwd|id_rsa|id_ed25519|private[-_]key|api[-_]key|install-credential|acesso-email)(?:[-_. ]|$)/i;

const ASCII_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_. -]*$/;
const UNICODE_SEGMENT = /^[\p{L}\p{N}][\p{L}\p{N}_. -]*$/u;
// Vault-relative note path: no absolute, no backslash, no empty, hidden or
// private segment. `unicode` admits accented note names in NFC form.
export function isSafeVaultRef(value, { unicode = false } = {}) {
  if (typeof value !== 'string' || isAbsolute(value) || value.includes('\\') || value.length > 240) return false;
  if (unicode && value.normalize('NFC') !== value) return false;
  const segment = unicode ? UNICODE_SEGMENT : ASCII_SEGMENT;
  return !value.split('/').some(part => !part || part.startsWith('.') || /^(private|privado)$/i.test(part) || !segment.test(part));
}

export function safeLocalFiles({ fail, maxBytes, tempPrefix }) {
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode;
  const inside = (root, path) => { const rel = relative(root, path); return !!rel && !rel.startsWith('..') && !isAbsolute(rel); };
  // Snapshot every existing component and reject symlinks/hardlinked files. A
  // second check binds an opened fd and its parents to the authorized identities.
  function chain(root, path) {
    const base = resolve(root);
    if (base !== path && !inside(base, path)) fail('path-invalid');
    const paths = [base]; let current = base;
    for (const part of relative(base, path).split(sep).filter(Boolean)) { current = join(current, part); paths.push(current); }
    const identities = [];
    for (let i = 0; i < paths.length; i++) {
      let stat;
      try { stat = lstatSync(paths[i]); } catch (error) { if (error.code === 'ENOENT') return { paths, identities }; throw error; }
      if (stat.isSymbolicLink()) fail('symlink-blocked');
      if (i < paths.length - 1 && !stat.isDirectory()) fail('path-invalid');
      if (stat.isFile() && stat.nlink !== 1) fail('hardlink-blocked');
      identities.push({ dev: stat.dev, ino: stat.ino, mode: stat.mode });
    }
    return { paths, identities };
  }
  function assertChain(root, path, previous, fdStat = null) {
    const actual = chain(root, path);
    if (actual.identities.length !== previous.identities.length
      || actual.identities.some((entry, i) => !same(entry, previous.identities[i]))
      || (fdStat && !same(fdStat, previous.identities.at(-1)))) fail('identity-changed');
  }
  function readBounded(root, path, { optional = false, max = maxBytes } = {}) {
    let fd;
    try {
      const authorized = chain(root, path);
      if (authorized.identities.length < authorized.paths.length) {
        if (optional) return { text: '', hash: null, mode: 0o600, identity: authorized };
        fail('file-missing');
      }
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd); assertChain(root, path, authorized, stat);
      if (!stat.isFile() || stat.nlink !== 1) fail('file-invalid');
      if (stat.size > max) fail('file-too-large');
      const bytes = Buffer.alloc(max + 1); let used = 0;
      while (used < bytes.length) { const size = readSync(fd, bytes, used, bytes.length - used, null); if (!size) break; used += size; }
      assertChain(root, path, authorized, fstatSync(fd));
      if (used > max) fail('file-too-large');
      const buffer = bytes.subarray(0, used);
      if (buffer.includes(0)) fail('file-binary');
      let text;
      // Preserve BOM and CRLF bytes exactly for manual content and snapshots.
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer); } catch { fail('file-encoding-invalid'); }
      return { text, hash: sha256Hex(buffer), mode: stat.mode & 0o777, identity: authorized };
    } catch (error) {
      if (error.code === 'ELOOP') fail('symlink-blocked');
      if (error.code === 'ENOENT') fail('identity-changed');
      throw error;
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  // `mode` defaults to private runtime folders; vault folders pass 0o777 and
  // get what the umask gives any folder the owner creates.
  function secureDirectory(root, path, mode = 0o700) {
    const before = chain(root, path);
    for (let i = before.identities.length; i < before.paths.length; i++) {
      const parent = dirname(before.paths[i]); const authorized = chain(root, parent);
      try { mkdirSync(before.paths[i], { mode }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      assertChain(root, parent, authorized);
      const stat = lstatSync(before.paths[i]);
      if (stat.isSymbolicLink() || !stat.isDirectory()) fail('symlink-blocked');
    }
    const stat = lstatSync(path);
    if (!stat.isDirectory()) fail('path-invalid');
  }
  function writeExclusive(root, path, text, mode = 0o600) {
    const parent = dirname(path); const authorized = chain(root, parent); let fd;
    try {
      fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
      assertChain(root, parent, authorized);
      const bytes = Buffer.from(text); let used = 0;
      while (used < bytes.length) used += writeSync(fd, bytes, used, bytes.length - used);
      fsyncSync(fd); assertChain(root, parent, authorized);
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  function atomic(root, path, text, mode = 0o600, beforeCommit = () => {}) {
    const temporary = join(dirname(path), `${tempPrefix}${randomUUID()}.tmp`);
    try {
      writeExclusive(root, temporary, text, mode);
      const authorized = chain(root, dirname(path));
      beforeCommit(); assertChain(root, dirname(path), authorized);
      renameSync(temporary, path);
    } finally { try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  return { chain, assertChain, readBounded, secureDirectory, writeExclusive, atomic };
}
