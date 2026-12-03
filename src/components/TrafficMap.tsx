import { useEffect, useRef } from 'react';
import L from 'leaflet';
import {
  ANNA_NAGAR_DEFAULT_CENTER,
  ANNA_NAGAR_DEFAULT_ZOOM,
  type BoundingBox,
  type CongestionLevel,
  type RoadNetwork,
  type RoadTrafficState,
  type TrafficSnapshot,
} from '../engine';

interface TrafficMapProps {
  network: RoadNetwork | null;
  snapshot: TrafficSnapshot | null;
  selectedEdgeIndex: number | null;
  onSelectEdge: (edgeIndex: number) => void;
  onViewportBoundsChange?: (bbox: BoundingBox) => void;
}

const LEVEL_COLORS: Record<CongestionLevel, string> = {
  green: '#16A34A',
  yellow: '#D97706',
  red: '#DC2626',
  closed: '#475569',
};

const LEVEL_LABELS: Record<CongestionLevel, string> = {
  green: 'Low (Green)',
  yellow: 'Moderate (Yellow)',
  red: 'Heavy (Red)',
  closed: 'Closed (Incident)',
};

/**
 * Builds a DOM element for Leaflet tooltips using textContent only so all
 * file-derived node IDs, hospital names, and user notes are strictly escaped.
 */
function buildRoadTooltipElement(road: RoadTrafficState): HTMLElement {
  const container = document.createElement('div');
  container.style.fontFamily = "'Plus Jakarta Sans', sans-serif";
  container.style.fontSize = '12px';
  container.style.lineHeight = '1.45';

  const title = document.createElement('div');
  title.style.fontWeight = '600';
  title.textContent = `Road #${road.edgeIndex}: ${road.a} ↔ ${road.b}`;
  container.appendChild(title);

  const meta = document.createElement('div');
  meta.style.fontFamily = "'JetBrains Mono', monospace";
  meta.style.fontSize = '11px';
  meta.style.opacity = '0.78';
  meta.textContent = `${road.km.toFixed(2)} km · ${road.speedKmh} km/h · importance ${road.importance.toFixed(2)}`;
  container.appendChild(meta);

  const statusLine = document.createElement('div');
  statusLine.style.marginTop = '4px';
  statusLine.style.fontFamily = "'JetBrains Mono', monospace";
  statusLine.style.fontSize = '11px';
  if (road.effectiveLevel === 'closed') {
    statusLine.textContent = `SIMULATED: CLOSED (base load ${road.baseLoad.toFixed(2)})`;
  } else {
    statusLine.textContent = `SIMULATED load: ${(road.effectiveLoad ?? 0).toFixed(2)} · ${LEVEL_LABELS[road.effectiveLevel]} · ${road.effectiveTravelTimeMin.toFixed(2)} min`;
  }
  container.appendChild(statusLine);

  if (road.hasIncident && road.incident) {
    const incidentLine = document.createElement('div');
    incidentLine.style.marginTop = '2px';
    incidentLine.style.fontWeight = '600';
    incidentLine.style.color = '#EF4444';
    const noteSuffix = road.incident.note.trim() ? ` — ${road.incident.note.trim()}` : '';
    incidentLine.textContent =
      road.incident.mode === 'closed'
        ? `Incident: Road closed${noteSuffix}`
        : `Incident: Custom load ${(road.effectiveLoad ?? 0).toFixed(2)}${noteSuffix}`;
    container.appendChild(incidentLine);
  }

  return container;
}

function buildHospitalTooltipElement(name: string, nodeId: string): HTMLElement {
  const container = document.createElement('div');
  container.style.fontFamily = "'Plus Jakarta Sans', sans-serif";
  container.style.fontSize = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '600';
  title.textContent = name;
  container.appendChild(title);

  const sub = document.createElement('div');
  sub.style.fontFamily = "'JetBrains Mono', monospace";
  sub.style.fontSize = '11px';
  sub.style.opacity = '0.78';
  sub.textContent = `Hospital · Node ${nodeId}`;
  container.appendChild(sub);

  return container;
}

