import { useEffect, useRef } from 'react';
import L from 'leaflet';
import {
  findNearestNode,
  type BusRouteDefinition,
  type ComparisonStrategyId,
  type RoadIncident,
  type RoadNetwork,
  type RouteComparisonResult,
} from '../engine';

interface RouteComparisonMapProps {
  network: RoadNetwork;
  busRoutes?: BusRouteDefinition[];
  originId: string | null;
  destinationId: string | null;
  comparison: RouteComparisonResult | null;
  visibleRoutes: Record<ComparisonStrategyId, boolean>;
  incidents: ReadonlyMap<number, RoadIncident>;
  onMapPickNode: (nodeId: string) => void;
}

const ROUTE_STYLES: Record<
  ComparisonStrategyId,
  { color: string; weight: number; dashArray?: string; opacity: number }
> = {
  'shortest-distance': {
    color: '#475569',
    weight: 6,
    dashArray: '8 6',
    opacity: 0.9,
  },
  'fastest-current': {
    color: '#16A34A',
    weight: 6,
    opacity: 0.9,
  },
  'fastest-predicted': {
    color: '#1D4ED8',
    weight: 4,
    opacity: 0.95,
  },
};

function createSafeTooltip(lines: string[], boldFirst = true): HTMLElement {
  const el = document.createElement('div');
  el.style.fontFamily = "'Plus Jakarta Sans', sans-serif";
  el.style.fontSize = '12px';
  el.style.lineHeight = '1.45';

  lines.forEach((text, idx) => {
    const row = document.createElement('div');
    if (idx === 0 && boldFirst) {
      row.style.fontWeight = '600';
    } else {
      row.style.fontFamily = "'JetBrains Mono', monospace";
      row.style.fontSize = '11px';
      row.style.opacity = '0.78';
    }
    row.textContent = text;
    el.appendChild(row);
  });

  return el;
}

