const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

// The temporary file contains the project's fictitious fixture, never a real receipt.
test('a confirmed receipt keeps its photo if sending the response fails', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'synthetic-receipt-response-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = `${randomUUID()}.png`;
  const location = path.join(directory, filename);
  const photo = await readFile(path.join(__dirname, 'ticket-synthetic.png'));
  await writeFile(location, photo, { flag: 'wx' });
  const pool = require('../src/db/pool');
  const { create } = require('../src/controllers/ticketsController');
  const ticketId = randomUUID();
  const owner = randomUUID();
  const query = t.mock.method(pool, 'query', async (_sql, params) => {
    assert.deepEqual(params, [owner, `/private-tickets/${filename}`]);
    return { rows: [{ id: ticketId, estado: 'pendiente', foto_url: params[1] }] };
  });
  const response = {
    status(code) { assert.equal(code, 201); return this; },
    json(body) {
      assert.equal(body.ticket.foto_url, `/api/v1/tickets/${ticketId}/foto`);
      throw new Error('synthetic output failure');
    },
  };
  await assert.rejects(create({ userId: owner, file: { filename, path: location, mimetype: 'image/png' } }, response),
    { message: 'synthetic output failure' });
  assert.deepEqual(await readFile(location), photo);
  assert.equal(query.mock.callCount(), 1);
});
