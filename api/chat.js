import { runRAG } from "./rag.js";

export const config = {
  maxDuration: 60,
};

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    return res
      .status(200)
      .json({
        message:
          "CineRAG API is running. Local development uses Ollama by default. Set CHAT_PROVIDER=openrouter and OPENROUTER_API_KEY to use OpenRouter. Send a POST request to /api/chat with {\"question\": \"...\"}.",
      });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const question =
      req.body && typeof req.body.question === "string"
        ? req.body.question.trim()
        : "";

    if (!question) {
      return res.status(400).json({ error: "A non-empty question is required." });
    }

    if (question.length > 2000) {
      return res
        .status(400)
        .json({ error: "Question must be 2000 characters or fewer." });
    }

    const answer = await runRAG(question);

    const provider = process.env.CHAT_PROVIDER?.trim().toLowerCase();
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    const useOpenRouter =
      provider === "openrouter" ||
      (!provider && process.env.VERCEL === "1" && Boolean(apiKey));
    const runtime = {
      provider: useOpenRouter ? "openrouter" : "ollama",
      model: useOpenRouter
        ? process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini"
        : process.env.OLLAMA_MODEL || "qwen3.5:4b",
      database: "neo4j",
    };

    return res.status(200).json({ answer, runtime });
  } catch (err) {
    console.error("CineRAG error:", err);
    const message = err && err.message ? String(err.message) : "Internal server error";
    return res.status(500).json({ error: message });
  }
}
