/**
 * Pure TypeScript time-dependent Dijkstra and A* routing algorithms.
 * Both accept a cost function cost(edge, departureTimeMinutes) returning simulated minutes.
 */

import { haversineKm } from './geo';
import { MinHeap } from './minHeap';
import type { DirectedEdge, EdgeCostFn, RoadNetwork, RouteResult, RoutingAlgorithm } from './types';

interface SearchState {
  nodeId: string;
  arrivalTime: number;
}

function validateRouteInputs(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  departureTimeMinutes: number,
  algorithm: RoutingAlgorithm,
): RouteResult | null {
  if (!Number.isFinite(departureTimeMinutes)) {
    return {
      ok: false,
      algorithm,
      errorCode: 'INVALID_DEPARTURE_TIME',
      error: `Invalid departure time: ${departureTimeMinutes}. Must be a finite number in minutes.`,
    };
  }
  if (!network.nodes.has(originId)) {
    return {
      ok: false,
      algorithm,
      errorCode: 'UNKNOWN_ORIGIN',
      error: `Origin node "${originId}" does not exist in the loaded road network.`,
    };
  }
  if (!network.nodes.has(destinationId)) {
    return {
      ok: false,
      algorithm,
      errorCode: 'UNKNOWN_DESTINATION',
      error: `Destination node "${destinationId}" does not exist in the loaded road network.`,
    };
  }
  return null;
}

function reconstructPath(
  originId: string,
  destinationId: string,
  prevNode: Map<string, string>,
  prevEdge: Map<string, DirectedEdge>,
): { pathNodeIds: string[]; pathEdges: DirectedEdge[]; totalDistanceKm: number } {
  const pathNodeIds: string[] = [];
  const pathEdges: DirectedEdge[] = [];
  let totalDistanceKm = 0;

  let current = destinationId;
  pathNodeIds.push(current);
  while (current !== originId) {
    const edge = prevEdge.get(current);
    const parent = prevNode.get(current);
    if (!edge || parent === undefined) {
      break;
    }
    pathEdges.push(edge);
    totalDistanceKm += edge.km;
    current = parent;
    pathNodeIds.push(current);
  }

  pathNodeIds.reverse();
  pathEdges.reverse();
  return { pathNodeIds, pathEdges, totalDistanceKm };
}

export type HeuristicFn = (network: RoadNetwork, fromNodeId: string, toNodeId: string) => number;

/**
 * Admissible A* heuristic in minutes: straight-line distance / maximum speed * 60.
 * Never overestimates free-flow or congested (BPR, load >= 0) travel time.
 */
export function straightLineHeuristicMinutes(
  network: RoadNetwork,
  fromNodeId: string,
  toNodeId: string,
): number {
  if (fromNodeId === toNodeId || network.heuristicMaxSpeedKmh <= 0) {
    return 0;
  }
  const fromNode = network.nodes.get(fromNodeId);
  const toNode = network.nodes.get(toNodeId);
  if (!fromNode || !toNode) {
    return 0;
  }
  const distKm = haversineKm(fromNode.lat, fromNode.lon, toNode.lat, toNode.lon);
  return (distKm / network.heuristicMaxSpeedKmh) * 60;
}

/**
 * Admissible A* heuristic in kilometers for shortest-distance routing.
 * Never overestimates road km.
 */
export function straightLineHeuristicKm(
  network: RoadNetwork,
  fromNodeId: string,
  toNodeId: string,
): number {
  if (fromNodeId === toNodeId) {
    return 0;
  }
  const fromNode = network.nodes.get(fromNodeId);
  const toNode = network.nodes.get(toNodeId);
  if (!fromNode || !toNode) {
    return 0;
  }
  const distKm = haversineKm(fromNode.lat, fromNode.lon, toNode.lat, toNode.lon);
  return distKm / (network.heuristicDistanceDivisor || 1);
}

