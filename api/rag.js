import neo4j from "neo4j-driver";

const NEO4J_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_OLLAMA_MODEL = "qwen3.5:4b";
let neo4jDriver = null;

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
/* Neo4j data access                                                          */
/* -------------------------------------------------------------------------- */

function getNeo4jConfig() {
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
    throw new Error("NEO4J_URI must be a valid Neo4j connection URI.");
  }

  const queryApiProtocols = ["neo4j+s:", "bolt+s:", "https:"];
  const driverProtocols = [
    "neo4j:",
    "neo4j+ssc:",
    "bolt:",
    "bolt+ssc:",
  ];
  if (
    (!queryApiProtocols.includes(parsedUri.protocol) &&
      !driverProtocols.includes(parsedUri.protocol)) ||
    !parsedUri.hostname
  ) {
    throw new Error(
      "NEO4J_URI must use neo4j://, neo4j+s://, neo4j+ssc://, bolt://, bolt+s://, bolt+ssc://, or an HTTPS Query API URI."
    );
  }

  return {
    uri,
    username,
    password,
    parsedUri,
    database:
      configuredDatabase ||
      (parsedUri.hostname.endsWith(".databases.neo4j.io")
        ? parsedUri.hostname.split(".")[0]
        : "neo4j"),
  };
}

function getNeo4jDriver(config) {
  if (!neo4jDriver) {
    neo4jDriver = neo4j.driver(
      config.uri,
      neo4j.auth.basic(config.username, config.password),
      { connectionTimeout: NEO4J_REQUEST_TIMEOUT_MS }
    );
  }

  return neo4jDriver;
}

function toJavaScriptValue(value) {
  if (neo4j.isInt(value)) {
    return value.inSafeRange() ? value.toNumber() : value.toString();
  }
  if (Array.isArray(value)) return value.map(toJavaScriptValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        toJavaScriptValue(item),
      ])
    );
  }
  return value;
}

async function queryGraphWithDriver(config, statement, parameters) {
  const session = getNeo4jDriver(config).session({
    database: config.database,
  });

  try {
    const result = await session.run(statement, parameters);
    return result.records.map((record) =>
      Array.from(record.values(), toJavaScriptValue)
    );
  } catch (err) {
    throw new Error(
      `Could not query Neo4j at ${config.parsedUri.hostname}: ${err.message}`
    );
  } finally {
    await session.close();
  }
}

