import { useEffect, useMemo, useRef, useState } from "react";

const graphBounds = { x: 0, y: 0, width: 1200, height: 900 };
const graphCenter = { x: graphBounds.width / 2, y: graphBounds.height / 2 };

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function arrangeNodes(nodes, edges) {
  const positions = new Map();
  const forces = new Map();
  const nodeIds = new Set(nodes.map((node) => node.id));
  const usableEdges = edges.filter(
    (edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)
  );
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  nodes.forEach((node, index) => {
    const angle = index * goldenAngle + (stableHash(node.id) % 628) / 100;
    const radius = 35 + Math.sqrt((index + 1) / nodes.length) * 390;
    positions.set(node.id, {
      x: graphCenter.x + Math.cos(angle) * radius * 1.2,
      y: graphCenter.y + Math.sin(angle) * radius * 0.85,
    });
  });

  const idealDistance = Math.sqrt(
    (graphBounds.width * graphBounds.height) / Math.max(nodes.length, 1)
  );
  const iterations = 85;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (const node of nodes) forces.set(node.id, { x: 0, y: 0 });

    for (let first = 0; first < nodes.length; first += 1) {
      const firstNode = nodes[first];
      const firstPosition = positions.get(firstNode.id);
      for (let second = first + 1; second < nodes.length; second += 1) {
        const secondNode = nodes[second];
        const secondPosition = positions.get(secondNode.id);
        const dx = firstPosition.x - secondPosition.x;
        const dy = firstPosition.y - secondPosition.y;
        const distanceSquared = Math.max(dx * dx + dy * dy, 1);
        const distance = Math.sqrt(distanceSquared);
        const force = (idealDistance * idealDistance) / distanceSquared;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        forces.get(firstNode.id).x += fx;
        forces.get(firstNode.id).y += fy;
        forces.get(secondNode.id).x -= fx;
        forces.get(secondNode.id).y -= fy;
      }
    }

    for (const edge of usableEdges) {
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const distance = Math.max(Math.hypot(dx, dy), 1);
      const force = ((distance * distance) / idealDistance) * 0.018;
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      forces.get(edge.source).x += fx;
      forces.get(edge.source).y += fy;
      forces.get(edge.target).x -= fx;
      forces.get(edge.target).y -= fy;
    }

    const temperature = 24 * (1 - iteration / iterations) + 1;
    for (const node of nodes) {
      const position = positions.get(node.id);
      const force = forces.get(node.id);
      force.x += (graphCenter.x - position.x) * 0.0015;
      force.y += (graphCenter.y - position.y) * 0.0015;
      const magnitude = Math.max(Math.hypot(force.x, force.y), 1);
      const displacement = Math.min(magnitude, temperature);
      position.x += (force.x / magnitude) * displacement;
      position.y += (force.y / magnitude) * displacement;
      position.x = Math.min(graphBounds.width - 35, Math.max(35, position.x));
      position.y = Math.min(graphBounds.height - 35, Math.max(35, position.y));
    }
  }

  return Object.fromEntries(positions);
}

function pointInGraph(svg, event) {
  const matrix = svg?.getScreenCTM();
  if (!matrix) return null;
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const transformed = point.matrixTransform(matrix.inverse());
  return { x: transformed.x, y: transformed.y };
}

function formatValue(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        typeof item === "object" && item !== null
          ? `${item.name}${item.role ? ` as ${item.role}` : ""}`
          : String(item)
      )
      .join(", ");
  }
  return String(value);
}