function runShortestPath(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  costFn: EdgeCostFn,
  departureTimeMinutes: number,
  algorithm: RoutingAlgorithm,
  heuristicFn: HeuristicFn = straightLineHeuristicMinutes,
): RouteResult {
  const validationError = validateRouteInputs(
    network,
    originId,
    destinationId,
    departureTimeMinutes,
    algorithm,
  );
  if (validationError) {
    return validationError;
  }

  if (originId === destinationId) {
    return {
      ok: true,
      algorithm,
      originId,
      destinationId,
      departureTimeMinutes,
      arrivalTimeMinutes: departureTimeMinutes,
      totalCostMinutes: 0,
      totalDistanceKm: 0,
      pathNodeIds: [originId],
      pathEdges: [],
      visitedNodes: 1,
    };
  }

  const useHeuristic = algorithm === 'astar';
  const bestArrival = new Map<string, number>();
  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, DirectedEdge>();
  const openSet = new MinHeap<SearchState>();

  bestArrival.set(originId, departureTimeMinutes);
  const startH = useHeuristic ? heuristicFn(network, originId, destinationId) : 0;
  openSet.push(departureTimeMinutes + startH, {
    nodeId: originId,
    arrivalTime: departureTimeMinutes,
  });

  let visitedNodes = 0;

  while (openSet.size > 0) {
    const current = openSet.pop()!.value;
    const recordedBest = bestArrival.get(current.nodeId);
    if (recordedBest === undefined || current.arrivalTime > recordedBest) {
      continue;
    }

    visitedNodes++;

    if (current.nodeId === destinationId) {
      const { pathNodeIds, pathEdges, totalDistanceKm } = reconstructPath(
        originId,
        destinationId,
        prevNode,
        prevEdge,
      );
      return {
        ok: true,
        algorithm,
        originId,
        destinationId,
        departureTimeMinutes,
        arrivalTimeMinutes: current.arrivalTime,
        totalCostMinutes: current.arrivalTime - departureTimeMinutes,
        totalDistanceKm,
        pathNodeIds,
        pathEdges,
        visitedNodes,
      };
    }

    const neighbors = network.adjacency.get(current.nodeId);
    if (!neighbors) {
      continue;
    }

    for (let i = 0; i < neighbors.length; i++) {
      const edge = neighbors[i];
      const edgeCost = costFn(edge, current.arrivalTime);
      if (edgeCost === Infinity) {
        // Road closed by incident; skip impassable edge.
        continue;
      }
      if (!Number.isFinite(edgeCost) || edgeCost < 0) {
        return {
          ok: false,
          algorithm,
          errorCode: 'INVALID_EDGE_COST',
          error: `Cost function returned invalid or negative cost (${edgeCost}) on edge "${edge.from}" -> "${edge.to}" at t=${current.arrivalTime}.`,
        };
      }

      const nextArrival = current.arrivalTime + edgeCost;
      const existingBest = bestArrival.get(edge.to);
      if (existingBest === undefined || nextArrival < existingBest) {
        bestArrival.set(edge.to, nextArrival);
        prevNode.set(edge.to, current.nodeId);
        prevEdge.set(edge.to, edge);
        const h = useHeuristic ? heuristicFn(network, edge.to, destinationId) : 0;
        openSet.push(nextArrival + h, {
          nodeId: edge.to,
          arrivalTime: nextArrival,
        });
      }
    }
  }

  return {
    ok: false,
    algorithm,
    errorCode: 'UNREACHABLE',
    error: `No path found from "${originId}" to "${destinationId}" (disconnected graph).`,
  };
}

/**
 * Time-dependent Dijkstra shortest-path search.
 */
export function runDijkstra(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  costFn: EdgeCostFn,
  departureTimeMinutes = 0,
): RouteResult {
  return runShortestPath(network, originId, destinationId, costFn, departureTimeMinutes, 'dijkstra');
}

/**
 * Time-dependent A* shortest-path search using straight-line heuristic
 * (defaults to straight-line distance / max speed in minutes; accepts custom admissible heuristic).
 */
export function runAStar(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  costFn: EdgeCostFn,
  departureTimeMinutes = 0,
  heuristicFn: HeuristicFn = straightLineHeuristicMinutes,
): RouteResult {
  return runShortestPath(
    network,
    originId,
    destinationId,
    costFn,
    departureTimeMinutes,
    'astar',
    heuristicFn,
  );
}
