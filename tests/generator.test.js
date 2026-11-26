import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, rmSync, readFileSync, existsSync, statSync, mkdirSync, writeFileSync, readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from '../src/generator.js';
import { validTokenFormat } from '../src/auth.js';

function sandbox() {
  const cwd = mkdtempSync(join(tmpdir(), 'rennari-gen-'));
  const io = { cwd, stdout: (s) => { io.out += s; }, stderr: (s) => { io.err += s; }, out: '', err: '' };
  return { cwd, io, done: () => rmSync(cwd, { recursive: true, force: true }) };
}

function walk(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else out.push(p.slice(base.length + 1).split('\\').join('/'));
  }
  return out.sort();
}

const LITE_FILES = ['.gitignore', 'README.md', 'config.example.js', 'config.js', 'package.json', 'server.js'];
const APP_FILES = [
  '.gitignore', 'README.md', 'config.example.js', 'config.js', 'package.json', 'server.js',
  'src/app.js', 'src/config.js', 'src/events/chat.js', 'src/events/index.js', 'src/events/system.js',
];

for (const [type, expected] of [['lite', LITE_FILES], ['app', APP_FILES]]) {
  test(`--${type} creates the expected files`, async () => {
    const s = sandbox();
    try {
      assert.equal(await run([`--${type}`, 'demo'], s.io), 0);
      assert.deepEqual(walk(join(s.cwd, 'demo')), expected);
      assert.match(s.io.out, /cd demo/);
    } finally { s.done(); }
  });

  test(`--${type} writes a private config.js with a valid random token`, async () => {
    const s = sandbox();
    try {
      await run([`--${type}`, 'demo'], s.io);
      const dir = join(s.cwd, 'demo');
      const cfg = readFileSync(join(dir, 'config.js'), 'utf8');
      const token = /TOKEN_APP: '([^']+)'/.exec(cfg)[1];
      assert.ok(validTokenFormat(token));
      assert.match(readFileSync(join(dir, 'config.example.js'), 'utf8'), /TOKEN_APP: 'CHANGE_ME'/);
      if (process.platform !== 'win32') {
        assert.equal(statSync(join(dir, 'config.js')).mode & 0o077, 0);
      }
      for (const f of walk(dir).filter((p) => p !== 'config.js')) {
        assert.equal(readFileSync(join(dir, f), 'utf8').includes(token), false, `${f} leaks the token`);
      }
      assert.equal(s.io.out.includes(token), false);
    } finally { s.done(); }
  });

  test(`--${type} leaves no template markers and every .js file parses`, async () => {
    const s = sandbox();
    try {
      await run([`--${type}`, 'Demo_App'], s.io);
      const dir = join(s.cwd, 'Demo_App');
      for (const f of walk(dir)) {
        const text = readFileSync(join(dir, f), 'utf8');
        assert.doesNotMatch(text, /__[A-Z_]+__|__PART_/, `${f} has an unreplaced marker`);
        if (f.endsWith('.js')) {
          const r = spawnSync(process.execPath, ['--check', join(dir, f)], { encoding: 'utf8' });
          assert.equal(r.status, 0, `${f}: ${r.stderr}`);
        }
      }
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      assert.equal(pkg.name, 'demo_app');
      assert.equal(pkg.type, 'module');
      assert.ok(Object.keys(pkg.dependencies)[0]);
    } finally { s.done(); }
  });

  test(`--${type} never replaces an existing destination`, async () => {
    const s = sandbox();
    try {
      mkdirSync(join(s.cwd, 'demo'));
      writeFileSync(join(s.cwd, 'demo', 'keep.txt'), 'mine');
      assert.equal(await run([`--${type}`, 'demo'], s.io), 1);
      assert.match(s.io.err, /already exists/);
      assert.deepEqual(walk(join(s.cwd, 'demo')), ['keep.txt']);
    } finally { s.done(); }
  });
}

test('default names', async () => {
  const s = sandbox();
  try {
    await run(['--lite'], s.io);
    await run(['--app'], s.io);
    assert.ok(existsSync(join(s.cwd, 'rennari_lite', 'server.js')));
    assert.ok(existsSync(join(s.cwd, 'rennari_app', 'src', 'app.js')));
  } finally { s.done(); }
});

test('invalid names are refused and create nothing', async () => {
  const s = sandbox();
  try {
    for (const bad of ['../x', 'a b', '1abc', '', '-x', 'a/b', 'x'.repeat(81)]) {
      assert.equal(await run(['--lite', bad], s.io), 2, `name '${bad}'`);
    }
    assert.deepEqual(readdirSync(s.cwd), []);
  } finally { s.done(); }
});

test('unknown flags and extra arguments print usage and return 2', async () => {
  const s = sandbox();
  try {
    assert.equal(await run(['--nope'], s.io), 2);
    assert.equal(await run([], s.io), 2);
    assert.equal(await run(['--lite', 'a', 'b'], s.io), 2);
    assert.match(s.io.err, /Usage:/);
  } finally { s.done(); }
});

test('--help and --version succeed', async () => {
  const s = sandbox();
  try {
    assert.equal(await run(['--help'], s.io), 0);
    assert.match(s.io.out, /--lite/);
    assert.equal(await run(['--version'], s.io), 0);
    assert.match(s.io.out, /rennari-server \d+\.\d+\.\d+/);
  } finally { s.done(); }
});

test('two runs produce different tokens', async () => {
  const s = sandbox();
  try {
    await run(['--lite', 'a'], s.io);
    await run(['--lite', 'b'], s.io);
    const t = (n) => /TOKEN_APP: '([^']+)'/.exec(readFileSync(join(s.cwd, n, 'config.js'), 'utf8'))[1];
    assert.notEqual(t('a'), t('b'));
  } finally { s.done(); }
});
