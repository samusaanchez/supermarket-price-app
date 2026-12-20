const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { Client } = require('pg');
const { importStores, inputRows } = require('../scripts/importMadridStores');

const SOURCE = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales';
const proof = (id_local) => ({ id_local, aprobado: true, evidencia_url: 'https://www.lidl.es/s/es-ES/tiendas/madrid/' });
const candidate = (id_local, lat, lng) => ({ id_local, lat, lng, cadena: 'Lidl', direccion: `Calle Ficticia ${id_local}` });
const input = (...sucursales) => ({ fuente: SOURCE, crs_destino: 'EPSG:4326', fechas_carga: ['16/12/2026'], filas_sin_fecha_carga: 0, sucursales });

const DB = process.env.MADRID_IMPORT_TEST_DB;

test('Madrid import requires explicit review and official source for the same chain', async () => {
  const row = candidate('9001', 40.4, -3.7);
  const client = { query: () => { throw new Error('SQL should not run'); } };
  await assert.rejects(importStores(client, input(row), [{ ...proof('9001'), aprobado: false }]), /aprobado/);
  await assert.rejects(importStores(client, input(row), [{ ...proof('9001'), evidencia_url: 'https://www.dia.es' }]), /dominio oficial/);
});

test('Madrid preflight keeps each review bound to the exact literal census identifier', () => {
  const selected = candidate('09001', 40.41001, -3.71001);
  const other = candidate('9001', 40.41002, -3.71002);
  const source = input(other, selected);
  const review = { ...proof(selected.id_local), direccion: other.direccion, lat: other.lat, lng: other.lng };
  assert.deepEqual(inputRows(source, [review]), [{ ...selected,
    evidencia_url: review.evidencia_url, observado_el: '2026-12-16',
  }]);
  assert.deepEqual(inputRows(source, [proof(other.id_local)]).map(({ id_local, direccion }) => [id_local, direccion]),
    [[other.id_local, other.direccion]]);
  assert.throws(() => inputRows(input(other), [review]), /Fila del censo no válida/);
  assert.throws(() => inputRows(source, [{ ...review, id_local: 9001 }]), /id_local único/);
});

test('duplicate municipal identifiers fail preflight without an SQL write', async () => {
  const candidateA = candidate('9101', 40.415, -3.700);
  const candidateB = { ...candidateA, direccion: 'Calle Ficticia 12' };
  const client = { query: () => { throw new Error('SQL should not run'); } };
  await assert.rejects(importStores(client, input(candidateA, candidateB), [proof('9101')]), /Identificador municipal repetido/);
  await assert.rejects(importStores(client, input(candidateA), [proof('9101'), proof('9101')]), /id_local único/);
});

test('census preflight distinguishes a leap day, an impossible day and conflicting snapshot dates', async () => {
  const source = input(candidate('9102', 40.415, -3.7));
  const reviews = [proof('9102')];
  const noWrite = { query: () => { throw new Error('SQL should not run'); } };
  await assert.rejects(importStores(noWrite, { ...source, fechas_carga: ['29/02/2025'] }, reviews), /Fecha censal no válida/);
  await assert.rejects(importStores(noWrite, { ...source, fechas_carga: ['01/03/2024', '02/03/2024'] }, reviews), /fecha única/);
  let began = false;
  const reads = { query: async (sql) => { if (sql === 'BEGIN READ ONLY') began = true; return { rows: [] }; } };
  const report = await importStores(reads, { ...source, fechas_carga: ['29/02/2024'] }, reviews);
  assert.equal(began, true);
  assert.equal(report.decisions[0].estado, 'se_insertaria_inactivo');
});

test('Madrid import preflight refuses old and ambiguous ETRS89 load dates before SQL', async () => {
  const source = input(candidate('9103', 40.415, -3.7));
  const reviewed = [proof('9103')];
  const noSql = { query: () => { throw new Error('SQL should not run'); } };
  for (const date of ['14/09/2017', '15/09/2017']) {
    const ambiguous = { ...source, fechas_carga: [date] };
    assert.throws(() => inputRows(ambiguous, reviewed), /posterior al 15\/09\/2017/);
    await assert.rejects(importStores(noSql, ambiguous, reviewed, { apply: true }), /posterior al 15\/09\/2017/);
  }
  assert.equal(inputRows({ ...source, fechas_carga: ['16/09/2017'] }, reviewed)[0].observado_el, '2017-09-16');
  assert.equal(inputRows(source, reviewed)[0].observado_el, '2026-12-16');
});

test('Madrid import requires explicit coverage of load dates before any query', async () => {
  const source = input(candidate('9104', 40.415, -3.7));
  const reviewed = [proof('9104')];
  const noSql = { query: () => { throw new Error('SQL should not run'); } };
  for (const value of [undefined, null, '0', 1]) {
    const ambiguous = { ...source, filas_sin_fecha_carga: value };
    for (const apply of [false, true]) {
      await assert.rejects(importStores(noSql, ambiguous, reviewed, { apply }), /fecha de carga/);
    }
  }
  assert.equal(inputRows(source, reviewed)[0].observado_el, '2026-12-16');
});

test('Madrid import rejects coerced load-date containers before SQL', async () => {
  const preview = input(candidate('9104', 40.415, -3.7));
  const reviewed = [proof('9104')];
  const noSql = { query: () => { throw new Error('SQL should not run'); } };
  for (const dates of [[['16/12/2026']], { 0: '16/12/2026', length: 1 }, '16/12/2026', [null], []]) {
    await assert.rejects(importStores(noSql, { ...preview, fechas_carga: dates }, reviewed, { apply: true }), /fecha única/);
  }
  assert.equal(inputRows(preview, reviewed)[0].observado_el, '2026-12-16');
});

