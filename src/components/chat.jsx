import { useState, useEffect, useRef } from "react";
import { askCineRAG } from "../api/chat";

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

// Edit this component to change the compact brand bar above the conversation.
function ChatHeader({ runtime }) {
  return (
    <header className="chat-header">
      <div className="brand-mark" aria-hidden="true">C</div>
      <div className="chat-header-copy">
        <h1>CineRAG</h1>
        <p>Movie knowledge assistant</p>
      </div>
      {runtime && (
        <span className="runtime-status" title="Current backend configuration">
          Ollama · {runtime.model}
        </span>
      )}
    </header>
  );
}

// Edit this component to change message bubbles, avatars, timestamps, and actions.
function MessageBubble({ message, onCopy, onDelete }) {
  const isUser = message.sender === "user";

  return (
    <article className={`message-row ${isUser ? "user" : "assistant"}`}>
      {!isUser && <div className="message-avatar assistant-avatar" aria-label="CineRAG">C</div>}
      <div className="message-content">
        <div className={`message-bubble ${isUser ? "user-bubble" : "assistant-bubble"}`}>
          <p>{message.text}</p>
          <div className="message-meta">
            {!isUser && (
              <div className="message-actions">
                <button type="button" onClick={() => onCopy(message.text)} aria-label="Copy response">
                  Copy
                </button>
                <button type="button" onClick={() => onDelete(message.id)} aria-label="Delete response">
                  Delete
                </button>
              </div>
            )}
            <time>{message.time}</time>
          </div>
        </div>
      </div>
      {isUser && <div className="message-avatar user-avatar" aria-label="You">Y</div>}
    </article>
  );
}

// Edit this component to change the fixed message box and submit button.
function ChatComposer({ input, isTyping, onInputChange, onSubmit }) {
  return (
    <form className="chat-composer" onSubmit={onSubmit}>
      <input
        type="text"
        placeholder="Write your message..."
        value={input}
        maxLength={2000}
        onChange={(event) => onInputChange(event.target.value)}
        aria-label="Your movie question"
      />
      <button type="submit" disabled={isTyping || !input.trim()}>
        Submit
      </button>
    </form>
  );
}

// Edit this component to change chat behavior and the overall page layout.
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

  function handleSend(e) {
    e.preventDefault();
    sendMessage(input);
  }

  return (
    <div className="app-shell">
      <div className="chat-container">
        <ChatHeader runtime={runtime} />

        <div className="chat-messages" role="log" aria-live="polite">
          {messages.length === 0 && !isTyping && (
            <div className="empty-conversation">
              <span className="empty-mark" aria-hidden="true">C</span>
              <p>Your movie conversation starts here.</p>
            </div>
          )}
          {messages.map((msg) => (
            <MessageBubble
              key={msg.id}
              message={msg}
              onCopy={copyText}
              onDelete={(id) => setMessages((prev) => prev.filter((item) => item.id !== id))}
            />
          ))}

          {isTyping && (
            <div className="message-row assistant">
              <div className="message-avatar assistant-avatar" aria-hidden="true">C</div>
              <div className="message-content">
                <div className="message-bubble assistant-bubble typing-indicator">
                  Searching the movie database…
                </div>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        <div className="composer-dock">
          <ChatComposer
            input={input}
            isTyping={isTyping}
            onInputChange={setInput}
            onSubmit={handleSend}
          />
          <p className="composer-hint">Ask about movies, cast, directors, or plots</p>
        </div>

        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}