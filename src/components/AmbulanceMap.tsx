import { useEffect, useRef } from 'react';
import L from 'leaflet';
import {
  findNearestNode,
  type AmbulanceRouteRecommendation,
  type AmbulanceTripStatus,
  type RoadIncident,
  type RoadNetwork,
  type SimulatedAmbulancePosition,
} from '../engine';

interface AmbulanceMapProps {
  network: RoadNetwork;
  originId: string | null;
  destinationId: string | null;
  hospitalName: string;
  recommendation: AmbulanceRouteRecommendation | null;
  secondaryRouteOverlay?: {
    label: string;
    pathNodeIds: string[];
    totalDistanceKm: number;
    etaMinutes: number;
  } | null;
  ambulancePosition: SimulatedAmbulancePosition | null;
  tripStatus: AmbulanceTripStatus;
  gpsPoint: { lat: number; lon: number; insideMapArea: boolean } | null;
  incidents: ReadonlyMap<number, RoadIncident>;
  canPickStartOnMap: boolean;
  onMapPickStartNode: (nodeId: string) => void;
}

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

function routeColorForSeverity(severity: AmbulanceRouteRecommendation['severity']): string {
  switch (severity) {
    case 'critical':
      return '#DC2626';
    case 'urgent':
      return '#D97706';
    case 'routine':
      return '#1D4ED8';
  }
}

