import unittest

from pyproj import Transformer

from prepare_madrid_import import prepare


def candidate(ident, x=440355.59, y=4472282.53, chain='Alcampo', address='Paseo de Prueba 1'):
    return {'id_local': ident, 'cadena': chain, 'distrito': 'Prueba',
            'direccion': address, 'x_utm': x, 'y_utm': y}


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

    def test_matches_existing_using_lat_lng_and_flags_nonempty_result(self):
        row = candidate('1', chain='Carrefour')
        transform = Transformer.from_crs(25830, 4326, always_xy=True)
        lng, lat = transform.transform(row['x_utm'] + 31, row['y_utm'])
        summary, rows = prepare([row], [{'id': 7, 'cadena': 'Carrefour Express', 'lat': lat, 'lng': lng}])
        self.assertEqual(summary['locales_con_posibles_coincidencias_bd'], 1)
        self.assertEqual(rows[0]['posibles_coincidencias_bd'], [{'id': 7, 'distancia_m': 31.0}])


if __name__ == '__main__':
    unittest.main()
