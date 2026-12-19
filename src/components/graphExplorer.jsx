import { useEffect, useMemo, useRef, useState } from "react";

const graphBounds = { x: 0, y: 0, width: 1200, height: 1100 };

function arrangeNodes(nodes) {
  const grouped = {
    Genre: [],
    Movie: [],
    Person: [],
  };

  for (const node of nodes) {
    const group =
      node.type === "Genre"
        ? "Genre"
        : node.type === "Movie"
          ? "Movie"
          : "Person";
    grouped[group].push(node);
  }

  const center = { x: 600, y: 550 };
  const radii = { Genre: 115, Movie: 275, Person: 455 };
  const positions = {};

  for (const [type, group] of Object.entries(grouped)) {
    group.sort((a, b) => a.label.localeCompare(b.label));
    group.forEach((node, index) => {
      const isReviewer =
        type === "Person" && node.properties.roles?.includes("Reviewer");
      const radius = isReviewer ? 515 : radii[type];
      const angle =
        (index / Math.max(group.length, 1)) * Math.PI * 2 -
        Math.PI / 2 +
        (type === "Genre" ? 0 : Math.PI / 5);
      positions[node.id] = {
        x: center.x + Math.cos(angle) * radius,
        y: center.y + Math.sin(angle) * radius,
      };
    });
  }

  return positions;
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
  const [positions, setPositions] = useState({});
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
          setPositions(arrangeNodes(result.nodes));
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

  const visibleEdges = (graph?.edges || []).filter(
    (edge) => showReviews || edge.type !== "REVIEWED"
  );
  const visibleNodes = (graph?.nodes || []).filter((node) => {
    const isReviewOnly =
      node.type === "Person" &&
      node.properties.roles?.includes("Reviewer") &&
      !node.properties.roles?.some((role) => role === "Actor" || role === "Director");
    return showReviews || !isReviewOnly;
  });

  const connectedIds = useMemo(() => {
    const ids = new Set();
    if (selectedNodeId) ids.add(selectedNodeId);
    if (selectedEdge) {
      ids.add(selectedEdge.source);
      ids.add(selectedEdge.target);
    }
    for (const edge of graph?.edges || []) {
      if (edge.source === selectedNodeId) ids.add(edge.target);
      if (edge.target === selectedNodeId) ids.add(edge.source);
    }
    return ids;
  }, [graph, selectedEdge, selectedNodeId]);

  const searchResults = useMemo(() => {
    const normalized = search.trim().toLowerCase();
    if (!normalized || !graph) return [];
    return graph.nodes
      .filter((node) => node.label.toLowerCase().includes(normalized))
      .sort((a, b) => {
        if (a.type === "Movie" && b.type !== "Movie") return -1;
        if (b.type === "Movie" && a.type !== "Movie") return 1;
        return a.label.localeCompare(b.label);
      })
      .slice(0, 8);
  }, [graph, search]);

  function selectNode(nodeId) {
    setSelectedNodeId(nodeId);
    setSelectedEdgeId("");
    setSearch("");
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
      setPositions((current) => ({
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

  function selectMovieFromList(movie) {
    selectNode(movie.id);
  }

  function renderDetails() {
    if (selectedEdge) {
      const source = nodesById.get(selectedEdge.source);
      const target = nodesById.get(selectedEdge.target);
      return (
        <>
          <div className="graph-detail-eyebrow">RELATIONSHIP</div>
          <h3>{selectedEdge.type.replaceAll("_", " ")}</h3>
          <p className="graph-edge-path">{source?.label} → {target?.label}</p>
          {Object.entries(selectedEdge.properties || {}).map(([key, value]) => (
            <div className="graph-property" key={key}>
              <span>{key}</span>
              <p>{formatValue(value)}</p>
            </div>
          ))}
          <button
            type="button"
            className="graph-clear-selection"
            onClick={() => setSelectedEdgeId("")}
          >
            Back to movies
          </button>
        </>
      );
    }

    if (selectedNode) {
      const relations = (graph?.edges || []).filter(
        (edge) =>
          edge.source === selectedNode.id || edge.target === selectedNode.id
      );
      return (
        <>
          <div className="graph-detail-eyebrow">{selectedNode.type}</div>
          <h3>{selectedNode.label}</h3>
          {Object.entries(selectedNode.properties || {})
            .filter(([, value]) => value !== null && value !== "" && value.length !== 0)
            .map(([key, value]) => (
              <div className="graph-property" key={key}>
                <span>{key}</span>
                <p>{formatValue(value)}</p>
              </div>
            ))}
          <div className="graph-relations-heading">
            Relationships <span>{relations.length}</span>
          </div>
          <div className="graph-relation-list">
            {relations.map((edge) => {
              const otherId =
                edge.source === selectedNode.id ? edge.target : edge.source;
              const other = nodesById.get(otherId);
              return (
                <button
                  type="button"
                  className="graph-relation-item"
                  key={edge.id}
                  onClick={() => {
                    setSelectedEdgeId(edge.id);
                    setSelectedNodeId("");
                  }}
                >
                  <span>{edge.type.replaceAll("_", " ")}</span>
                  <strong>{other?.label || "Unknown"}</strong>
                  {edge.properties?.role && <small>{edge.properties.role}</small>}
                  {edge.properties?.stars != null && (
                    <small>⭐ {edge.properties.stars}/10 · {edge.properties.comment}</small>
                  )}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="graph-clear-selection"
            onClick={() => {
              setSelectedNodeId("");
              setSelectedEdgeId("");
            }}
          >
            Show all movies
          </button>
        </>
      );
    }

    return (
      <>
        <div className="graph-detail-eyebrow">MOVIE INDEX</div>
        <h3>All movies <span>{movies.length}</span></h3>
        <p className="graph-detail-hint">Select a movie or a graph node to inspect its details and connections.</p>
        <div className="graph-movie-list">
          {movies.map((movie) => (
            <button
              type="button"
              key={movie.id}
              onClick={() => selectMovieFromList(movie)}
            >
              <span>{movie.label}</span>
              <small>{movie.properties.year} · ⭐ {movie.properties.rating}</small>
            </button>
          ))}
        </div>
      </>
    );
  }

  return (
    <>
      <section className="graph-panel" aria-label="Interactive movie knowledge graph">
        <header className="graph-panel-header">
          <div>
            <span className="graph-kicker">CINERAG / DATA MAP</span>
            <h2>Movie graph</h2>
          </div>
          {graph && <span className="graph-count">{visibleNodes.length} nodes · {visibleEdges.length} links</span>}
        </header>

        <div className="graph-search-wrap">
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a movie or person..."
            aria-label="Search graph nodes"
          />
          {searchResults.length > 0 && (
            <div className="graph-search-results">
              {searchResults.map((node) => (
                <button type="button" key={node.id} onClick={() => selectNode(node.id)}>
                  <span>{node.label}</span><small>{node.type}</small>
                </button>
              ))}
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
                      !selectedNodeId ||
                      edge.source === selectedNodeId ||
                      edge.target === selectedNodeId;
                    return (
                      <g
                        key={edge.id}
                        className={`graph-edge ${edge.type.toLowerCase()}${selected ? " selected" : ""}${relevant ? "" : " dimmed"}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (suppressClickRef.current) return;
                          setSelectedEdgeId(edge.id);
                          setSelectedNodeId("");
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
                    const isRelated = connectedIds.has(node.id);
                    const isReviewer =
                      node.type === "Person" &&
                      node.properties.roles?.includes("Reviewer") &&
                      !node.properties.roles?.some((role) => role === "Actor" || role === "Director");
                    return (
                      <g
                        key={node.id}
                        className={`graph-node ${node.type.toLowerCase()}${isSelected ? " selected" : ""}${selectedNodeId && isRelated ? " related" : ""}${selectedNodeId && !isRelated ? " dimmed" : ""}${isReviewer ? " reviewer" : ""}`}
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
                        <circle r={node.type === "Movie" ? 16 : node.type === "Genre" ? 11 : isReviewer ? 7 : 12} />
                        <text y={node.type === "Movie" ? 29 : 25}>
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
              onChange={(event) => setShowReviews(event.target.checked)}
            />
            Reviews
          </label>
        </div>
        <p className="graph-instructions">Drag nodes · drag background to pan · scroll to zoom</p>
      </section>

      <aside className="graph-details-panel" aria-label="Selected movie or relationship details">
        <div className="graph-details-content">
          {renderDetails()}
        </div>
      </aside>
    </>
  );
}