export default function GraphExplorer() {
  const [graph, setGraph] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [search, setSearch] = useState("");
  const [viewBox, setViewBox] = useState(graphBounds);
  const [movedPositions, setMovedPositions] = useState({});
  const [showReviews, setShowReviews] = useState(false);
  const svgRef = useRef(null);
  const gestureRef = useRef(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    let active = true;

    async function loadGraph() {
      try {
        const response = await fetch("/api/graph");
        let result;
        try {
          result = await response.json();
        } catch {
          throw new Error(`Graph request returned an invalid response (${response.status}).`);
        }

        if (!response.ok) {
          throw new Error(result.error || `Graph request failed (${response.status}).`);
        }
        if (!Array.isArray(result.nodes) || !Array.isArray(result.edges)) {
          throw new Error("Graph data is missing nodes or relationships.");
        }

        if (active) {
          setGraph(result);
        }
      } catch (error) {
        if (active) {
          setLoadError(
            error instanceof Error ? error.message : "Could not load the movie graph."
          );
        }
      }
    }

    loadGraph();
    return () => {
      active = false;
    };
  }, []);

  const nodesById = useMemo(
    () => new Map((graph?.nodes || []).map((node) => [node.id, node])),
    [graph]
  );
  const movies = useMemo(
    () =>
      (graph?.nodes || [])
        .filter((node) => node.type === "Movie")
        .sort((a, b) => a.label.localeCompare(b.label)),
    [graph]
  );
  const selectedNode = nodesById.get(selectedNodeId);
  const selectedEdge = graph?.edges.find((edge) => edge.id === selectedEdgeId);

  const eligibleEdges = useMemo(
    () => (graph?.edges || []).filter((edge) => showReviews || edge.type !== "REVIEWED"),
    [graph, showReviews]
  );
  const visibleEdges = eligibleEdges;
  const connectedIds = useMemo(
    () => new Set(visibleEdges.flatMap((edge) => [edge.source, edge.target])),
    [visibleEdges]
  );
  const visibleNodes = useMemo(
    () => (graph?.nodes || []).filter((node) => connectedIds.has(node.id)),
    [connectedIds, graph]
  );
  const relatedNodeIds = useMemo(() => {
    const ids = new Set();
    if (selectedNodeId) ids.add(selectedNodeId);
    if (selectedEdge) {
      ids.add(selectedEdge.source);
      ids.add(selectedEdge.target);
    }
    for (const edge of visibleEdges) {
      if (edge.source === selectedNodeId || edge.target === selectedNodeId) {
        ids.add(edge.source);
        ids.add(edge.target);
      }
    }
    return ids;
  }, [selectedEdge, selectedNodeId, visibleEdges]);
  const basePositions = useMemo(
    () => arrangeNodes(visibleNodes, graph?.edges || []),
    [graph, visibleNodes]
  );
  const positions = useMemo(
    () => ({ ...basePositions, ...movedPositions }),
    [basePositions, movedPositions]
  );

  const searchResults = useMemo(() => {
    const normalized = search.trim().toLowerCase();
    if (!normalized || !graph) return [];
    return movies
      .filter((movie) => movie.label.toLowerCase().includes(normalized))
      .slice(0, 8);
  }, [movies, search]);

  function selectNode(nodeId) {
    const node = nodesById.get(nodeId);
    if (
      node?.type === "Person" &&
      node.properties.roles?.includes("Reviewer") &&
      !node.properties.roles?.some((role) => role === "Actor" || role === "Director")
    ) {
      setShowReviews(true);
    }
    setSelectedNodeId(nodeId);
    setSelectedEdgeId("");
    setSearch("");
  }

  function selectEdge(edge) {
    if (edge.type === "REVIEWED") setShowReviews(true);
    setSelectedEdgeId(edge.id);
    setSelectedNodeId("");
  }

  function clearSelection() {
    setSelectedNodeId("");
    setSelectedEdgeId("");
    setShowReviews(false);
    setMovedPositions({});
    setViewBox(graphBounds);
  }

  function zoom(factor) {
    setViewBox((current) => {
      const width = Math.min(2300, Math.max(320, current.width * factor));
      const height = (current.height / current.width) * width;
      return {
        x: current.x + (current.width - width) / 2,
        y: current.y + (current.height - height) / 2,
        width,
        height,
      };
    });
  }

  function handlePointerDown(event) {
    if (event.target !== svgRef.current && !event.target.classList.contains("graph-backdrop")) {
      return;
    }
    const svg = svgRef.current;
    svg.setPointerCapture(event.pointerId);
    gestureRef.current = {
      type: "pan",
      clientX: event.clientX,
      clientY: event.clientY,
      viewBox,
    };
  }

  function startDragging(event, nodeId) {
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gestureRef.current = {
      type: "drag",
      nodeId,
      startX: event.clientX,
      startY: event.clientY,
    };
    suppressClickRef.current = false;
  }

  function handlePointerMove(event) {
    const gesture = gestureRef.current;
    if (!gesture) return;

    const deltaX = event.clientX - (gesture.clientX ?? gesture.startX);
    const deltaY = event.clientY - (gesture.clientY ?? gesture.startY);
    if (gesture.type === "drag" && Math.abs(deltaX) + Math.abs(deltaY) > 4) {
      suppressClickRef.current = true;
    }

    if (gesture.type === "drag") {
      const point = pointInGraph(svgRef.current, event);
      if (!point) return;
      setMovedPositions((current) => ({
        ...current,
        [gesture.nodeId]: point,
      }));
      return;
    }

    const bounds = svgRef.current.getBoundingClientRect();
    setViewBox({
      ...gesture.viewBox,
      x: gesture.viewBox.x - (deltaX * gesture.viewBox.width) / bounds.width,
      y: gesture.viewBox.y - (deltaY * gesture.viewBox.height) / bounds.height,
    });
  }

  function handlePointerUp() {
    gestureRef.current = null;
  }

  function handleWheel(event) {
    event.preventDefault();
    zoom(event.deltaY < 0 ? 0.88 : 1.14);
  }

  function renderDetails() {
    if (selectedEdge) {
      const source = nodesById.get(selectedEdge.source);
      const target = nodesById.get(selectedEdge.target);
      return (
        <div className="graph-detail-card graph-node-detail">
          <div className="graph-detail-card-heading">
            <div>
              <span className="graph-detail-eyebrow">RELATIONSHIP</span>
              <h3>{selectedEdge.type.replaceAll("_", " ")}</h3>
              <p>{source?.label} → {target?.label}</p>
            </div>
            <button type="button" onClick={clearSelection} aria-label="Close details">×</button>
          </div>
          {Object.keys(selectedEdge.properties || {}).length > 0 && (
            <dl className="graph-detail-properties">
              {Object.entries(selectedEdge.properties).map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{formatValue(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      );
    }

    if (selectedNode) {
      const relations = (graph?.edges || []).filter(
        (edge) =>
          edge.source === selectedNode.id || edge.target === selectedNode.id
      );

      if (selectedNode.type === "Movie") {
        const { cast = [], director, genres = [], year, rating, synopsis } =
          selectedNode.properties;
        const crew = [
          ...cast.map(({ name, role }) => `${name} acted as ${role}`),
          ...(director ? [`${director} directed`] : []),
        ];

        return (
          <div className="graph-detail-card graph-movie-detail">
            <div className="graph-detail-card-heading">
              <div>
                <h3>{selectedNode.label}</h3>
                <p>{year}{genres.length ? ` · ${genres.join(", ")}` : ""}{rating ? ` · ★ ${rating}` : ""}</p>
              </div>
              <button type="button" onClick={clearSelection} aria-label="Close details">×</button>
            </div>
            <div className="graph-movie-detail-body">
              <div className="graph-poster-placeholder" aria-hidden="true">
                <span>CINERAG</span>
                <strong>{selectedNode.label}</strong>
                <small>{year}</small>
              </div>
              <div className="graph-crew">
                <h4>Crew</h4>
                {crew.length ? (
                  <ul>
                    {crew.map((member) => <li key={member}>{member}</li>)}
                  </ul>
                ) : (
                  <p className="graph-empty-crew">No cast or crew details available.</p>
                )}
              </div>
            </div>
            {synopsis && <p className="graph-movie-synopsis">{synopsis}</p>}
          </div>
        );
      }

      const relatedNodes = relations
        .map((edge) => nodesById.get(
          edge.source === selectedNode.id ? edge.target : edge.source
        ))
        .filter(Boolean);

      return (
        <div className="graph-detail-card graph-node-detail">
          <div className="graph-detail-card-heading">
            <div>
              <span className="graph-detail-eyebrow">{selectedNode.type}</span>
              <h3>{selectedNode.label}</h3>
            </div>
            <button type="button" onClick={clearSelection} aria-label="Close details">×</button>
          </div>
          <dl className="graph-detail-properties">
            {Object.entries(selectedNode.properties || {})
              .filter(([, value]) => value !== null && value !== "" && value.length !== 0)
              .filter(([key]) => !["cast", "synopsis"].includes(key))
              .map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{formatValue(value)}</dd>
                </div>
              ))}
          </dl>
          <h4 className="graph-related-title">Connected to</h4>
          <div className="graph-related-list">
            {relatedNodes.map((node) => (
              <button type="button" key={node.id} onClick={() => selectNode(node.id)}>
                {node.label}
              </button>
            ))}
          </div>
        </div>
      );
    }

    return null;
  }

  return (
    <div className="graph-workspace">
      <section className="graph-panel" aria-label="Interactive movie knowledge graph">
        <header className="graph-panel-header">
          <div className="graph-brand">
            <span className="graph-brand-mark" aria-hidden="true"><i /><i /><i /></span>
            <h2>CineRAG Movies</h2>
          </div>
          {graph && <span className="graph-count">{visibleNodes.length} nodes · {visibleEdges.length} relationships</span>}
        </header>

        <div className="graph-search-wrap">
          <form
            className="graph-search-form"
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(search.trim());
            }}
          >
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search movies"
              aria-label="Search movies"
            />
            <button type="submit">Search</button>
          </form>
          {search.trim() && (
            <div className="graph-search-results">
              <div className="graph-results-title">Search Results</div>
              <table>
                <thead>
                  <tr><th>Movie</th><th>Released</th><th>Overview</th></tr>
                </thead>
                <tbody>
                  {searchResults.length ? searchResults.map((movie) => (
                    <tr key={movie.id}>
                      <td>
                        <button
                          type="button"
                          className="graph-result-movie"
                          onClick={() => selectNode(movie.id)}
                        >
                          {movie.label}
                        </button>
                      </td>
                      <td>{movie.properties.year || "—"}</td>
                      <td title={movie.properties.synopsis}>
                        {movie.properties.synopsis || movie.properties.genres?.join(", ") || "—"}
                      </td>
                    </tr>
                  )) : (
                    <tr><td className="graph-no-results" colSpan="3">No matching movies</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="graph-canvas-wrap">
          {loadError ? (
            <div className="graph-load-error">Couldn’t load the graph: {loadError}</div>
          ) : !graph ? (
            <div className="graph-loading">Loading movie relationships…</div>
          ) : (
            <>
              <svg
                ref={svgRef}
                className="graph-canvas"
                viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
                role="img"
                aria-label="Draggable graph of movies, people, genres, and reviews"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onWheel={handleWheel}
              >
                <rect
                  className="graph-backdrop"
                  x="-2000"
                  y="-2000"
                  width="5200"
                  height="5200"
                />
                <g className="graph-edges">
                  {visibleEdges.map((edge) => {
                    const source = positions[edge.source];
                    const target = positions[edge.target];
                    if (!source || !target) return null;
                    const selected = edge.id === selectedEdgeId;
                    const relevant =
                      (!selectedNodeId && !selectedEdgeId) ||
                      (selectedNodeId &&
                        (edge.source === selectedNodeId || edge.target === selectedNodeId)) ||
                      edge.id === selectedEdgeId;
                    return (
                      <g
                        key={edge.id}
                        className={`graph-edge ${edge.type.toLowerCase()}${selected ? " selected" : ""}${relevant ? "" : " dimmed"}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (suppressClickRef.current) return;
                          selectEdge(edge);
                        }}
                      >
                        <line x1={source.x} y1={source.y} x2={target.x} y2={target.y} />
                        <line
                          className="graph-edge-hit"
                          x1={source.x}
                          y1={source.y}
                          x2={target.x}
                          y2={target.y}
                        />
                      </g>
                    );
                  })}
                </g>
                <g className="graph-nodes">
                  {visibleNodes.map((node) => {
                    const position = positions[node.id];
                    if (!position) return null;
                    const isSelected = node.id === selectedNodeId;
                    const isRelated = relatedNodeIds.has(node.id);
                    const hasSelection = selectedNodeId || selectedEdgeId;
                    const isReviewer =
                      node.type === "Person" &&
                      node.properties.roles?.includes("Reviewer") &&
                      !node.properties.roles?.some((role) => role === "Actor" || role === "Director");
                    return (
                      <g
                        key={node.id}
                        className={`graph-node ${node.type.toLowerCase()}${isSelected ? " selected" : ""}${hasSelection && isRelated ? " related" : ""}${hasSelection && !isRelated ? " dimmed" : ""}${isReviewer ? " reviewer" : ""}`}
                        transform={`translate(${position.x} ${position.y})`}
                        onPointerDown={(event) => startDragging(event, node.id)}
                        onClick={() => {
                          if (suppressClickRef.current) {
                            suppressClickRef.current = false;
                            return;
                          }
                          selectNode(node.id);
                        }}
                        tabIndex={0}
                        role="button"
                        aria-label={`${node.type}: ${node.label}`}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            selectNode(node.id);
                          }
                        }}
                      >
                        <title>{node.label}</title>
                        <circle r={node.type === "Genre" ? 6 : isReviewer ? 7 : 10} />
                        <text y={node.type === "Genre" ? 14 : 18}>
                          {node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
              <div className="graph-zoom-controls" aria-label="Graph controls">
                <button type="button" onClick={() => zoom(0.82)} aria-label="Zoom in">+</button>
                <button type="button" onClick={() => zoom(1.22)} aria-label="Zoom out">−</button>
                <button type="button" onClick={() => setViewBox(graphBounds)}>Fit</button>
              </div>
            </>
          )}
        </div>

        <div className="graph-legend">
          <span><i className="movie-dot" /> Movies</span>
          <span><i className="person-dot" /> People</span>
          <span><i className="genre-dot" /> Genres</span>
          <label>
            <input
              type="checkbox"
              checked={showReviews}
              onChange={(event) => {
                setShowReviews(event.target.checked);
                if (!event.target.checked && selectedEdge?.type === "REVIEWED") {
                  clearSelection();
                }
              }}
            />
            Reviews
          </label>
        </div>
        <p className="graph-instructions">Drag nodes · drag background to pan · scroll to zoom</p>
      </section>

      {(selectedNode || selectedEdge) && (
        <aside className="graph-details-panel" aria-label="Selected movie or relationship details">
          {renderDetails()}
        </aside>
      )}
    </div>
  );
}
