import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let loadPromise = null;
let movieData = null;

const NEO4J_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_OLLAMA_MODEL = "qwen3.5:4b";

export function getChatRuntime() {
  return {
    model: process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL,
  };
}

async function answerWithOllama(question, movieContext) {
  const baseUrl = (
    process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434"
  ).replace(/\/+$/, "");
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
  let response;

  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        messages: [
          {
            role: "system",
            content:
              "You are CineRAG, a friendly movie assistant. Answer briefly and clearly, using only the supplied movie data. If it does not contain the answer, say you couldn't find it in the movie database. Do not invent movie facts.",
          },
          {
            role: "user",
            content: `MOVIE DATA:\n${movieContext}\n\nQUESTION: ${question}`,
          },
        ],
      }),
    });
  } catch (err) {
    throw new Error(
      `Could not connect to Ollama at ${baseUrl}. Start Ollama and check that it is reachable. ${
        err instanceof Error ? err.message : ""
      }`.trim()
    );
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Ollama returned an invalid response (${response.status}).`);
  }

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        `Ollama model "${model}" was not found. Check the name with "ollama list" and make sure the model is available.`
      );
    }

    const detail =
      typeof result?.error === "string" ? result.error : "Unknown Ollama error";
    throw new Error(`Ollama request failed (${response.status}): ${detail}`);
  }

  const answer = result?.message?.content;
  if (typeof answer !== "string" || !answer.trim()) {
    throw new Error("Ollama returned an empty chat response.");
  }

  return cleanAnswer(answer);
}

/* -------------------------------------------------------------------------- */
/* File loading                                                               */
/* -------------------------------------------------------------------------- */

function findFile(names) {
  for (const name of names) {
    const candidates = [
      path.join(process.cwd(), name),
      path.join(process.cwd(), "server", name),
      path.join(__dirname, "..", "server", name),
      path.join(__dirname, name),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Parse notes into movies and reviews                                        */
/* -------------------------------------------------------------------------- */

function parseMovieData(text) {
  // ---- Section 1: movies ---------------------------------------------------
  const moviesSection = text.split(/^Section 2\b/m)[0];
  const movies = [];
  let currentMovie = null;

  for (const line of moviesSection.split(/\r?\n/)) {
    const titleMatch = line.match(/^(.+?)\s*\((\d{4})\)\s*$/);

    if (titleMatch) {
      currentMovie = {
        title: titleMatch[1].trim(),
        year: titleMatch[2],
        genres: [],
        director: "",
        rating: "",
        runtime: "",
        language: "",
        country: "",
        cast: [],
        synopsis: "",
      };

      movies.push(currentMovie);
      continue;
    }

    if (!currentMovie) continue;

    const metadata = line.match(
      /Genres:\s*(.*?)\s*\|\s*Director:\s*(.*?)\s*\|\s*Rating:\s*([\d.]+)(?:\/10)?(?:\s*\|\s*Runtime:\s*(.*?)\s*\|\s*Language:\s*(.*?)\s*\|\s*Country:\s*(.*))?/
    );

    if (metadata) {
      currentMovie.genres = metadata[1]
        .split(",")
        .map((genre) => genre.trim())
        .filter(Boolean);

      currentMovie.director = metadata[2].trim();
      currentMovie.rating = metadata[3];
      currentMovie.runtime = metadata[4]?.trim() || "";
      currentMovie.language = metadata[5]?.trim() || "";
      currentMovie.country = metadata[6]?.trim() || "";
    }

    const castLine = line.match(/^Cast:\s*(.*)$/);

    if (castLine) {
      currentMovie.cast = [
        ...castLine[1].matchAll(/([^,]+?) as ([^,]+?)(?:, |$)/g),
      ].map(([, name, role]) => ({
        name: name.trim(),
        role: role.trim(),
      }));
    }

    const synopsis = line.match(/^Synopsis:\s*(.*)$/);

    if (synopsis) {
      currentMovie.synopsis = synopsis[1].trim();
    }
  }

  // Longest titles first so "The Signal Room 2" wins over "The Signal Room".
  const titlesByLength = movies
    .map(({ title }) => title)
    .sort((a, b) => b.length - a.length);

  const peopleSection = (text.split(/^Section 2\b/m)[1] || "").split(
    /^Section 3\b/m
  )[0];
  const people = [];

  for (const line of peopleSection.split(/\r?\n/)) {
    const match = line.match(/^(.+?)(\d{4})(.*)$/);
    if (!match) continue;

    const roles = [];
    if (/Actor/.test(match[3])) roles.push("Actor");
    if (/Director/.test(match[3])) roles.push("Director");
    if (!roles.length) continue;

    people.push({
      name: match[1].trim(),
      born: Number(match[2]),
      roles,
    });
  }

  const relationshipsSection = (text.split(/^Section 3\b/m)[1] || "").split(
    /^Section 4\b/m
  )[0];
  const relationships = [];

  for (const line of relationshipsSection.split(/\r?\n/)) {
    const match = line.trim().match(/^(.+?)\s*(DIRECTED|ACTED_?IN)\s*(.+)$/);
    if (!match) continue;

    const rest = match[3].trim();
    const movie = titlesByLength.find((title) => rest.startsWith(title));
    if (!movie) continue;

    const role = rest
      .slice(movie.length)
      .trim()
      .replace(/^[—–-]+$/, "");

    relationships.push({
      person: match[1].trim(),
      type: match[2] === "DIRECTED" ? "DIRECTED" : "ACTED_IN",
      movie,
      role,
    });
  }

  // ---- Section 4: reviews --------------------------------------------------
  const reviews = [];
  const reviewsSection = text.split(/^Section 4\b/m)[1] || "";

  for (const line of reviewsSection.split(/\r?\n/)) {
    if (!line || line.trim() === "ReviewerMovieStarsComment") continue;

    const title = titlesByLength.find((candidate) => line.includes(candidate));

    if (!title) continue;

    const titleIndex = line.indexOf(title);
    const reviewer = line.slice(0, titleIndex).trim();
    const review = line
      .slice(titleIndex + title.length)
      .match(/^([\d.]+)\s*(.*)$/);

    if (!review || !reviewer) continue;

    reviews.push({
      reviewer,
      movie: title,
      stars: Number(review[1]),
      comment: review[2].trim(),
    });
  }

  return { movies, people, relationships, reviews };
}

/* -------------------------------------------------------------------------- */
/* Neo4j (HTTP Query API)                                                     */
/* -------------------------------------------------------------------------- */

async function queryGraph(statement, parameters = {}) {
  const uri = process.env.NEO4J_URI?.trim();
  const username = process.env.NEO4J_USERNAME?.trim() || process.env.NEO4J_USER?.trim();
  const password = process.env.NEO4J_PASSWORD;
  const configuredDatabase = process.env.NEO4J_DATABASE?.trim();

  if (!uri || !username || !password) {
    throw new Error(
      "Neo4j is not configured. Set NEO4J_URI, NEO4J_USERNAME (or NEO4J_USER), and NEO4J_PASSWORD in the backend environment."
    );
  }

  let parsedUri;

  try {
    parsedUri = new URL(uri);
  } catch {
    throw new Error("NEO4J_URI must be a valid Neo4j Aura URI.");
  }

  const boltProtocols = ["neo4j+s:", "bolt+s:"];
  if (
    (!boltProtocols.includes(parsedUri.protocol) &&
      parsedUri.protocol !== "https:") ||
    !parsedUri.hostname
  ) {
    throw new Error(
      "NEO4J_URI must be an Aura neo4j+s:// or bolt+s:// URI, or an HTTPS Query API URI."
    );
  }

  const database =
    configuredDatabase ||
    (parsedUri.hostname.endsWith(".databases.neo4j.io")
      ? parsedUri.hostname.split(".")[0]
      : "neo4j");

  // neo4j+s URIs describe the Bolt endpoint (usually port 7687), not HTTPS.
  const host = boltProtocols.includes(parsedUri.protocol)
    ? parsedUri.hostname
    : parsedUri.host;
  const endpoint = `https://${host}/db/${encodeURIComponent(database)}/query/v2`;

  let response;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    NEO4J_REQUEST_TIMEOUT_MS
  );

  try {
    response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString(
          "base64"
        )}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ statement, parameters }),
    });
  } catch (err) {
    console.error("Neo4j fetch failed:", {
      message: err.message,
      cause: err.cause?.message,
      code: err.cause?.code,
      hostname: parsedUri.hostname,
    });

    if (err.name === "AbortError") {
      throw new Error(
        `Neo4j request timed out after ${NEO4J_REQUEST_TIMEOUT_MS / 1000} seconds. Check that the Aura instance is running and reachable.`
      );
    }

    throw new Error(
      `Could not reach Neo4j at ${parsedUri.hostname}: ${err.cause?.code || err.message}`
    );
  } finally {
    clearTimeout(timeout);
  }

  const responseText = await response.text();
  let result;

  try {
    result = responseText ? JSON.parse(responseText) : {};
  } catch {
    if (!response.ok) {
      throw new Error(
        `Neo4j request failed (${response.status}) with a non-JSON response.`
      );
    }

    throw new Error("Neo4j returned an invalid JSON response.");
  }

  if (!response.ok) {
    const errors = Array.isArray(result.errors)
      ? result.errors
          .map(({ code, message }) => [code, message].filter(Boolean).join(": "))
          .filter(Boolean)
          .join("; ")
      : result.message || response.statusText;
    throw new Error(`Neo4j request failed (${response.status}): ${errors}`);
  }

  if (result.errors?.length) {
    throw new Error(
      `Neo4j query failed: ${result.errors
        .map(({ code, message }) =>
          [code, message].filter(Boolean).join(": ")
        )
        .join("; ")}`
    );
  }

  if (!Array.isArray(result.data?.values)) {
    throw new Error("Neo4j returned a response without query results.");
  }

  return result.data.values;
}