export default function RouteComparisonMap({
  network,
  busRoutes = [],
  originId,
  destinationId,
  comparison,
  visibleRoutes,
  incidents,
  onMapPickNode,
}: RouteComparisonMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const routesLayerRef = useRef<L.LayerGroup | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  const networkRef = useRef(network);
  networkRef.current = network;
  const onMapPickNodeRef = useRef(onMapPickNode);
  onMapPickNodeRef.current = onMapPickNode;

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) {
      return;
    }

    const map = L.map(el, {
      preferCanvas: true,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    baseLayerRef.current = L.layerGroup().addTo(map);
    routesLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on('click', (e: L.LeafletMouseEvent) => {
      const nearest = findNearestNode(networkRef.current, e.latlng.lat, e.latlng.lng);
      if (nearest) {
        onMapPickNodeRef.current(nearest.node.id);
      }
    });

    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      routesLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Draw base road network & clickable hospital markers when network or incidents change
  useEffect(() => {
    const map = mapRef.current;
    const baseLayer = baseLayerRef.current;
    if (!map || !baseLayer) {
      return;
    }

    baseLayer.clearLayers();
    const bounds = L.latLngBounds([]);

    for (const node of network.nodes.values()) {
      bounds.extend([node.lat, node.lon]);
    }

    for (const edge of network.undirectedEdges) {
      const nodeA = network.nodes.get(edge.a);
      const nodeB = network.nodes.get(edge.b);
      if (!nodeA || !nodeB) {
        continue;
      }

      const inc = incidents.get(edge.index);
      const isClosed = inc?.mode === 'closed';
      L.polyline(
        [
          [nodeA.lat, nodeA.lon],
          [nodeB.lat, nodeB.lon],
        ],
        {
          color: isClosed ? '#DC2626' : '#94A3B8',
          weight: isClosed ? 3 : 2,
          opacity: isClosed ? 0.85 : 0.45,
          dashArray: isClosed ? '5 5' : undefined,
          interactive: false,
        },
      ).addTo(baseLayer);
    }

    const hospitalNodeIds = new Set(network.hospitals.map((h) => h.nodeId));
    const drawnStopNodes = new Set<string>();
    for (const route of busRoutes) {
      for (const stop of route.stops) {
        if (hospitalNodeIds.has(stop.nodeId) || drawnStopNodes.has(stop.nodeId)) {
          continue;
        }
        const node = network.nodes.get(stop.nodeId);
        if (!node) continue;
        drawnStopNodes.add(stop.nodeId);
        const stopMarker = L.circleMarker([node.lat, node.lon], {
          radius: 5,
          color: '#0F172A',
          weight: 1.5,
          fillColor: '#F59E0B',
          fillOpacity: 0.95,
        });
        stopMarker.bindTooltip(
          createSafeTooltip([
            `Stop: ${stop.name}`,
            `${route.code} · Node ${stop.nodeId} (click to select)`,
          ]),
          { direction: 'top', offset: [0, -5] },
        );
        stopMarker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          onMapPickNodeRef.current(stop.nodeId);
        });
        stopMarker.addTo(baseLayer);
      }
    }

    for (const hospital of network.hospitals) {
      const node = network.nodes.get(hospital.nodeId);
      if (!node) {
        continue;
      }
      const marker = L.circleMarker([node.lat, node.lon], {
        radius: 6,
        color: '#0F172A',
        weight: 2,
        fillColor: '#FFFFFF',
        fillOpacity: 1,
      });
      marker.bindTooltip(
        createSafeTooltip([hospital.name, `Hospital · Node ${hospital.nodeId} (click to select)`]),
        { direction: 'top', offset: [0, -6] },
      );
      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        onMapPickNodeRef.current(hospital.nodeId);
      });
      marker.addTo(baseLayer);
    }

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
    }
  }, [network, incidents, busRoutes]);

  // Draw the 3 comparison routes + Origin / Destination markers
  useEffect(() => {
    const routesLayer = routesLayerRef.current;
    const markersLayer = markersLayerRef.current;
    if (!routesLayer || !markersLayer) {
      return;
    }

    routesLayer.clearLayers();
    markersLayer.clearLayers();

    if (comparison && comparison.hasRoute) {
      // Render in order: distance (bottom dashed), current fastest (middle), predicted fastest (top)
      const drawOrder: ComparisonStrategyId[] = [
        'shortest-distance',
        'fastest-current',
        'fastest-predicted',
      ];

      for (const strategyId of drawOrder) {
        if (!visibleRoutes[strategyId]) {
          continue;
        }
        const entry = comparison.routes.find((r) => r.id === strategyId);
        if (!entry || !entry.ok || entry.pathNodeIds.length < 2) {
          continue;
        }

        const latlngs: [number, number][] = [];
        for (const nodeId of entry.pathNodeIds) {
          const n = network.nodes.get(nodeId);
          if (n) {
            latlngs.push([n.lat, n.lon]);
          }
        }

        if (latlngs.length < 2) {
          continue;
        }

        const style = ROUTE_STYLES[strategyId];
        const line = L.polyline(latlngs, {
          color: style.color,
          weight: style.weight,
          opacity: style.opacity,
          dashArray: style.dashArray,
          lineCap: 'round',
          lineJoin: 'round',
        });

        line.bindTooltip(
          createSafeTooltip([
            entry.label,
            `${entry.distanceKm?.toFixed(2) ?? '—'} km · ${entry.scoredMinutes?.toFixed(2) ?? '—'} SIMULATED min`,
          ]),
          { sticky: true },
        );
        line.addTo(routesLayer);
      }
    }

    if (originId) {
      const n = network.nodes.get(originId);
      if (n) {
        const originMarker = L.circleMarker([n.lat, n.lon], {
          radius: 8,
          color: '#FFFFFF',
          weight: 2.5,
          fillColor: '#16A34A',
          fillOpacity: 1,
        });
        originMarker.bindTooltip(createSafeTooltip([`Origin: ${originId}`]), {
          permanent: true,
          direction: 'top',
          offset: [0, -8],
        });
        originMarker.addTo(markersLayer);
      }
    }

    if (destinationId) {
      const n = network.nodes.get(destinationId);
      if (n) {
        const destMarker = L.circleMarker([n.lat, n.lon], {
          radius: 8,
          color: '#FFFFFF',
          weight: 2.5,
          fillColor: '#DC2626',
          fillOpacity: 1,
        });
        destMarker.bindTooltip(createSafeTooltip([`Destination: ${destinationId}`]), {
          permanent: true,
          direction: 'top',
          offset: [0, -8],
        });
        destMarker.addTo(markersLayer);
      }
    }
  }, [network, originId, destinationId, comparison, visibleRoutes]);

  return (
    <div
      ref={containerRef}
      className="relative z-0 isolate overflow-hidden h-[460px] w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800 cursor-crosshair"
      aria-label="Route comparison map — click to pick origin or destination node"
    />
  );
}
