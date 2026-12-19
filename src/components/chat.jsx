import { useState, useEffect, useRef } from "react";
import { askCineRAG } from "../api/chat";

const suggestions = [
  "Recommend a sci-fi thriller",
  "Who directed Inception?",
  "Explain the plot of Interstellar",
  "Best movies of 2023"
];

function cleanAnswer(text) {
  if (!text) return text;
  return String(text)
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .split("\n")
    .map((line) => {
      const bullet = line.trim().match(/^[-*•]\s+(.*)$/);
      return bullet ? `• ${bullet[1]}` : line.trim();
    })
    .join("\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function timeNow() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getInitialTheme() {
  try {
    return localStorage.getItem("cinerag-theme") || "dark";
  } catch {
    return "dark";
  }
}

function getInitialAccentHue() {
  try {
    const storedHue = localStorage.getItem("cinerag-accent-hue");
    const hue = Number(storedHue);
    return storedHue !== null && Number.isFinite(hue) && hue >= 0 && hue <= 359
      ? hue
      : 38;
  } catch {
    return 38;
  }
}

export default function Chat() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [runtime, setRuntime] = useState(null);
  const [toast, setToast] = useState("");
  const messagesEndRef = useRef(null);
  const toastTimer = useRef(null);
  const requestId = useRef(0);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isTyping]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", "dark");
  }, []);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 1600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Copied!");
    } catch {
      showToast("Couldn't copy");
    }
  }

  async function sendMessage(text) {
    if (!text.trim() || isTyping) return;

    setMessages((prev) => [
      ...prev,
      { id: Date.now(), sender: "user", text, time: timeNow() },
    ]);
    setInput("");
    setIsTyping(true);

    const myRequest = requestId.current;

    try {
      const result = await askCineRAG(text);
      if (requestId.current !== myRequest) return; // user went Home meanwhile
      setRuntime(result.runtime || null);
      setMessages((prev) => [
        ...prev,
        { id: Date.now() + 1, sender: "bot", text: cleanAnswer(result.answer), time: timeNow() },
      ]);
    } catch (err) {
      if (requestId.current !== myRequest) return;
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now() + 1,
          sender: "bot",
          text: `Couldn't get an answer: ${err instanceof Error ? err.message : "I couldn't reach the server. Please try again."}`,
          time: timeNow(),
        },
      ]);
    } finally {
      if (requestId.current === myRequest) setIsTyping(false);
    }
  }

  function goHome() {
    requestId.current += 1;
    setMessages([]);
    setInput("");
    setIsTyping(false);
  }

  function handleSend(e) {
    e.preventDefault();
    sendMessage(input);
  }

  return (
    <div className="app-shell">
      <div className="chat-container">
        <div className="chat-header">
          <div className="chat-header-text">
            <h2><span className="clapper" aria-hidden="true">🎬</span> CINE RAG</h2>
            <p><span className="search-status" aria-hidden="true">●</span> Ask CineRAG about a movie, actor, or plot...</p>
            {runtime && (
              <span className="runtime-status" title="Current backend configuration">
                Neo4j + {runtime.provider === "ollama" ? `Ollama (${runtime.model})` : `OpenRouter (${runtime.model})`}
              </span>
            )}
          </div>
        </div>

        <div className="chat-messages" role="log" aria-live="polite">
          {messages.map((msg) => (
            <div key={msg.id} className={`message-row ${msg.sender}`}>
              <div className={`message ${msg.sender}`}>
                <p>
                  {msg.sender === "bot" && "🎬 "}
                  {msg.text}
                </p>
                {msg.sender === "bot" && (
                  <div className="message-actions">
                    <button type="button" onClick={() => copyText(msg.text)}>📋</button>
                    <button type="button" onClick={() => setMessages((prev) => prev.filter((item) => item.id !== msg.id))} title="Remove">🗑️</button>
                  </div>
                )}
              </div>
            </div>
          ))}

          {isTyping && (
            <div className="message-row bot">
              <div className="message bot typing-indicator">🎬 Searching the movie database...</div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {messages.length === 0 && (
          <div className="suggestions-container">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="suggestion-chip"
                onClick={() => sendMessage(suggestion)}
              >
                <span aria-hidden="true">✳</span>{suggestion}
              </button>
            ))}
          </div>
        )}

        <form className="chat-input-area" onSubmit={handleSend}>
          <input
            type="text"
            placeholder="Ask CineRAG about a movie..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label="Your movie question"
          />
          <button type="submit" disabled={isTyping || !input.trim()}>
            Send
          </button>
        </form>

        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}