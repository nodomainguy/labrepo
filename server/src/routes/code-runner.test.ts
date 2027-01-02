import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMatchingRuntime,
  normalizeSafeFilename,
  resolveRemoteLanguage,
  truncateOutput,
} from './code-runner.js';

test('resolveRemoteLanguage maps supported compiled/server extensions and rejects unknown ones', () => {
  assert.deepEqual(resolveRemoteLanguage('cpp'), { pistonLanguage: 'c++', defaultFilename: 'main.cpp' });
  assert.deepEqual(resolveRemoteLanguage('rs'), { pistonLanguage: 'rust', defaultFilename: 'main.rs' });
  assert.deepEqual(resolveRemoteLanguage('JAVA'), { pistonLanguage: 'java', defaultFilename: 'Main.java' });
  assert.deepEqual(resolveRemoteLanguage('sh'), { pistonLanguage: 'bash', defaultFilename: 'main.sh' });
  assert.equal(resolveRemoteLanguage('exe'), null);
  assert.equal(resolveRemoteLanguage(''), null);
});

test('findMatchingRuntime matches exact names and aliases', () => {
  const runtimes = [
    { language: 'gcc', version: '10.2.0', aliases: ['c', 'c++'] },
    { language: 'java', version: '15.0.2', aliases: [] },
  ];
  assert.equal(findMatchingRuntime(runtimes, 'java')?.version, '15.0.2');
  assert.equal(findMatchingRuntime(runtimes, 'c++')?.language, 'gcc');
  assert.equal(findMatchingRuntime(runtimes, 'rust'), null);
});

test('normalizeSafeFilename blocks traversal and preserves valid Java filenames', () => {
  assert.equal(normalizeSafeFilename('../../etc/passwd', 'main.c', 'c'), 'main.c');
  assert.equal(normalizeSafeFilename('solution.cpp', 'main.cpp', 'c++'), 'solution.cpp');
  assert.equal(normalizeSafeFilename('notjava.txt', 'Main.java', 'java'), 'Main.java');
  assert.equal(normalizeSafeFilename('Hello.java', 'Main.java', 'java'), 'Hello.java');
});

test('truncateOutput caps oversized stdout/stderr strings', () => {
  assert.equal(truncateOutput('hello', 10), 'hello');
  const capped = truncateOutput('a'.repeat(50), 10);
  assert.ok(capped.startsWith('aaaaaaaaaa'));
  assert.match(capped, /output truncated/i);
});
