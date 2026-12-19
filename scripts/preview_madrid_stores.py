#!/usr/bin/env python3
"""Previsualiza sucursales de Madrid capital: no descarga ni escribe en la BD.

Descarga manualmente el CSV Actividades (no Locales) del Ayuntamiento:
https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales

    python3 scripts/preview_madrid_stores.py actividades.csv
    python3 scripts/preview_madrid_stores.py actividades.csv --include-candidates

No es un censo verificado de sucursales ni contiene productos, precios o stock.
Las coordenadas UTM no deben pasarse como latitud/longitud a la API.
"""

import argparse
from collections import Counter, defaultdict
import csv
import json
from math import isfinite
from pathlib import Path
import re
import unicodedata


SOURCE = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales'
SCHEMA = 'https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-9-censo-locales'
CLASSIFICATION = 'https://datos.madrid.es/dataset/300080-0-epigrafe-actividad-economica'
LICENSE = 'https://creativecommons.org/licenses/by/4.0/'
FOOD_SELF_SERVICE = {'471101', '471102'}
ALIASES = {
    'AHORRAMAS': 'Ahorramas',
    'ALCAMPO': 'Alcampo', 'MI ALCAMPO': 'Alcampo',
    'ALDI': 'Aldi',
    'BM SUPERMERCADOS': 'BM Supermercados',
    'CARREFOUR': 'Carrefour', 'CARREFOUR EXPRESS': 'Carrefour', 'CARREFOUR MARKET': 'Carrefour',
    'DIA': 'Dia', 'DIA MARKET': 'Dia', 'DIA GO': 'Dia',
    'LIDL': 'Lidl',
    'MERCADONA': 'Mercadona',
    'SUPERCOR': 'Supercor',
}
ADDRESS_FIELDS = ('clase_vial_edificio', 'desc_vial_edificio', 'num_edificio', 'cal_edificio')
REQUIRED_FIELDS = {
    'id_local', 'id_epigrafe', 'id_situacion_local', 'id_tipo_acceso_local',
    'rotulo', 'desc_distrito_local', 'coordenada_x_local', 'coordenada_y_local',
    'fx_carga', *ADDRESS_FIELDS,
}


def normalizar_rotulo(value):
    plain = ''.join(c for c in unicodedata.normalize('NFKD', value.upper())
                    if not unicodedata.combining(c))
    return re.sub(r'[^A-Z0-9]+', ' ', plain).strip()


def preview(stream):
    records = csv.DictReader(stream, delimiter=';', strict=True)
    fields = records.fieldnames or []
    if len(fields) != len(set(fields)):
        raise ValueError('El CSV de Actividades trae columnas repetidas.')
    missing = REQUIRED_FIELDS - set(fields)
    if missing:
        raise ValueError('El CSV de Actividades no trae estas columnas: ' + ', '.join(sorted(missing)))

    choices = defaultdict(set)
    review = defaultdict(set)
    loads = set()
    missing_loads = 0
    for raw in records:
        if None in raw or any(raw[k] is None for k in REQUIRED_FIELDS):
            raise ValueError(f'Fila CSV incompleta o con columnas extra: línea {records.line_num}')
        # The shape and load date of every row matter, even if its activity
        # cannot qualify. Only trim address and coordinate fields for candidates.
        load = raw['fx_carga'].strip()
        if load:
            loads.add(load)
        else:
            missing_loads += 1
        if raw['id_epigrafe'].strip() not in FOOD_SELF_SERVICE or raw['id_situacion_local'].strip() != '1':
            continue
        r = {k: raw[k].strip() for k in REQUIRED_FIELDS}
        local_id = r['id_local']
        # Same literal ID constraint as offline comparison and import review.
        if not re.fullmatch(r'[0-9]{4,15}', local_id):
            raise ValueError(f'id_local inválido en la línea {records.line_num}')
        chain = ALIASES.get(normalizar_rotulo(r['rotulo']))
        if not chain:
            review[local_id].add('rotulo_no_reconocido')
            continue
        if r['id_tipo_acceso_local'] != '1':
            review[local_id].add('sin_entrada_independiente')
            continue
        try:
            x, y = (float(r[k]) for k in ('coordenada_x_local', 'coordenada_y_local'))
            if not all(isfinite(v) and v > 0 for v in (x, y)):
                raise ValueError
        except ValueError:
            review[local_id].add('coordenadas_no_validas')
            continue
        if not r['desc_vial_edificio'] or not r['desc_distrito_local']:
            review[local_id].add('direccion_incompleta')
            continue
        address = ' '.join(
            str(int(r[k])) if k == 'num_edificio' and r[k].isascii() and r[k].isdecimal() else r[k]
            for k in ADDRESS_FIELDS if r[k]
        )
        choices[local_id].add((chain, r['desc_distrito_local'], address, x, y))

    candidates = []
    for local_id, values in sorted(choices.items()):
        if len(values) != 1:
            review[local_id].add('registros_discrepantes')
            continue
        # Un comercio puede tener varias actividades. Un rótulo desconocido
        # en una segunda fila no invalida por sí solo un candidato coherente.
        if review[local_id] - {'rotulo_no_reconocido'}:
            continue
        chain, district, address, x, y = next(iter(values))
        candidates.append({'id_local': local_id, 'cadena': chain, 'distrito': district,
                           'direccion': address, 'x_utm': x, 'y_utm': y})
        del review[local_id]
    summary = {
        'fuente': SOURCE, 'esquema': SCHEMA, 'epigrafes': CLASSIFICATION,
        'atribucion': 'Ayuntamiento de Madrid, Censo de locales y actividades (transformado)',
        'licencia_datos': LICENSE, 'fechas_carga': sorted(loads),
        'filas_sin_fecha_carga': missing_loads,
        'candidatos': len(candidates),
        'por_cadena': dict(sorted(Counter(c['cadena'] for c in candidates).items())),
        'locales_fuera_de_la_previsualizacion': sum(bool(v) for v in review.values()),
        'motivos_revision': dict(sorted(Counter(reason for v in review.values() for reason in v).items())),
    }
    return summary, candidates


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('csv', type=Path)
    parser.add_argument('--include-candidates', action='store_true')
    args = parser.parse_args()
    try:
        with args.csv.open(encoding='utf-8-sig', newline='') as stream:
            summary, candidates = preview(stream)
    except (OSError, ValueError, csv.Error) as exc:
        parser.exit(1, f'No se completó la previsualización: {exc}\n')
    if args.include_candidates:
        summary['sucursales'] = candidates
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
