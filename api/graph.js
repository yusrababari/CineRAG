import { getMovieGraph } from "./rag.js";

export const config = {
  maxDuration: 60,
};

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    return res.status(200).json(await getMovieGraph());
  } catch (err) {
    console.error("Movie graph error:", err);
    const message = err && err.message ? String(err.message) : "Internal server error";
    return res.status(500).json({ error: message });
  }
}
