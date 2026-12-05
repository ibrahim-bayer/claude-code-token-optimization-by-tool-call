import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VERSION } from '../src/index.mjs';

const pkg = new URL('../package.json', import.meta.url);

test('VERSION equals package.json version (the MCP server reports it)', { skip: !fs.existsSync(pkg) && 'no package.json in this checkout' }, () => {
  assert.equal(VERSION, JSON.parse(fs.readFileSync(pkg, 'utf8')).version);
});