async function queryGraphWithHttp(config, statement, parameters) {
  const secureBoltProtocols = ["neo4j+s:", "bolt+s:"];
  const host = secureBoltProtocols.includes(config.parsedUri.protocol)
    ? config.parsedUri.hostname
    : config.parsedUri.host;
  const endpoint = `https://${host}/db/${encodeURIComponent(
    config.database
  )}/query/v2`;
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
        Authorization: `Basic ${Buffer.from(
          `${config.username}:${config.password}`
        ).toString(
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
      hostname: config.parsedUri.hostname,
    });

    if (err.name === "AbortError") {
      throw new Error(
        `Neo4j request timed out after ${NEO4J_REQUEST_TIMEOUT_MS / 1000} seconds. Check that the Aura instance is running and reachable.`
      );
    }

    throw new Error(
      `Could not reach Neo4j at ${config.parsedUri.hostname}: ${
        err.cause?.code || err.message
      }`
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

async function queryGraph(statement, parameters = {}) {
  const config = getNeo4jConfig();
  if (["neo4j+s:", "bolt+s:", "https:"].includes(config.parsedUri.protocol)) {
    return queryGraphWithHttp(config, statement, parameters);
  }
  return queryGraphWithDriver(config, statement, parameters);
}

export async function checkNeo4jConnection() {
  const rows = await queryGraph("RETURN 1 AS connected");
  if (rows[0]?.[0] !== 1) {
    throw new Error("Neo4j connection check returned an unexpected result.");
  }
}

/* -------------------------------------------------------------------------- */
/* Load movies, people, and reviews from Neo4j                                */
/* -------------------------------------------------------------------------- */

async function loadMovieData() {
  const movieRows = await queryGraph(`
    MATCH (movie)
    WHERE movie:Movie OR movie:MOVIE
    RETURN
      coalesce(movie.title, movie.movie_title) AS title,
      coalesce(movie.year, movie.movie_year) AS year,
      coalesce(movie.genres, movie.movie_genres) AS genres,
      coalesce(movie.director, movie.movie_director) AS director,
      coalesce(movie.rating, movie.movie_rating) AS rating,
      coalesce(movie.runtime, movie.movie_runtime) AS runtime,
      coalesce(movie.language, movie.movie_language) AS language,
      coalesce(movie.country, movie.movie_country) AS country,
      coalesce(movie.synopsis, movie.movie_synopsis) AS synopsis
    ORDER BY title
  `);
  const relationshipRows = await queryGraph(`
    MATCH (person:Person)-[relationship]->(movie)
    WHERE (movie:Movie OR movie:MOVIE)
      AND type(relationship) IN ['ACTED_IN', 'DIRECTED', 'REVIEWED']
    RETURN
      coalesce(person.name, person.person_name) AS personName,
      coalesce(person.born, person.person_born) AS born,
      type(relationship) AS relationshipType,
      coalesce(movie.title, movie.movie_title) AS movieTitle,
      relationship.role AS role,
      relationship.stars AS stars,
      relationship.comment AS comment
    ORDER BY movieTitle, relationshipType, personName
  `);

  const movies = new Map();
  for (const row of movieRows) {
    const [
      title,
      year,
      genresValue,
      director,
      rating,
      runtime,
      language,
      country,
      synopsis,
    ] = row;

    if (typeof title !== "string" || !title.trim()) {
      throw new Error("Neo4j returned a Movie node without a title.");
    }

    const genres = Array.isArray(genresValue)
      ? genresValue.map(String).map((genre) => genre.trim()).filter(Boolean)
      : typeof genresValue === "string"
        ? genresValue.split(",").map((genre) => genre.trim()).filter(Boolean)
        : [];

    movies.set(title, {
      title,
      year: year == null ? "" : String(year),
      genres,
      director: director == null ? "" : String(director),
      rating: rating == null ? "" : String(rating),
      runtime: runtime == null ? "" : String(runtime),
      language: language == null ? "" : String(language),
      country: country == null ? "" : String(country),
      cast: [],
      synopsis: synopsis == null ? "" : String(synopsis),
    });
  }

  if (!movies.size) {
    throw new Error(
      "No :Movie nodes were found in Neo4j. Import the movie graph before using CineRAG."
    );
  }

  const people = new Map();
  const relationships = [];
  const reviews = [];

  function ensurePerson(name, born, role) {
    if (typeof name !== "string" || !name.trim()) {
      throw new Error("Neo4j returned a movie relationship without a person name.");
    }

    let person = people.get(name);
    if (!person) {
      person = {
        name,
        born: born == null ? null : born,
        roles: new Set(),
      };
      people.set(name, person);
    }

    if (role) person.roles.add(role);
    if (person.born == null && born != null) person.born = born;
  }

  for (const row of relationshipRows) {
    const [personName, born, type, movieTitle, role, stars, comment] = row;
    const movie = movies.get(movieTitle);

    if (!movie) {
      throw new Error(
        `Neo4j relationship points to a Movie without a title: ${movieTitle || "unknown"}`
      );
    }

    if (type === "ACTED_IN") {
      ensurePerson(personName, born, "Actor");
      movie.cast.push({
        name: personName,
        role: role == null ? "" : String(role),
      });
      relationships.push({
        person: personName,
        type,
        movie: movieTitle,
        role: role == null ? "" : String(role),
      });
    } else if (type === "DIRECTED") {
      ensurePerson(personName, born, "Director");
      const directors = movie.director.split(", ").filter(Boolean);
      if (!directors.includes(personName)) {
        directors.push(personName);
        movie.director = directors.join(", ");
      }
      relationships.push({ person: personName, type, movie: movieTitle, role: "" });
    } else if (type === "REVIEWED") {
      ensurePerson(personName, born, "Reviewer");
      reviews.push({
        reviewer: personName,
        movie: movieTitle,
        stars: stars == null ? "" : Number(stars),
        comment: comment == null ? "" : String(comment),
      });
    }
  }

  return {
    movies: [...movies.values()],
    people: [...people.values()].map((person) => ({
      ...person,
      roles: [...person.roles],
    })),
    relationships,
    reviews,
  };
}

export async function getMovieGraph() {
  const { movies, people, relationships, reviews } = await loadMovieData();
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
      `Cast: ${movie.cast
        .map(({ name, role }) => (role ? `${name} as ${role}` : name))
        .join(", ")}`,
    movie.synopsis && `Synopsis: ${movie.synopsis}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function answerLocally(question, movieData) {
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
  const movieData = await loadMovieData();
  return answerWithOllama(question, answerLocally(question, movieData));
}