export async function checkNeo4jConnection() {
  const rows = await queryGraph("RETURN 1 AS connected");
  if (rows[0]?.[0] !== 1) {
    throw new Error("Neo4j connection check returned an unexpected result.");
  }
}

/* -------------------------------------------------------------------------- */
/* Load notes (txt first, then pdf)                                           */
/* -------------------------------------------------------------------------- */

async function loadPdf() {
  const txtPath = findFile(["notes.txt", "data/notes.txt"]);

  if (txtPath) {
    const text = fs.readFileSync(txtPath, "utf8");
    movieData = parseMovieData(text);

    console.log(
      `Parsed movie data: ${movieData.movies.length} movies, ${movieData.reviews.length} reviews`
    );

    return;
  }

  const pdfPath = findFile(["notes.pdf", "data/notes.pdf"]);

  if (!pdfPath) {
    throw new Error("notes.txt or notes.pdf not found in the project.");
  }

  const { default: pdfParse } = await import("pdf-parse");
  const data = await pdfParse(fs.readFileSync(pdfPath));

  movieData = parseMovieData(data.text);

  console.log(
    `Parsed movie data: ${movieData.movies.length} movies, ${movieData.reviews.length} reviews`
  );
}

function loadMovieData() {
  if (movieData) return Promise.resolve(movieData);

  if (!loadPromise) {
    loadPromise = loadPdf().catch((err) => {
      loadPromise = null;
      throw err;
    });
  }

  return loadPromise;
}

