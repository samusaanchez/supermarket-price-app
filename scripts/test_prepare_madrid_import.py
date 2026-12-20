import csv
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from pyproj import Transformer

from prepare_madrid_import import NOVEMBER_2026_SOURCE, prepare, source_for_snapshot
from preview_madrid_stores import REQUIRED_FIELDS, SOURCE, preview


def candidate(ident, x=440355.59, y=4472282.53, chain='Alcampo', address='Paseo de Prueba 1'):
    return {'id_local': ident, 'cadena': chain, 'distrito': 'Prueba',
            'direccion': address, 'x_utm': x, 'y_utm': y}


def preview_rows(rows):
    stream = io.StringIO()
    writer = csv.DictWriter(stream, delimiter=';', fieldnames=sorted(REQUIRED_FIELDS))
    writer.writeheader()
    writer.writerows(rows)
    stream.seek(0)
    return preview(stream)


class PrepareMadridImportTest(unittest.TestCase):
    def test_transforms_and_flags_same_chain_without_merging(self):
        a = candidate('1')
        b = candidate('2', x=a['x_utm'] + 20, address='Paseo de Prueba 2')
        c = candidate('3', x=a['x_utm'] + 40, chain='Dia')
        off = candidate('4', x=0)
        summary, rows = prepare([a, b, c, off], [])
        self.assertEqual(summary['transformados'], 3)
        self.assertEqual(summary['fuera_del_limite_aproximado'], ['4'])
        self.assertFalse(summary['listo_para_importar'])
        self.assertEqual(summary['locales_con_posibles_duplicados'], 2)
        self.assertEqual(rows[0]['posibles_duplicados_censo'], ['2'])
        self.assertEqual(rows[2]['posibles_duplicados_censo'], [])
        self.assertAlmostEqual(rows[0]['lat'], 40.39901, places=4)
        self.assertAlmostEqual(rows[0]['lng'], -3.70285, places=4)
        self.assertTrue(all(r['revision'] == 'pendiente' for r in rows))

    def test_candidate_pair_distance_and_address_are_only_checked_within_exact_chain(self):
        a = candidate('1', address='  Paseo Ficción 1 ')
        other_chain = candidate('2', chain='Dia', address='PASEO FICCION 1')
        exact_boundary = candidate('3', x=a['x_utm'] + 50, address='Paseo de Prueba 3')
        beyond_boundary = candidate('4', x=a['x_utm'] - 51, address='Paseo de Prueba 4')
        same_address_far_away = candidate('5', x=a['x_utm'] + 150, address='PASEO FICCION 1')
        summary, rows = prepare([other_chain, exact_boundary, beyond_boundary, a, same_address_far_away], [])
        self.assertEqual([(r['id_local'], r['posibles_duplicados_censo']) for r in rows],
                         [('2', []), ('3', ['1']), ('4', []), ('1', ['3', '5']), ('5', ['1'])])
        self.assertEqual(rows[3]['direccion'], a['direccion'])
        self.assertEqual(summary['locales_con_posibles_duplicados'], 3)
        self.assertFalse(summary['listo_para_importar'])

    def test_matches_existing_using_lat_lng_and_flags_nonempty_result(self):
        row = candidate('1', chain='Carrefour')
        transform = Transformer.from_crs(25830, 4326, always_xy=True)
        lng, lat = transform.transform(row['x_utm'] + 31, row['y_utm'])
        summary, rows = prepare([row], [{'id': 7, 'cadena': 'Carrefour Express', 'lat': lat, 'lng': lng}])
        self.assertEqual(summary['locales_con_posibles_coincidencias_bd'], 1)
        self.assertEqual(rows[0]['posibles_coincidencias_bd'], [{'id': 7, 'distancia_m': 31.0}])


    def test_multiple_activities_count_one_candidate_per_municipal_local(self):
        store = {'id_local': '9090001', 'id_epigrafe': '471102',
                 'id_situacion_local': '1', 'id_tipo_acceso_local': '1',
                 'rotulo': 'ALCAMPO', 'desc_distrito_local': 'Distrito ficticio',
                 'coordenada_x_local': '440355.59', 'coordenada_y_local': '4472282.53',
                 'clase_vial_edificio': 'PASEO', 'desc_vial_edificio': 'DE PRUEBA',
                 'num_edificio': '000010', 'fx_carga': '16/12/2026'}
        same_location = {**store, 'id_epigrafe': '471101'}
        related_activity = {**store, 'id_epigrafe': '472201'}
        for rows in ([store, same_location, related_activity],
                     [related_activity, same_location, store]):
            with self.subTest(rows=rows):
                summary, candidates = preview_rows(rows)
                self.assertEqual(summary['por_cadena'], {'Alcampo': 1})
                self.assertEqual(summary['motivos_revision'], {})
                self.assertEqual([(c['id_local'], c['direccion']) for c in candidates],
                                 [('9090001', 'PASEO DE PRUEBA 10')])

        # Two qualifying records for the same local disagree. Do not pick the
        # first/last row or turn the disagreement into a second candidate.
        conflicting = {**same_location, 'num_edificio': '000012'}
        for rows in ([store, related_activity, conflicting],
                     [conflicting, related_activity, store]):
            with self.subTest(rows=rows):
                summary, candidates = preview_rows(rows)
                self.assertEqual(candidates, [])
                self.assertEqual(summary['locales_fuera_de_la_previsualizacion'], 1)
                self.assertEqual(summary['motivos_revision'], {'registros_discrepantes': 1})

    def test_only_independent_entrances_produce_separate_candidates(self):
        # Local points on grouped or associated rows do not identify independent shops.
        street = {'id_local': '9090101', 'id_epigrafe': '471102',
                  'id_situacion_local': '1', 'id_tipo_acceso_local': '1',
                  'rotulo': 'ALCAMPO', 'desc_distrito_local': 'Distrito ficticio',
                  'coordenada_x_local': '440355.59', 'coordenada_y_local': '4472282.53',
                  'clase_vial_edificio': 'CALLE', 'desc_vial_edificio': 'EDIFICIO FICTICIO',
                  'num_edificio': '000010', 'fx_carga': '16/12/2026',
                  'desc_vial_acceso': 'ACCESO FICTICIO', 'num_acceso': '000020',
                  'coordenada_x_agrupacion': '440455.59', 'coordenada_y_agrupacion': '4472382.53'}
        grouped = {**street, 'id_local': '9090102', 'id_tipo_acceso_local': '2'}
        associated = {**street, 'id_local': '9090103', 'id_tipo_acceso_local': '12'}
        stream = io.StringIO()
        writer = csv.DictWriter(stream, delimiter=';', fieldnames=sorted(REQUIRED_FIELDS | street.keys()))
        writer.writeheader()
        writer.writerows([associated, street, grouped])
        stream.seek(0)
        summary, candidates = preview(stream)
        self.assertEqual(summary['motivos_revision'], {'sin_entrada_independiente': 2})
        self.assertEqual([(row['direccion'], row['x_utm'], row['y_utm']) for row in candidates],
                         [('CALLE EDIFICIO FICTICIO 10', 440355.59, 4472282.53)])

    def test_preview_reports_dates_even_on_excluded_rows(self):
        stream = io.StringIO()
        fields = sorted(REQUIRED_FIELDS)
        writer = csv.DictWriter(stream, delimiter=';', fieldnames=fields)
        writer.writeheader()
        writer.writerow({'id_situacion_local': '2', 'fx_carga': '09/12/2026'})
        writer.writerow({'id_situacion_local': '2', 'fx_carga': '10/12/2026'})
        writer.writerow({'id_situacion_local': '2'})
        stream.seek(0)
        summary, rows = preview(stream)
        self.assertEqual(rows, [])
        self.assertEqual(summary['fechas_carga'], ['09/12/2026', '10/12/2026'])
        self.assertEqual(summary['filas_sin_fecha_carga'], 1)
        with self.assertRaises(ValueError):
            source_for_snapshot(summary, 'historico-2026-11')

    def test_preview_cli_keeps_utf8_address_and_does_not_emit_a_partial_result(self):
        fields = sorted(REQUIRED_FIELDS)
        stream = io.StringIO()
        writer = csv.DictWriter(stream, delimiter=';', fieldnames=fields)
        writer.writeheader()
        writer.writerow(dict(id_local='9090201', id_epigrafe='471102', id_situacion_local='1',
                             id_tipo_acceso_local='1', rotulo='ALCAMPO', desc_distrito_local='Distrito ficticio',
                             coordenada_x_local='440355.59', coordenada_y_local='4472282.53',
                             clase_vial_edificio='PASEO', desc_vial_edificio='FICCIÓN', num_edificio='000010',
                             fx_carga='16/12/2026'))
        data = stream.getvalue().encode('utf-8-sig')
        self.assertIn(b'\r\n', data)
        cli = Path(__file__).with_name('preview_madrid_stores.py')
        with tempfile.TemporaryDirectory() as directory:
            pathname = Path(directory) / 'actividades-ficticias.csv'
            arguments = [sys.executable, str(cli), str(pathname), '--include-candidates']
            pathname.write_bytes(data)
            intact = subprocess.run(arguments, capture_output=True, text=True, encoding='utf-8', timeout=10)
            self.assertEqual(intact.returncode, 0, intact.stderr)
            self.assertEqual(intact.stderr, '')
            report = json.loads(intact.stdout)
            self.assertEqual(report['fechas_carga'], ['16/12/2026'])
            self.assertEqual([row['direccion'] for row in report['sucursales']], ['PASEO FICCIÓN 10'])
            pathname.write_bytes(data.replace('FICCIÓN'.encode(), b'FICCI\xffN'))
            damaged = subprocess.run(arguments, capture_output=True, text=True, encoding='utf-8', timeout=10)
            self.assertEqual(damaged.returncode, 1)
            self.assertEqual(damaged.stdout, '')
            self.assertIn('No se completó la previsualización', damaged.stderr)

    def test_preview_cli_distinguishes_quoted_fields_from_delimiters_and_record_breaks(self):
        fields = sorted(REQUIRED_FIELDS | {'notas_ficticias'})
        stream = io.StringIO()
        writer = csv.DictWriter(stream, delimiter=';', fieldnames=fields)
        writer.writeheader()
        place = dict(id_epigrafe='471102', id_situacion_local='1', id_tipo_acceso_local='1',
                     rotulo='ALCAMPO', desc_distrito_local='Distrito ficticio',
                     coordenada_x_local='440355.59', coordenada_y_local='4472282.53',
                     clase_vial_edificio='CALLE', desc_vial_edificio='FICCIÓN; TRAMO',
                     num_edificio='000010', fx_carga='16/12/2026')
        writer.writerow(dict(place, id_local='0001', notas_ficticias='Una nota\r\ncon otra línea'))
        writer.writerow(dict(place, id_local='0002', num_edificio='000012', notas_ficticias='Última nota'))
        cli = Path(__file__).with_name('preview_madrid_stores.py')
        with tempfile.TemporaryDirectory() as directory:
            pathname = Path(directory) / 'actividades-ficticias.csv'
            args = [sys.executable, str(cli), str(pathname), '--include-candidates']
            pathname.write_bytes(stream.getvalue().encode('utf-8-sig'))
            result = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report['candidatos'], 2)
            self.assertEqual(report['filas_sin_fecha_carga'], 0)
            self.assertEqual([(row['id_local'], row['direccion']) for row in report['sucursales']],
                             [('0001', 'CALLE FICCIÓN; TRAMO 10'), ('0002', 'CALLE FICCIÓN; TRAMO 12')])
            pathname.write_bytes((stream.getvalue() + '\"Nota sin cerrar\r\n').encode('utf-8-sig'))
            failed = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', timeout=10)
            self.assertEqual(failed.returncode, 1)
            self.assertEqual(failed.stdout, '')
            self.assertIn('No se completó la previsualización', failed.stderr)

    def test_preview_uses_the_comparison_identifier_format_without_normalizing_ids(self):
        place = dict(id_epigrafe='471102', id_situacion_local='1', id_tipo_acceso_local='1',
                     rotulo='ALCAMPO', desc_distrito_local='Distrito ficticio',
                     coordenada_x_local='440355.59', coordenada_y_local='4472282.53',
                     clase_vial_edificio='PASEO', desc_vial_edificio='DE PRUEBA', num_edificio='000010',
                     fx_carga='16/12/2026')
        for invalid_id in ('123', '1234567890123456', '９０９０２０１', '٩٠٩٠٢٠١'):
            with self.subTest(id=invalid_id), self.assertRaisesRegex(ValueError, 'id_local inválido'):
                preview_rows([dict(place, id_local=invalid_id)])
        expected = ['0001', '000000000000002']
        _, candidates = preview_rows([dict(place, id_local=ident) for ident in expected])
        self.assertEqual([item['id_local'] for item in candidates], sorted(expected))

    def test_preview_rejects_repeated_column_names(self):
        required = sorted(REQUIRED_FIELDS)
        for column in ('fx_carga', 'desc_vial_edificio', 'extra'):
            fields = required + ['extra', column]
            stream = io.StringIO(';'.join(fields) + '\n')
            with self.subTest(column=column), self.assertRaisesRegex(ValueError, 'columnas repetidas'):
                preview(stream)
        summary, candidates = preview(io.StringIO(';'.join(required + ['extra']) + '\n'))
        self.assertEqual(summary['fechas_carga'], [])
        self.assertEqual(candidates, [])

    def test_preview_still_checks_the_csv_shape_of_excluded_activities(self):
        fields = sorted(REQUIRED_FIELDS)
        row = {field: '' for field in fields}
        row.update(id_epigrafe=' 999999 ', id_situacion_local=' 2 ', fx_carga=' 16/12/2026 ')
        values = [row[field] for field in fields]
        for malformed in (values + ['extra'], values[:-1]):
            with self.subTest(columns=len(malformed)):
                stream = io.StringIO()
                writer = csv.writer(stream, delimiter=';')
                writer.writerow(fields)
                writer.writerow(malformed)
                stream.seek(0)
                with self.assertRaisesRegex(ValueError, 'Fila CSV incompleta o con columnas extra'):
                    preview(stream)
        summary, candidates = preview_rows([row])
        self.assertEqual(summary['fechas_carga'], ['16/12/2026'])
        self.assertEqual(summary['filas_sin_fecha_carga'], 0)
        self.assertEqual(candidates, [])

    def test_current_conversion_refuses_unestablished_coordinate_date(self):
        def metadata(*dates, missing=0):
            return {'fuente': SOURCE, 'fechas_carga': list(dates), 'filas_sin_fecha_carga': missing}
        for summary in [metadata('14/09/2017'), metadata('15/09/2017'),
                        metadata(), metadata('16/12/2026', missing=1),
                        metadata('16/12/2026','17/12/2026'), metadata('31/02/2026')]:
            with self.subTest(summary=summary), self.assertRaises(ValueError):
                source_for_snapshot(summary, 'vigente')
        self.assertEqual(source_for_snapshot(metadata('16/09/2017'), 'vigente'), SOURCE)
        self.assertEqual(source_for_snapshot(metadata('16/12/2026'), 'vigente'), SOURCE)

    def test_archive_uses_official_resource_and_enforces_load_date(self):
        input_summary = {'fuente': SOURCE, 'fechas_carga': ['09/12/2026'], 'filas_sin_fecha_carga': 0}
        self.assertEqual(source_for_snapshot(input_summary, 'vigente'), SOURCE)
        self.assertEqual(source_for_snapshot(input_summary, 'historico-2026-11'), NOVEMBER_2026_SOURCE)
        with self.assertRaises(ValueError):
            source_for_snapshot({**input_summary, 'fechas_carga': ['30/11/2026']}, 'historico-2026-11')


if __name__ == '__main__':
    unittest.main()