export default function AmbulanceMap({
  network,
  originId,
  destinationId,
  hospitalName,
  recommendation,
  secondaryRouteOverlay = null,
  ambulancePosition,
  tripStatus,
  gpsPoint,
  incidents,
  canPickStartOnMap,
  onMapPickStartNode,
}: AmbulanceMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const ambulanceMarkerRef = useRef<L.CircleMarker | null>(null);
  const ambulanceHaloRef = useRef<L.CircleMarker | null>(null);
  const traveledLineRef = useRef<L.Polyline | null>(null);

  const networkRef = useRef(network);
  networkRef.current = network;
  const canPickRef = useRef(canPickStartOnMap);
  canPickRef.current = canPickStartOnMap;
  const onMapPickRef = useRef(onMapPickStartNode);
  onMapPickRef.current = onMapPickStartNode;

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
    routeLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (!canPickRef.current) {
        return;
      }
      const nearest = findNearestNode(networkRef.current, e.latlng.lat, e.latlng.lng);
      if (nearest) {
        onMapPickRef.current(nearest.node.id);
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
      routeLayerRef.current = null;
      ambulanceMarkerRef.current = null;
      ambulanceHaloRef.current = null;
      traveledLineRef.current = null;
    };
  }, []);

  // Draw base road network & hospitals when network or incidents change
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

    for (const hospital of network.hospitals) {
      const node = network.nodes.get(hospital.nodeId);
      if (!node) {
        continue;
      }
      const isSelected = hospital.nodeId === destinationId;
      const marker = L.circleMarker([node.lat, node.lon], {
        radius: isSelected ? 8 : 6,
        color: isSelected ? '#991B1B' : '#0F172A',
        weight: isSelected ? 2.5 : 1.5,
        fillColor: isSelected ? '#FEE2E2' : '#FFFFFF',
        fillOpacity: 1,
      });
      marker.bindTooltip(
        createSafeTooltip([
          hospital.name,
          isSelected
            ? `Selected Destination Hospital · Node ${hospital.nodeId}`
            : `Hospital · Node ${hospital.nodeId}`,
        ]),
        { direction: 'top', offset: [0, -6] },
      );
      marker.addTo(baseLayer);
    }

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
    }
  }, [network, incidents, destinationId]);

  // Draw recommended route, origin pin, destination pin, and optional GPS pin
  useEffect(() => {
    const routeLayer = routeLayerRef.current;
    if (!routeLayer) {
      return;
    }

    routeLayer.clearLayers();
    traveledLineRef.current = null;
    ambulanceHaloRef.current = null;
    ambulanceMarkerRef.current = null;

    if (secondaryRouteOverlay && secondaryRouteOverlay.pathNodeIds.length >= 2) {
      const altLatLngs: [number, number][] = [];
      for (const nodeId of secondaryRouteOverlay.pathNodeIds) {
        const n = network.nodes.get(nodeId);
        if (n) {
          altLatLngs.push([n.lat, n.lon]);
        }
      }
      if (altLatLngs.length >= 2) {
        const altLine = L.polyline(altLatLngs, {
          color: '#0D9488',
          weight: 4,
          opacity: 0.85,
          dashArray: '6 6',
          lineCap: 'round',
          lineJoin: 'round',
        });
        altLine.bindTooltip(
          createSafeTooltip([
            secondaryRouteOverlay.label,
            `${secondaryRouteOverlay.totalDistanceKm.toFixed(2)} km · ETA ${secondaryRouteOverlay.etaMinutes.toFixed(2)} min`,
          ]),
          { sticky: true },
        );
        altLine.addTo(routeLayer);
      }
    }

    if (recommendation && recommendation.ok && recommendation.pathNodeIds.length >= 2) {
      const latlngs: [number, number][] = [];
      for (const nodeId of recommendation.pathNodeIds) {
        const n = network.nodes.get(nodeId);
        if (n) {
          latlngs.push([n.lat, n.lon]);
        }
      }

      if (latlngs.length >= 2) {
        const routeLine = L.polyline(latlngs, {
          color: routeColorForSeverity(recommendation.severity),
          weight: 5,
          opacity: 0.75,
          dashArray: '8 6',
          lineCap: 'round',
          lineJoin: 'round',
        });
        routeLine.bindTooltip(
          createSafeTooltip([
            `Active ${recommendation.severity.toUpperCase()} route (SIMULATED)`,
            `${recommendation.totalDistanceKm.toFixed(2)} km · ETA ${recommendation.etaMinutes.toFixed(2)} min`,
          ]),
          { sticky: true },
        );
        routeLine.addTo(routeLayer);

        const traveled = L.polyline([], {
          color: routeColorForSeverity(recommendation.severity),
          weight: 6,
          opacity: 1,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        });
        traveled.addTo(routeLayer);
        traveledLineRef.current = traveled;
      }
    }

    if (gpsPoint && gpsPoint.insideMapArea) {
      const gpsMarker = L.circleMarker([gpsPoint.lat, gpsPoint.lon], {
        radius: 5,
        color: '#0369A1',
        weight: 2,
        fillColor: '#38BDF8',
        fillOpacity: 0.9,
      });
      gpsMarker.bindTooltip(
        createSafeTooltip([
          'Browser GPS Reading',
          `${gpsPoint.lat.toFixed(5)}, ${gpsPoint.lon.toFixed(5)}`,
        ]),
        { direction: 'bottom', offset: [0, 6] },
      );
      gpsMarker.addTo(routeLayer);
    }

    if (originId) {
      const n = network.nodes.get(originId);
      if (n) {
        const originMarker = L.circleMarker([n.lat, n.lon], {
          radius: 7,
          color: '#FFFFFF',
          weight: 2,
          fillColor: '#16A34A',
          fillOpacity: 1,
        });
        originMarker.bindTooltip(createSafeTooltip([`Start: ${originId}`]), {
          permanent: true,
          direction: 'top',
          offset: [0, -8],
        });
        originMarker.addTo(routeLayer);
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
        destMarker.bindTooltip(
          createSafeTooltip([hospitalName || `Destination: ${destinationId}`]),
          {
            permanent: true,
            direction: 'top',
            offset: [0, -10],
          },
        );
        destMarker.addTo(routeLayer);
      }
    }
  }, [network, originId, destinationId, hospitalName, recommendation, secondaryRouteOverlay, gpsPoint]);

  // Smoothly update moving ambulance marker and traveled trail without redrawing map
  useEffect(() => {
    const routeLayer = routeLayerRef.current;
    if (!routeLayer) {
      return;
    }

    if (!ambulancePosition || !recommendation || !recommendation.ok) {
      if (ambulanceMarkerRef.current) {
        routeLayer.removeLayer(ambulanceMarkerRef.current);
        ambulanceMarkerRef.current = null;
      }
      if (ambulanceHaloRef.current) {
        routeLayer.removeLayer(ambulanceHaloRef.current);
        ambulanceHaloRef.current = null;
      }
      if (traveledLineRef.current) {
        traveledLineRef.current.setLatLngs([]);
      }
      return;
    }

    const pos: [number, number] = [ambulancePosition.lat, ambulancePosition.lon];
    const color =
      tripStatus === 'Cancelled'
        ? '#64748B'
        : tripStatus === 'Completed'
          ? '#16A34A'
          : '#DC2626';

    if (!ambulanceHaloRef.current) {
      ambulanceHaloRef.current = L.circleMarker(pos, {
        radius: 13,
        color,
        weight: 2,
        fillColor: color,
        fillOpacity: 0.18,
        interactive: false,
      }).addTo(routeLayer);
    } else {
      ambulanceHaloRef.current.setLatLng(pos);
      ambulanceHaloRef.current.setStyle({ color, fillColor: color });
    }

    if (!ambulanceMarkerRef.current) {
      ambulanceMarkerRef.current = L.circleMarker(pos, {
        radius: 7,
        color: '#FFFFFF',
        weight: 2.5,
        fillColor: color,
        fillOpacity: 1,
      }).addTo(routeLayer);
      ambulanceMarkerRef.current.bindTooltip(
        createSafeTooltip([
          `SIMULATED Ambulance (${tripStatus})`,
          `${(ambulancePosition.progressRatio * 100).toFixed(0)}% complete`,
        ]),
        { direction: 'right', offset: [10, 0] },
      );
    } else {
      ambulanceMarkerRef.current.setLatLng(pos);
      ambulanceMarkerRef.current.setStyle({ fillColor: color });
      ambulanceMarkerRef.current.setTooltipContent(
        createSafeTooltip([
          `SIMULATED Ambulance (${tripStatus})`,
          `${(ambulancePosition.progressRatio * 100).toFixed(0)}% · ${ambulancePosition.remainingSimulatedMin.toFixed(1)} min left`,
        ]),
      );
    }

    // Update traveled polyline from origin up to current interpolated point
    if (traveledLineRef.current) {
      const trail: [number, number][] = [];
      for (let i = 0; i <= ambulancePosition.currentSegmentIndex; i++) {
        const seg = recommendation.segments[i];
        if (!seg) break;
        const fromNode = network.nodes.get(seg.from);
        if (fromNode) {
          trail.push([fromNode.lat, fromNode.lon]);
        }
      }
      trail.push(pos);
      traveledLineRef.current.setLatLngs(trail);
    }
  }, [network, recommendation, ambulancePosition, tripStatus]);

  return (
    <div
      ref={containerRef}
      className={`relative z-0 isolate overflow-hidden h-[460px] w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800 ${
        canPickStartOnMap ? 'cursor-crosshair' : 'cursor-grab'
      }`}
      aria-label="Ambulance route recommendation and SIMULATED movement map"
    />
  );
}