export async function getMovieGraph() {
  await loadMovieData();

  const { movies, people, relationships, reviews } = movieData;
  const nodes = new Map();
  const edges = [];
  let edgeIndex = 0;

  function ensurePerson(name, role, born) {
    const id = `person:${name}`;
    let node = nodes.get(id);
    if (!node) {
      node = {
        id,
        label: name,
        type: "Person",
        properties: { roles: [], born: born || null },
        roleSet: new Set(),
      };
      nodes.set(id, node);
    }

    if (role) node.roleSet.add(role);
    if (born && !node.properties.born) node.properties.born = born;
    return id;
  }

  function addEdge(source, target, type, properties = {}) {
    edges.push({
      id: `relationship:${edgeIndex++}`,
      source,
      target,
      type,
      properties,
    });
  }

  for (const person of people) {
    for (const role of person.roles) {
      ensurePerson(person.name, role, person.born);
    }
  }

  for (const movie of movies) {
    const movieId = `movie:${movie.title}`;
    nodes.set(movieId, {
      id: movieId,
      label: movie.title,
      type: "Movie",
      properties: {
        year: movie.year,
        rating: movie.rating,
        runtime: movie.runtime,
        language: movie.language,
        country: movie.country,
        director: movie.director,
        genres: movie.genres,
        cast: movie.cast,
        synopsis: movie.synopsis,
      },
    });

    for (const genre of movie.genres) {
      const genreId = `genre:${genre}`;
      if (!nodes.has(genreId)) {
        nodes.set(genreId, {
          id: genreId,
          label: genre,
          type: "Genre",
          properties: {},
        });
      }
      addEdge(movieId, genreId, "IN_GENRE");
    }
  }

  for (const relationship of relationships) {
    const personId = ensurePerson(
      relationship.person,
      relationship.type === "DIRECTED" ? "Director" : "Actor"
    );
    addEdge(personId, `movie:${relationship.movie}`, relationship.type, {
      role: relationship.role,
    });
  }

  for (const review of reviews) {
    const reviewerId = ensurePerson(review.reviewer, "Reviewer");
    addEdge(reviewerId, `movie:${review.movie}`, "REVIEWED", {
      stars: review.stars,
      comment: review.comment,
    });
  }

  return {
    nodes: [...nodes.values()].map(({ roleSet, ...node }) => ({
      ...node,
      properties: roleSet
        ? { ...node.properties, roles: [...roleSet] }
        : node.properties,
    })),
    edges,
  };
}

