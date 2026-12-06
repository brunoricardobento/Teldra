'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PonteGoogleDrive } = require('../src/gdrive');

function makeResp(status, body, headers = {}) {
  const txt = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k) => headers[String(k).toLowerCase()] ?? null,
    },
    text: async () => txt,
    json: async () => JSON.parse(txt),
  };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-gd-test-'));
  try {
    // 1. Retry on 403 Quota exceeded (rclone shared project 202264815644) -> succeeds on 3rd attempt
    {
      let calls = 0;
      const sleeps = [];
      const gd = new PonteGoogleDrive({
        dadosDir: tmpDir,
        fetchImpl: async () => {
          calls++;
          if (calls < 3) {
            return makeResp(403, {
              error: {
                code: 403,
                message: "Quota exceeded for quota metric 'Queries' and limit 'Previous quota: Requests per minute' of service 'drive.googleapis.com' for consumer 'project_number:202264815644'.",
                errors: [{ reason: 'rateLimitExceeded' }],
              },
            });
          }
          return makeResp(200, { startPageToken: '42' });
        },
      });
      gd.connectFromRcloneToken({ access_token: 'tok1', refresh_token: 'ref1', expiry: new Date(Date.now() + 3600000).toISOString() });
      gd._sleep = async (ms) => { sleeps.push(ms); };

      const res = await gd._apiJson('https://www.googleapis.com/drive/v3/changes/startPageToken');
      assert.strictEqual(res.startPageToken, '42');
      assert.strictEqual(calls, 3);
      assert.strictEqual(sleeps.length, 2);
      assert.ok(sleeps[1] >= sleeps[0], 'exponential backoff should increase');
    }

    // 2. Exhausted quota retries -> throws EQUOTA with helpful PT-PT message
    {
      let calls = 0;
      const gd = new PonteGoogleDrive({
        dadosDir: tmpDir,
        fetchImpl: async () => {
          calls++;
          return makeResp(429, {
            error: {
              code: 429,
              message: "Quota exceeded for quota metric 'Queries' ... 'project_number:202264815644'.",
            },
          }, { 'retry-after': '2' });
        },
      });
      gd.connectFromRcloneToken({ access_token: 'tok1', refresh_token: 'ref1', expiry: new Date(Date.now() + 3600000).toISOString() });
      gd._sleep = async () => {};

      let err = null;
      try {
        await gd._apiJson('https://www.googleapis.com/drive/v3/changes/startPageToken');
      } catch (e) {
        err = e;
      }
      assert.ok(err, 'should throw after max retries');
      assert.strictEqual(err.code, 'EQUOTA');
      assert.ok(/cliente público partilhado \(rclone\)/i.test(err.message));
      assert.strictEqual(calls, 3); // 1 initial + 2 retries (fast fail for retired shared rclone client)
    }

    // 3. HTTP 401 -> refreshes token once and retries
    {
      let calls = 0;
      let refreshed = 0;
      const gd = new PonteGoogleDrive({
        dadosDir: tmpDir,
        fetchImpl: async (url, opts) => {
          calls++;
          if (opts.headers.Authorization === 'Bearer stale') {
            return makeResp(401, { error: { message: 'Invalid Credentials' } });
          }
          return makeResp(200, { ok: true });
        },
      });
      gd.connectFromRcloneToken({ access_token: 'stale', refresh_token: 'ref1', expiry: new Date(Date.now() + 3600000).toISOString() });
      gd.tokenRefresher = async () => {
        refreshed++;
        gd.auth.accessToken = 'fresh';
        gd.auth.expiryDate = Date.now() + 3600000;
        return 'fresh';
      };

      const res = await gd._apiJson('https://www.googleapis.com/drive/v3/about');
      assert.strictEqual(res.ok, true);
      assert.strictEqual(calls, 2);
      assert.strictEqual(refreshed, 1);
    }

    // 4. HTTP 404 -> does NOT retry, throws ENOENT immediately
    {
      let calls = 0;
      const gd = new PonteGoogleDrive({
        dadosDir: tmpDir,
        fetchImpl: async () => {
          calls++;
          return makeResp(404, { error: { message: 'File not found' } });
        },
      });
      gd.connectFromRcloneToken({ access_token: 'tok1', refresh_token: 'ref1', expiry: new Date(Date.now() + 3600000).toISOString() });

      let err = null;
      try {
        await gd._apiJson('https://www.googleapis.com/drive/v3/files/nope');
      } catch (e) {
        err = e;
      }
      assert.strictEqual(calls, 1);
      assert.strictEqual(err.code, 'ENOENT');
    }

    console.log('✓ Todos os testes gdrive-retry passaram!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