export default function TrafficMap({
  network,
  snapshot,
  selectedEdgeIndex,
  onSelectEdge,
  onViewportBoundsChange,
}: TrafficMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const roadsLayerRef = useRef<L.LayerGroup | null>(null);
  const hospitalsLayerRef = useRef<L.LayerGroup | null>(null);
  const selectionCasingRef = useRef<L.Polyline | null>(null);
  const polylinesRef = useRef<Map<number, L.Polyline>>(new Map());
  const onSelectEdgeRef = useRef(onSelectEdge);
  onSelectEdgeRef.current = onSelectEdge;
  const onViewportBoundsChangeRef = useRef(onViewportBoundsChange);
  onViewportBoundsChangeRef.current = onViewportBoundsChange;

  // Initialize Leaflet map once centered on Anna Nagar, Chennai (OpenStreetMap tiles)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) {
      return;
    }

    const map = L.map(el, {
      preferCanvas: true,
      zoomControl: true,
    }).setView(
      [ANNA_NAGAR_DEFAULT_CENTER.lat, ANNA_NAGAR_DEFAULT_CENTER.lon],
      ANNA_NAGAR_DEFAULT_ZOOM,
    );

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    roadsLayerRef.current = L.layerGroup().addTo(map);
    hospitalsLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const emitBounds = () => {
      const b = map.getBounds();
      onViewportBoundsChangeRef.current?.({
        south: b.getSouth(),
        west: b.getWest(),
        north: b.getNorth(),
        east: b.getEast(),
      });
    };

    map.on('moveend', emitBounds);
    map.on('zoomend', emitBounds);
    emitBounds();

    const observer = new ResizeObserver(() => {
      map.invalidateSize();
      emitBounds();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      map.off('moveend', emitBounds);
      map.off('zoomend', emitBounds);
      map.remove();
      mapRef.current = null;
      roadsLayerRef.current = null;
      hospitalsLayerRef.current = null;
      selectionCasingRef.current = null;
      polylinesRef.current.clear();
    };
  }, []);

  // Rebuild geometry layers only when the loaded road network changes
  useEffect(() => {
    const map = mapRef.current;
    const roadsLayer = roadsLayerRef.current;
    const hospitalsLayer = hospitalsLayerRef.current;
    if (!map || !roadsLayer || !hospitalsLayer) {
      return;
    }

    roadsLayer.clearLayers();
    hospitalsLayer.clearLayers();
    polylinesRef.current.clear();
    if (selectionCasingRef.current) {
      selectionCasingRef.current.remove();
      selectionCasingRef.current = null;
    }

    if (!network) {
      return;
    }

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

      const latLngs: [number, number][] =
        edge.geometry && edge.geometry.length >= 2
          ? edge.geometry
          : [
              [nodeA.lat, nodeA.lon],
              [nodeB.lat, nodeB.lon],
            ];

      const line = L.polyline(latLngs, {
        color: LEVEL_COLORS.green,
        weight: 4,
        opacity: 0.88,
        lineCap: 'round',
      });

      line.on('click', () => {
        onSelectEdgeRef.current(edge.index);
      });

      line.addTo(roadsLayer);
      polylinesRef.current.set(edge.index, line);
    }

    for (const hospital of network.hospitals) {
      const node = network.nodes.get(hospital.nodeId);
      if (!node) {
        continue;
      }
      const marker = L.circleMarker([node.lat, node.lon], {
        radius: 6,
        color: '#1D4ED8',
        weight: 2,
        fillColor: '#FFFFFF',
        fillOpacity: 1,
      });
      marker.bindTooltip(buildHospitalTooltipElement(hospital.name, hospital.nodeId), {
        direction: 'top',
        offset: [0, -6],
      });
      marker.addTo(hospitalsLayer);
    }

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
    }
  }, [network]);

  // Fast in-place style + tooltip update when snapshot or selected road changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    if (selectionCasingRef.current) {
      selectionCasingRef.current.remove();
      selectionCasingRef.current = null;
    }

    if (!network || !snapshot) {
      return;
    }

    for (const road of snapshot.roads) {
      const line = polylinesRef.current.get(road.edgeIndex);
      if (!line) {
        continue;
      }

      const isSelected = selectedEdgeIndex === road.edgeIndex;
      const color = LEVEL_COLORS[road.effectiveLevel];
      const isClosed = road.effectiveLevel === 'closed';

      line.setStyle({
        color,
        weight: isSelected ? 7 : road.hasIncident ? 5.5 : 4,
        opacity: isClosed ? 0.95 : isSelected ? 1 : 0.88,
        dashArray: isClosed ? '7 6' : undefined,
      });

      const tooltipEl = buildRoadTooltipElement(road);
      if (line.getTooltip()) {
        line.setTooltipContent(tooltipEl);
      } else {
        line.bindTooltip(tooltipEl, { sticky: true });
      }

      if (isSelected) {
        const edge = network.undirectedEdges[road.edgeIndex];
        const nodeA = network.nodes.get(road.a);
        const nodeB = network.nodes.get(road.b);
        if (nodeA && nodeB) {
          const latLngs: [number, number][] =
            edge?.geometry && edge.geometry.length >= 2
              ? edge.geometry
              : [
                  [nodeA.lat, nodeA.lon],
                  [nodeB.lat, nodeB.lon],
                ];
          selectionCasingRef.current = L.polyline(latLngs, {
            color: '#0F172A',
            weight: 11,
            opacity: 0.35,
            interactive: false,
          }).addTo(map);
          line.bringToFront();
        }
      }
    }
  }, [network, snapshot, selectedEdgeIndex]);

  return (
    <div
      ref={containerRef}
      className="relative z-0 isolate overflow-hidden h-[500px] w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800"
      aria-label="Interactive SIMULATED traffic map"
    />
  );
}
