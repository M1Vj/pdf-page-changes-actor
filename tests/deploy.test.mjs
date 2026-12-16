import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deploy } from '../scripts/deploy.mjs';

const sha = 'd'.repeat(40);
const valid = { id: 'stage1', gitCommitId: sha, status: 'SUCCEEDED', imageDigest: 'digest' };

test('A verified staging build can advance latest only after another green main check', async () => {
  const calls = [];
  const api = async (path, method, body) => {
    calls.push(method ?? 'GET');
    if (method === 'POST') {
      assert.match(path, /^\/acts\/m1vj~pdf-page-changes\/builds\?version=1.0&tag=staging&/);
      return { id: valid.id, status: 'RUNNING' };
    }
    if (!method) {
      assert.equal(path, '/actor-builds/stage1');
      return valid;
    }
    assert.deepEqual(body, { taggedBuilds: { latest: { buildId: 'stage1' } } });
    return body;
  };
  const id = await deploy(sha, api, async value => { assert.equal(value, sha); calls.push('CI'); }, async () => {});
  assert.equal(id, valid.id);
  assert.deepEqual(calls, ['CI', 'POST', 'GET', 'CI', 'PUT']);
});

test('Wrong SHA, missing digest, failed or obsolete builds never promote. A mismatched promotion fails', async () => {
  for (const fault of [{ gitCommitId: 'a'.repeat(40) }, { imageDigest: ' ' }, { status: 'FAILED' }, { stale: true }]) {
    let checks = 0;
    let writes = 0;
    const api = async (_, method) => {
      if (method === 'PUT') writes++;
      return { ...valid, ...fault };
    };
    await assert.rejects(deploy(sha, api, async () => {
      if (++checks === 2 && fault.stale) throw new Error('main changed');
    }));
    assert.equal(writes, 0);
  }
  await assert.rejects(deploy(sha, async () => valid, async () => {}), /Latest build verification/);
});
