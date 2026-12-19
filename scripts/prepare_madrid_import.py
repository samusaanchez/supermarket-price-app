#!/usr/bin/env python3
"""Prepara candidatos de Madrid para revisión, sin escribir en PostgreSQL."""

import argparse
from collections import Counter, defaultdict
from datetime import date, datetime
from itertools import combinations
import json
import math
from pathlib import Path

from pyproj import Transformer

from preview_madrid_stores import ALIASES, normalizar_rotulo, preview


CRS_SOURCE = 'https://geoportal.madrid.es/IDEAM_WBGEOPORTAL/dataset.iam?id=aea6e94a-eb4c-11ee-95fd-c8e265887098'
EXTENT_SOURCE = 'https://sigma.madrid.es/hosted/rest/services/GEOPORTAL/LOCALES/MapServer'
# Rounded outward from the official initial map extent. This is a sanity check,
# not the municipal boundary or a substitute for reviewing an address.
EXTENT = (405055, 4460726, 475732, 4501206)
NEARBY_METERS = 50
NOVEMBER_2026_SOURCE = ('https://datos.madrid.es/dataset/209548-0-censo-locales-historico/'
                        'resource/209548-881-censo-locales-historico')
NOVEMBER_2026_LOAD = '09/12/2026'
COORDINATE_TRANSITION = date(2017, 9, 15)


def source_for_snapshot(summary, snapshot):
    if snapshot == 'vigente':
        dates = summary['fechas_carga']
        if len(dates) != 1 or summary['filas_sin_fecha_carga'] != 0:
            raise ValueError('La conversión ETRS89 requiere una sola fecha de carga, sin filas sin fecha.')
        try:
            load = datetime.strptime(dates[0], '%d/%m/%Y').date()
        except ValueError as exc:
            raise ValueError('Fecha de carga del censo no válida.') from exc
        # The municipal document identifies the transition day, not a version
        # within that day. Never assume which CRS an undated or boundary load uses.
        if load.strftime('%d/%m/%Y') != dates[0] or load <= COORDINATE_TRANSITION:
            raise ValueError('La conversión ETRS89 requiere una carga posterior al 15/09/2017.')
        return summary['fuente']
    if snapshot != 'historico-2026-11':
        raise ValueError('Recurso del histórico no verificado para este piloto.')
    if summary['fechas_carga'] != [NOVEMBER_2026_LOAD] or summary['filas_sin_fecha_carga'] != 0:
        raise ValueError('El histórico de noviembre de 2026 debe traer una sola fecha de carga, 09/12/2026.')
    return NOVEMBER_2026_SOURCE


def prepare(candidates, existing):
    to_wgs84 = Transformer.from_crs(25830, 4326, always_xy=True)
    to_utm = Transformer.from_crs(4326, 25830, always_xy=True)
    nearby = defaultdict(set)
    census_by_chain = defaultdict(list)
    out = []
    rejected = []
    for place in candidates:
        x, y = place['x_utm'], place['y_utm']
        if not (EXTENT[0] <= x <= EXTENT[2] and EXTENT[1] <= y <= EXTENT[3]):
            rejected.append(place['id_local'])
            continue
        lng, lat = to_wgs84.transform(x, y, errcheck=True)
        out.append({**place, 'lat': round(lat, 6), 'lng': round(lng, 6)})
        census_by_chain[place['cadena']].append((place, normalizar_rotulo(place['direccion'])))

    # Only same-chain pairs can be census duplicates. Normalize once per row,
    # without changing its address, exact chain key or position in the output.
    for group in census_by_chain.values():
        for (a, address_a), (b, address_b) in combinations(group, 2):
            if (address_a == address_b or
                    math.hypot(a['x_utm'] - b['x_utm'], a['y_utm'] - b['y_utm']) <= NEARBY_METERS):
                nearby[a['id_local']].add(b['id_local'])
                nearby[b['id_local']].add(a['id_local'])

    existing_locations = []
    for store in existing:
        lat, lng = float(store['lat']), float(store['lng'])
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise ValueError('Coordenadas no válidas en el archivo de tiendas existentes')
        x, y = to_utm.transform(lng, lat, errcheck=True)
        chain = ALIASES.get(normalizar_rotulo(store['cadena'] or ''))
        existing_locations.append((store['id'], chain, x, y))

    for row in out:
        row['posibles_duplicados_censo'] = sorted(nearby[row['id_local']])
        row['posibles_coincidencias_bd'] = [
            {'id': store_id, 'distancia_m': round(distance, 1)}
            for store_id, chain, x, y in existing_locations
            if (distance := math.hypot(row['x_utm'] - x, row['y_utm'] - y)) <= NEARBY_METERS
            and (chain == row['cadena'] or chain is None or distance <= 5)
        ]
        row['revision'] = 'pendiente'

    summary = {
        'crs_origen': 'EPSG:25830', 'crs_destino': 'EPSG:4326',
        'metadatos_crs': CRS_SOURCE, 'fuente_limite_aproximado': EXTENT_SOURCE,
        'transformados': len(out), 'por_cadena': dict(sorted(Counter(r['cadena'] for r in out).items())),
        'identificador_externo_propuesto': 'id_local del Ayuntamiento, separado de supermercados.id',
        'fuera_del_limite_aproximado': rejected,
        'locales_con_posibles_duplicados': sum(bool(v) for v in nearby.values()),
        'coincidencias_bd_comprobadas': len(existing_locations),
        'locales_con_posibles_coincidencias_bd': sum(bool(r['posibles_coincidencias_bd']) for r in out),
        'listo_para_importar': False,
    }
    return summary, out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('csv', type=Path, help='CSV municipal de Actividades')
    parser.add_argument('--existing', type=Path, help='JSON local con [{id,cadena,lat,lng}]')
    parser.add_argument('--include-candidates', action='store_true')
    parser.add_argument('--snapshot', choices=('vigente', 'historico-2026-11'), default='vigente',
                        help='Identifica la procedencia; el histórico solo sirve para comparación')
    args = parser.parse_args()
    try:
        with args.csv.open(encoding='utf-8-sig', newline='') as stream:
            source, candidates = preview(stream)
        source['fuente'] = source_for_snapshot(source, args.snapshot)
        existing = json.loads(args.existing.read_text(encoding='utf-8')) if args.existing else []
        if not isinstance(existing, list):
            raise ValueError('La exportación de tiendas existentes debe ser un array JSON')
        summary, rows = prepare(candidates, existing)
    except (OSError, KeyError, ValueError, TypeError, RuntimeError) as exc:
        parser.exit(1, f'No se completó la preparación: {exc}\n')
    summary.update({k: source[k] for k in ('fuente', 'atribucion', 'licencia_datos', 'fechas_carga', 'filas_sin_fecha_carga')})
    if args.include_candidates:
        summary['sucursales'] = rows
    print(json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
