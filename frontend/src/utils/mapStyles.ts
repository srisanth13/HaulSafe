import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { MapStyleId } from '../types/routing';

const STANDARD_STYLE_URL =
  import.meta.env.VITE_MAPLIBRE_STYLE_URL || 'https://tiles.openfreemap.org/styles/liberty';
const FREE_GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const OPENFREEMAP_VECTOR_URL = 'https://tiles.openfreemap.org/planet';

export const MAP_STYLE_OPTIONS: { id: MapStyleId; label: string }[] = [
  { id: 'standard', label: 'Standard' },
  { id: 'satellite', label: 'Satellite' },
  { id: 'terrain', label: 'Terrain' },
  { id: 'hybrid', label: 'Hybrid' },
];

function buildVectorLabelLayers(isLightBasemap = false): LayerSpecification[] {
  const textColor = isLightBasemap ? '#0f172a' : '#f8fafc';
  const secondaryColor = isLightBasemap ? '#334155' : '#cbd5e1';
  const roadColor = isLightBasemap ? '#1e293b' : '#fde68a';
  const waterColor = isLightBasemap ? '#0369a1' : '#7dd3fc';
  const haloColor = isLightBasemap ? '#ffffff' : '#020617';
  const borderColor = isLightBasemap ? 'rgba(15, 23, 42, 0.35)' : 'rgba(248, 250, 252, 0.35)';

  return [
    {
      id: 'ofm-boundary-state',
      type: 'line',
      source: 'openfreemap',
      'source-layer': 'boundary',
      filter: ['==', ['get', 'admin_level'], 4],
      paint: {
        'line-color': borderColor,
        'line-width': 1,
        'line-dasharray': [3, 2],
      },
    },
    {
      id: 'ofm-boundary-country',
      type: 'line',
      source: 'openfreemap',
      'source-layer': 'boundary',
      filter: ['==', ['get', 'admin_level'], 2],
      paint: {
        'line-color': borderColor,
        'line-width': 1.6,
      },
    },
    {
      id: 'ofm-water-labels',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'water_name',
      minzoom: 3,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 8, 12],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': waterColor,
        'text-halo-color': haloColor,
        'text-halo-width': 1.5,
      },
    },
    {
      id: 'ofm-road-labels',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'transportation_name',
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
      minzoom: 7,
      layout: {
        'symbol-placement': 'line',
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10, 12, 12],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': roadColor,
        'text-halo-color': haloColor,
        'text-halo-width': 1.75,
      },
    },
    {
      id: 'ofm-place-village',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'place',
      filter: ['in', ['get', 'class'], ['literal', ['village', 'hamlet', 'suburb']]],
      minzoom: 9,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': 10.5,
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': secondaryColor,
        'text-halo-color': haloColor,
        'text-halo-width': 1.5,
      },
    },
    {
      id: 'ofm-place-town',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'place',
      filter: ['==', ['get', 'class'], 'town'],
      minzoom: 6.5,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 11, 11, 13],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': textColor,
        'text-halo-color': haloColor,
        'text-halo-width': 1.75,
      },
    },
    {
      id: 'ofm-place-city',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'place',
      filter: ['==', ['get', 'class'], 'city'],
      minzoom: 3.5,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 9, 15],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': textColor,
        'text-halo-color': haloColor,
        'text-halo-width': 2,
      },
    },
    {
      id: 'ofm-place-state',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'place',
      filter: ['==', ['get', 'class'], 'state'],
      minzoom: 3,
      maxzoom: 8,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 6, 12],
        'text-letter-spacing': 0.08,
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': secondaryColor,
        'text-halo-color': haloColor,
        'text-halo-width': 1.75,
      },
    },
    {
      id: 'ofm-place-country',
      type: 'symbol',
      source: 'openfreemap',
      'source-layer': 'place',
      filter: ['==', ['get', 'class'], 'country'],
      minzoom: 1,
      maxzoom: 6,
      layout: {
        'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 2, 11, 5, 14],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': textColor,
        'text-halo-color': haloColor,
        'text-halo-width': 2,
      },
    },
  ];
}

export function getMapLibreStyle(styleId: MapStyleId): string | StyleSpecification {
  if (styleId === 'standard') {
    return STANDARD_STYLE_URL;
  }

  if (styleId === 'satellite') {
    return {
      version: 8,
      glyphs: FREE_GLYPHS_URL,
      sources: {
        'eox-s2cloudless': {
          type: 'raster',
          tiles: [
            'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/g/{z}/{y}/{x}.jpg',
          ],
          tileSize: 256,
          maxzoom: 14,
          attribution:
            'Sentinel-2 cloudless (https://s2maps.eu) by EOX IT Services GmbH (CC BY 4.0) · Labels © OpenFreeMap © OpenStreetMap contributors',
        },
        openfreemap: {
          type: 'vector',
          url: OPENFREEMAP_VECTOR_URL,
        },
      },
      layers: [
        {
          id: 'eox-satellite-layer',
          type: 'raster',
          source: 'eox-s2cloudless',
        },
        ...buildVectorLabelLayers(false),
      ],
    };
  }

  if (styleId === 'terrain') {
    return {
      version: 8,
      glyphs: FREE_GLYPHS_URL,
      sources: {
        'osm-terrain': {
          type: 'raster',
          tiles: ['https://tile.opentopomap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 17,
          attribution: '© OpenTopoMap © OpenStreetMap contributors (CC-BY-SA)',
        },
        openfreemap: {
          type: 'vector',
          url: OPENFREEMAP_VECTOR_URL,
        },
      },
      layers: [
        {
          id: 'osm-terrain-layer',
          type: 'raster',
          source: 'osm-terrain',
        },
        ...buildVectorLabelLayers(true),
      ],
    };
  }

  // Hybrid: Sentinel-2 satellite imagery + OpenFreeMap vector roads, borders & place labels
  return {
    version: 8,
    glyphs: FREE_GLYPHS_URL,
    sources: {
      'eox-s2cloudless': {
        type: 'raster',
        tiles: [
          'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/g/{z}/{y}/{x}.jpg',
        ],
        tileSize: 256,
        maxzoom: 14,
        attribution:
          'Sentinel-2 cloudless (https://s2maps.eu) by EOX IT Services GmbH (CC BY 4.0) · Labels © OpenFreeMap © OpenStreetMap contributors',
      },
      openfreemap: {
        type: 'vector',
        url: OPENFREEMAP_VECTOR_URL,
      },
    },
    layers: [
      {
        id: 'eox-satellite-layer',
        type: 'raster',
        source: 'eox-s2cloudless',
      },
      ...buildVectorLabelLayers(false),
    ],
  };
}