test('Madrid pilot is read-only by default, idempotent, and preserves existing stores', {
  skip: !DB && 'Configura MADRID_IMPORT_TEST_DB con un PostgreSQL de pruebas',
}, async (t) => {
  const client = new Client({ connectionString: DB });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE supermercados (
      id SERIAL PRIMARY KEY, nombre text, cadena text, lat decimal, lng decimal, direccion text,
      activo boolean NOT NULL
    );
    CREATE TEMP TABLE supermercado_fuentes (
      fuente text, identificador text, supermercado_id int NOT NULL REFERENCES supermercados,
      fuente_url text, evidencia_url text, observado_el date,
      PRIMARY KEY (fuente, identificador), UNIQUE (fuente, supermercado_id)
    );
    SET search_path TO pg_temp, pg_catalog;
    INSERT INTO supermercados (nombre,cadena,lat,lng,direccion,activo)
      VALUES ('No modificar','Lidl',40.41,-3.71,'Aportación existente',true);`);

  const preview = input(candidate('9001', 40.4, -3.7), candidate('9002', 40.41002, -3.71002),
    candidate('9003', 40.42002, -3.72002), candidate('9004', 40.42003, -3.72003));
  const reviews = ['9001', '9002', '9003', '9004'].map(proof);
  const contested = { ...candidate('9005', 40.43, -3.73), posibles_duplicados_censo: ['9006'] };
  const sameAddress = { ...candidate('9006', 40.44, -3.74), direccion: contested.direccion };
  for (const [knownPreview, ids] of [[preview, ['9003', '9004']], [input(contested, sameAddress), ['9005', '9006']]]) {
    for (const apply of [false, true]) {
      const guarded = await importStores(client, knownPreview, [proof(ids[0])], { apply });
      assert.deepEqual(guarded.decisions, [{ id_local: ids[0], estado: 'revision_por_proximidad', coincidencias: [ids[1]] }]);
    }
  }
  assert.equal((await client.query('SELECT count(*)::int AS n FROM supermercados')).rows[0].n, 1);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM supermercado_fuentes')).rows[0].n, 0);
  const dry = await importStores(client, preview, reviews);
  assert.equal(dry.simulation, true);
  assert.deepEqual(dry.decisions.map((v) => v.estado), ['se_insertaria_inactivo', 'revision_por_proximidad', 'revision_por_proximidad', 'revision_por_proximidad']);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM supermercados')).rows[0].n, 1);
  const first = await importStores(client, preview, reviews, { apply: true });
  assert.equal(first.decisions[0].estado, 'insertado_inactivo');
  assert.equal(first.decisions[1].estado, 'revision_por_proximidad');
  assert.equal(first.decisions[2].estado, 'revision_por_proximidad');
  assert.equal(first.decisions[3].estado, 'revision_por_proximidad');
  const second = await importStores(client, preview, reviews, { apply: true });
  assert.equal(second.decisions[0].estado, 'ya_vinculado');
  assert.equal(second.decisions[0].supermercado_id, first.decisions[0].supermercado_id);
  assert.deepEqual((await client.query('SELECT nombre, activo FROM supermercados ORDER BY id')).rows, [
    { nombre: 'No modificar', activo: true },
    { nombre: 'Lidl · Calle Ficticia 9001', activo: false },
  ]);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM supermercado_fuentes')).rows[0].n, 1);
});

test('Madrid CLI refuses unreadable candidate or review files before connecting', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'madrid-preflight-encoding-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const candidates = path.join(dir, 'candidatos.json');
  const reviews = path.join(dir, 'revisados.json');
  const candidateBytes = Buffer.from(JSON.stringify(input({ ...candidate('9111', 40.415, -3.7), direccion: 'Calle Ficción 18' })));
  const reviewBytes = Buffer.from(JSON.stringify([{ ...proof('9111'), nota: 'Ficción' }]));
  function damaged(bytes) {
    const copy = Buffer.from(bytes);
    const at = copy.indexOf(Buffer.from('ó'));
    assert.ok(at >= 0);
    copy[at + 1] = 0x28;
    return copy;
  }
  let connections = 0;
  const server = createServer((socket) => { connections++; socket.destroy(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const run = (apply = false) => promisify(execFile)(process.execPath,
    [path.join(__dirname, '../scripts/importMadridStores.js'), candidates, reviews, ...(apply ? ['--apply'] : [])],
    { env: { ...process.env, MADRID_IMPORT_DB: `postgresql://test@127.0.0.1:${server.address().port}/madrid_synthetic` }, timeout: 5000 });
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const cases = [[damaged(candidateBytes), reviewBytes], [candidateBytes, damaged(reviewBytes)],
    [Buffer.concat([bom, candidateBytes]), reviewBytes], [candidateBytes, Buffer.concat([bom, reviewBytes])]];
  for (const [candidateInput, reviewInput] of cases) {
    writeFileSync(candidates, candidateInput);
    writeFileSync(reviews, reviewInput);
    for (const apply of [false, true]) {
      await assert.rejects(run(apply), (err) => {
        assert.equal(err.code, 1);
        assert.equal(err.stdout, '');
        assert.equal(connections, 0, 'El programa no debe intentar conectarse a PostgreSQL');
        assert.match(err.stderr, /Archivo JSON local no válido/);
        assert.doesNotMatch(err.stderr, /Ficción|candidatos\.json|revisados\.json/);
        return true;
      });
    }
  }
  writeFileSync(candidates, candidateBytes);
  writeFileSync(reviews, reviewBytes);
  await assert.rejects(run()); // The local canary is not a PostgreSQL server.
  assert.equal(connections, 1, 'El control válido sí debe llegar al paso de conexión');
});