function normalizeText(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function formatMovie(movie) {
  return [
    `${movie.title} (${movie.year})`,
    movie.genres.length && `Genre: ${movie.genres.join(", ")}`,
    movie.director && `Director: ${movie.director}`,
    movie.rating && `Rating: ${movie.rating}/10`,
    movie.cast.length &&
      `Cast: ${movie.cast.map(({ name, role }) => `${name} as ${role}`).join(", ")}`,
    movie.synopsis && `Synopsis: ${movie.synopsis}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function answerLocally(question) {
  const { movies, reviews } = movieData;
  const normalizedQuestion = normalizeText(question);
  const matchedMovies = movies.filter((movie) =>
    normalizedQuestion.includes(normalizeText(movie.title))
  );

  if (matchedMovies.length) {
    return matchedMovies.map((movie) => {
      const movieReviews = reviews
        .filter((review) => review.movie === movie.title)
        .slice(0, 2)
        .map(({ reviewer, stars, comment }) =>
          `${reviewer} (${stars}/10): ${comment}`
        );

      return [
        formatMovie(movie),
        movieReviews.length && `Reviews: ${movieReviews.join(" | ")}`,
      ]
        .filter(Boolean)
        .join("\n");
    }).join("\n\n");
  }

  const yearMatch = normalizedQuestion.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? Number(yearMatch[0]) : null;
  const isAfterYear = /\b(after|newer than)\b/.test(normalizedQuestion);
  const isSinceYear = /\bsince\b/.test(normalizedQuestion);
  const isBeforeYear = /\b(before|older than)\b/.test(normalizedQuestion);
  const yearFiltered = year
    ? movies.filter((movie) => {
        const movieYear = Number(movie.year);
        if (isAfterYear) {
          return movieYear > year;
        }
        if (isSinceYear) {
          return movieYear >= year;
        }
        if (isBeforeYear) {
          return movieYear < year;
        }
        return movieYear === year;
      })
    : movies;

  if (/\b(average|avg|mean)\b/.test(normalizedQuestion) &&
      /\b(rating|rated|score)\b/.test(normalizedQuestion)) {
    const genre = movies
      .flatMap((movie) => movie.genres)
      .find((name) => normalizedQuestion.includes(normalizeText(name)));
    const ratedMovies = yearFiltered.filter(
      (movie) =>
        movie.rating &&
        (!genre || movie.genres.includes(genre))
    );

    if (ratedMovies.length) {
      const average =
        ratedMovies.reduce((sum, movie) => sum + Number(movie.rating), 0) /
        ratedMovies.length;
      return `The average rating${
        genre ? ` for ${genre} movies` : ""
      } is ${average.toFixed(1)}/10 across ${ratedMovies.length} movies.`;
    }
  }

  const genres = [...new Set(movies.flatMap((movie) => movie.genres))];
  const matchedGenres = genres.filter((genre) =>
    normalizedQuestion.includes(normalizeText(genre))
  );
  const person = [...new Set(
    movies.flatMap((movie) => [
      movie.director,
      ...movie.cast.map(({ name }) => name),
    ])
  )].find(
    (name) =>
      name && normalizedQuestion.includes(normalizeText(name))
  );

  if (person) {
    const personMovies = movies.filter(
      (movie) =>
        movie.director === person ||
        movie.cast.some(({ name }) => name === person)
    );
    if (personMovies.length) {
      return `${person} is associated with ${personMovies.length} movie${
        personMovies.length === 1 ? "" : "s"
      }:\n${personMovies.map(formatMovie).join("\n")}`;
    }
  }

  if (matchedGenres.length || year) {
    let filtered = yearFiltered.filter((movie) =>
      matchedGenres.every((genre) => movie.genres.includes(genre))
    );
    if (!filtered.length && matchedGenres.length > 1) {
      filtered = yearFiltered.filter((movie) =>
        matchedGenres.some((genre) => movie.genres.includes(genre))
      );
    }

    filtered.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
    if (filtered.length) {
      const yearDescription = year
        ? isAfterYear
          ? `released after ${year}`
          : isSinceYear
            ? `released since ${year}`
            : isBeforeYear
              ? `released before ${year}`
              : `released in ${year}`
        : "";
      const label = [
        matchedGenres.length && matchedGenres.join(" / "),
        yearDescription,
      ].filter(Boolean).join(" ");
      return `Here are ${label ? `${label} ` : ""}from the dataset, sorted by rating:\n${filtered
        .slice(0, 5)
        .map(formatMovie)
        .join("\n")}`;
    }
  }

  const ignoredWords = new Set([
    "about", "after", "and", "are", "before", "can", "cast", "find",
    "for", "from", "give", "movie", "movies", "recommend", "show", "some",
    "tell", "the", "what", "when", "where", "which", "who", "with",
  ]);
  const keywords = normalizedQuestion
    .split(" ")
    .filter((word) => word.length > 2 && !ignoredWords.has(word));
  const scored = movies
    .map((movie) => {
      const title = normalizeText(movie.title);
      const synopsis = normalizeText(movie.synopsis);
      const details = normalizeText(
        `${movie.genres.join(" ")} ${movie.director} ${movie.cast
          .map(({ name, role }) => `${name} ${role}`)
          .join(" ")}`
      );
      const score = keywords.reduce(
        (total, word) =>
          total +
          (title.includes(word) ? 4 : 0) +
          (synopsis.includes(word) ? 2 : 0) +
          (details.includes(word) ? 1 : 0),
        0
      );
      return { movie, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || Number(b.movie.rating) - Number(a.movie.rating))
    .slice(0, 3)
    .map(({ movie }) => movie);

  if (scored.length) {
    return `These movies look relevant to your question:\n${scored
      .map(formatMovie)
      .join("\n")}`;
  }

  return "I couldn't find that in the movie dataset. Try asking about a movie title, actor, director, genre, or release year.";
}

/* -------------------------------------------------------------------------- */
/* Answer cleanup + RAG entry point                                           */
/* -------------------------------------------------------------------------- */

export function cleanAnswer(text) {
  if (!text) return text;

  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .split("\n")
    .map((line) => {
      const bullet = line.trim().match(/^[-*•]\s+(.*)$/);
      return bullet ? `🍿 ${bullet[1]}` : line.trim();
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function runRAG(question) {
  await loadMovieData();
  return answerWithOllama(question, answerLocally(question));
}