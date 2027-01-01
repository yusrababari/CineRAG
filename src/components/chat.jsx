import { useEffect, useRef, useState } from "react";
import { askCineRAG } from "../api/chat";

const STORAGE_KEY = "cinerag-conversations";

const promptIdeas = [
  {
    title: "Pick a sci-fi movie",
    prompt: "Recommend a good sci-fi movie and explain why.",
    icon: "✦",
  },
  {
    title: "Find a director",
    prompt: "Who directed Inception?",
    icon: "◉",
  },
  {
    title: "Browse by genre",
    prompt: "What are some highly rated mystery movies?",
    icon: "▦",
  },
  {
    title: "Explore a year",
    prompt: "What are the best movies from 2023?",
    icon: "◷",
  },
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
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function createId() {
  return globalThis.crypto?.randomUUID?.() ||
    `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function makeChatTitle(text) {
  const title = text.replace(/\s+/g, " ").trim();
  return title.length > 34 ? `${title.slice(0, 34).trimEnd()}…` : title;
}

function isValidMessage(message) {
  return Boolean(
    message &&
      typeof message.id === "string" &&
      ["user", "bot"].includes(message.sender) &&
      typeof message.text === "string" &&
      typeof message.time === "string"
  );
}

function isValidConversation(conversation) {
  return Boolean(
    conversation &&
      typeof conversation.id === "string" &&
      typeof conversation.title === "string" &&
      Number.isFinite(conversation.createdAt) &&
      Number.isFinite(conversation.updatedAt) &&
      Array.isArray(conversation.messages) &&
      conversation.messages.every(isValidMessage)
  );
}

function loadSavedConversations() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (!saved) return { conversations: [], warning: "" };

    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) {
      throw new Error("Saved chat history is not a list.");
    }

    const conversations = parsed.filter(isValidConversation);
    return {
      conversations: conversations.sort((a, b) => b.updatedAt - a.updatedAt),
      warning:
        conversations.length === parsed.length
          ? ""
          : "Some saved conversations could not be restored.",
    };
  } catch (error) {
    console.error("Could not load saved conversations:", error);
    return {
      conversations: [],
      warning: "Saved conversations could not be loaded from this browser.",
    };
  }
}

function formatHistoryDate(timestamp) {
  const date = new Date(timestamp);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

// Edit this component to customize the left navigation and saved conversation list.
function ConversationSidebar({
  conversations,
  activeConversationId,
  isOpen,
  onNewChat,
  onSelectConversation,
  onClose,
}) {
  return (
    <>
      <button
        type="button"
        className={`sidebar-scrim${isOpen ? " visible" : ""}`}
        aria-label="Close conversation history"
        onClick={onClose}
      />
      <aside className={`conversation-sidebar${isOpen ? " open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">C</div>
          <div>
            <strong>CineRAG</strong>
            <span>Movie intelligence</span>
          </div>
          <button
            type="button"
            className="sidebar-close"
            onClick={onClose}
            aria-label="Close sidebar"
          >
            ×
          </button>
        </div>

        <button type="button" className="new-chat-button" onClick={onNewChat}>
          <span aria-hidden="true">＋</span>
          <span>New chat</span>
          <kbd aria-hidden="true">CTRL K</kbd>
        </button>

        <div className="sidebar-section-heading">
          <span>Workspace</span>
        </div>
        <div className="sidebar-current-item" aria-current="page">
          <span className="sidebar-item-icon" aria-hidden="true">◉</span>
          <span>Movie assistant</span>
          <span className="active-indicator" aria-hidden="true" />
        </div>

        <div className="history-heading">
          <span className="sidebar-section-heading">Recent chats</span>
          <span className="history-count">{conversations.length}</span>
        </div>
        <nav className="conversation-list" aria-label="Saved conversations">
          {conversations.length === 0 ? (
            <p className="sidebar-empty">Your conversations will appear here.</p>
          ) : (
            conversations.map((conversation) => (
              <button
                type="button"
                key={conversation.id}
                className={`conversation-item${
                  conversation.id === activeConversationId ? " selected" : ""
                }`}
                onClick={() => onSelectConversation(conversation.id)}
                title={conversation.title}
              >
                <span className="conversation-item-icon" aria-hidden="true">◷</span>
                <span className="conversation-item-copy">
                  <span className="conversation-item-title">{conversation.title}</span>
                  <span className="conversation-item-date">
                    {formatHistoryDate(conversation.updatedAt)}
                  </span>
                </span>
              </button>
            ))
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="profile-avatar" aria-hidden="true">Y</div>
          <div className="profile-copy">
            <strong>Your workspace</strong>
            <span>Chats saved on this device</span>
          </div>
          <span className="profile-menu" aria-hidden="true">···</span>
        </div>
      </aside>
    </>
  );
}

// Edit this component to change the title bar and active model indicator.
function ChatHeader({ runtime, onOpenSidebar }) {
  return (
    <header className="chat-header">
      <button
        type="button"
        className="mobile-history-button"
        onClick={onOpenSidebar}
        aria-label="Open conversation history"
      >
        ☰
      </button>
      <div className="header-title">
        <span className="header-eyebrow">MOVIE ASSISTANT</span>
        <h1>Movie Explorer</h1>
      </div>
      <div className="header-status">
        <span
          className={`model-indicator${runtime ? " connected" : ""}`}
          aria-hidden="true"
        />
        <span>{runtime ? `Ollama · ${runtime.model}` : "CineRAG assistant"}</span>
      </div>
    </header>
  );
}

// Edit this component to customize message cards, avatars, timestamps, and actions.
function MessageBubble({ message, onCopy, onDelete }) {
  const isUser = message.sender === "user";

  return (
    <article className={`message-row ${isUser ? "user" : "assistant"}`}>
      {!isUser && (
        <div className="message-avatar assistant-avatar" aria-label="CineRAG">
          C
        </div>
      )}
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
      {isUser && (
        <div className="message-avatar user-avatar" aria-label="You">
          Y
        </div>
      )}
    </article>
  );
}

// Edit this component to change the suggestion cards in the right panel.
function QuickPromptPanel({ runtime, onChoosePrompt }) {
  return (
    <aside className="prompt-sidebar">
      <div className="prompt-panel-heading">
        <span className="panel-kicker">GET INSPIRED</span>
        <h2>Explore movies</h2>
        <p>Start with a question or make it your own.</p>
      </div>

      <div className="prompt-list">
        {promptIdeas.map((idea) => (
          <button
            type="button"
            className="prompt-card"
            key={idea.title}
            onClick={() => onChoosePrompt(idea.prompt)}
          >
            <span className="prompt-icon" aria-hidden="true">{idea.icon}</span>
            <span className="prompt-card-copy">
              <strong>{idea.title}</strong>
              <span>{idea.prompt}</span>
            </span>
            <span className="prompt-arrow" aria-hidden="true">↗</span>
          </button>
        ))}
      </div>

      <div className="source-card">
        <span className="source-card-icon" aria-hidden="true">✦</span>
        <div>
          <strong>Grounded answers</strong>
          <p>Movie details come from your Neo4j knowledge graph.</p>
        </div>
      </div>

      <div className="model-card">
        <span className="model-card-label">POWERED BY</span>
        <strong>{runtime?.model || "qwen3.5:4b"}</strong>
        <span className="model-card-state">
          <span
            className={`model-indicator${runtime ? " connected" : ""}`}
            aria-hidden="true"
          />
          Ollama chat model
        </span>
      </div>
    </aside>
  );
}

// Edit this component to change the message input and send button.
function ChatComposer({ input, isTyping, onInputChange, onSubmit }) {
  return (
    <form className="chat-composer" onSubmit={onSubmit}>
      <input
        type="text"
        placeholder="Ask CineRAG about a movie..."
        value={input}
        maxLength={2000}
        onChange={(event) => onInputChange(event.target.value)}
        aria-label="Your movie question"
      />
      <button type="submit" disabled={isTyping || !input.trim()} aria-label="Send message">
        <span>Send</span>
        <span aria-hidden="true">↗</span>
      </button>
    </form>
  );
}

// Edit this component to customize the overall chat workspace and conversation behavior.
export default function Chat() {
  const [initialHistory] = useState(loadSavedConversations);
  const [conversations, setConversations] = useState(initialHistory.conversations);
  const [activeConversationId, setActiveConversationId] = useState(
    initialHistory.conversations[0]?.id || null
  );
  const [input, setInput] = useState("");
  const [pendingConversationIds, setPendingConversationIds] = useState([]);
  const [runtime, setRuntime] = useState(null);
  const [toast, setToast] = useState(initialHistory.warning);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const messagesEndRef = useRef(null);
  const toastTimer = useRef(null);
  const pendingIdsRef = useRef(new Set());

  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId
  );
  const messages = activeConversation?.messages || [];
  const isTyping = pendingConversationIds.includes(activeConversationId);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeConversationId, messages, isTyping]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
    } catch (error) {
      console.error("Could not save conversations:", error);
      setToast("Chat history couldn't be saved in this browser.");
    }
  }, [conversations]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2200);
  }

  function setConversationPending(conversationId, pending) {
    const next = new Set(pendingIdsRef.current);
    if (pending) next.add(conversationId);
    else next.delete(conversationId);
    pendingIdsRef.current = next;
    setPendingConversationIds([...next]);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Copied to clipboard");
    } catch (error) {
      console.error("Could not copy response:", error);
      showToast("Couldn't copy this response.");
    }
  }

  function appendMessage(conversationId, message) {
    setConversations((current) => {
      const conversation = current.find((item) => item.id === conversationId);
      if (!conversation) return current;

      const nextConversation = {
        ...conversation,
        title:
          conversation.messages.length === 0 && message.sender === "user"
            ? makeChatTitle(message.text)
            : conversation.title,
        messages: [...conversation.messages, message],
        updatedAt: Date.now(),
      };
      return [
        nextConversation,
        ...current.filter((item) => item.id !== conversationId),
      ];
    });
  }

  function startNewChat() {
    const active = conversations.find(
      (conversation) => conversation.id === activeConversationId
    );
    if (active && active.messages.length === 0) {
      setInput("");
      setIsSidebarOpen(false);
      return;
    }

    const now = Date.now();
    const conversation = {
      id: createId(),
      title: "New chat",
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    setConversations((current) => [conversation, ...current]);
    setActiveConversationId(conversation.id);
    setInput("");
    setIsSidebarOpen(false);
  }

  function selectConversation(conversationId) {
    setActiveConversationId(conversationId);
    setInput("");
    setIsSidebarOpen(false);
  }

  function deleteMessage(messageId) {
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === activeConversationId
          ? {
              ...conversation,
              messages: conversation.messages.filter(
                (message) => message.id !== messageId
              ),
              updatedAt: Date.now(),
            }
          : conversation
      )
    );
  }

  async function sendMessage(text) {
    const question = text.trim();
    if (!question) return;

    const conversationId = activeConversationId || createId();
    if (pendingIdsRef.current.has(conversationId)) return;

    const userMessage = {
      id: createId(),
      sender: "user",
      text: question,
      time: timeNow(),
    };

    if (!activeConversationId) {
      const now = Date.now();
      setConversations((current) => [
        {
          id: conversationId,
          title: makeChatTitle(question),
          createdAt: now,
          updatedAt: now,
          messages: [userMessage],
        },
        ...current,
      ]);
      setActiveConversationId(conversationId);
    } else {
      appendMessage(conversationId, userMessage);
    }

    setInput("");
    setConversationPending(conversationId, true);

    try {
      const result = await askCineRAG(question);
      setRuntime(result.runtime || null);
      appendMessage(conversationId, {
        id: createId(),
        sender: "bot",
        text: cleanAnswer(result.answer),
        time: timeNow(),
      });
    } catch (error) {
      appendMessage(conversationId, {
        id: createId(),
        sender: "bot",
        text: `Couldn't get an answer: ${
          error instanceof Error
            ? error.message
            : "I couldn't reach the server. Please try again."
        }`,
        time: timeNow(),
      });
    } finally {
      setConversationPending(conversationId, false);
    }
  }

  function handleSend(event) {
    event.preventDefault();
    sendMessage(input);
  }

  function handleWorkspaceKeyDown(event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      startNewChat();
    } else if (event.key === "Escape" && isSidebarOpen) {
      setIsSidebarOpen(false);
    }
  }

  return (
    <div className="app-shell" onKeyDown={handleWorkspaceKeyDown}>
      <div className="workspace">
        <ConversationSidebar
          conversations={conversations}
          activeConversationId={activeConversationId}
          isOpen={isSidebarOpen}
          onNewChat={startNewChat}
          onSelectConversation={selectConversation}
          onClose={() => setIsSidebarOpen(false)}
        />

        <main className="chat-container">
          <ChatHeader
            runtime={runtime}
            onOpenSidebar={() => setIsSidebarOpen(true)}
          />

          <section className="chat-messages" role="log" aria-live="polite">
            {messages.length === 0 && !isTyping && (
              <div className="welcome-panel">
                <div className="welcome-orb" aria-hidden="true">✦</div>
                <span className="welcome-eyebrow">YOUR MOVIE COMPANION</span>
                <h2>What are we watching?</h2>
                <p>
                  Discover a story, explore a filmmaker, or find your next
                  favorite movie.
                </p>
                <div className="welcome-suggestions" aria-label="Suggested questions">
                  {promptIdeas.map((idea) => (
                    <button
                      type="button"
                      key={idea.title}
                      onClick={() => sendMessage(idea.prompt)}
                    >
                      {idea.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                onCopy={copyText}
                onDelete={deleteMessage}
              />
            ))}

            {isTyping && (
              <div className="message-row assistant">
                <div className="message-avatar assistant-avatar" aria-hidden="true">
                  C
                </div>
                <div className="message-content">
                  <div className="message-bubble assistant-bubble typing-indicator">
                    <span className="typing-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    Searching your movie graph...
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </section>

          <div className="composer-dock">
            <ChatComposer
              input={input}
              isTyping={isTyping}
              onInputChange={setInput}
              onSubmit={handleSend}
            />
            <p className="composer-hint">
              CineRAG can make mistakes. Check important movie details.
            </p>
          </div>

          {toast && <div className="toast" role="status">{toast}</div>}
        </main>

        <QuickPromptPanel runtime={runtime} onChoosePrompt={sendMessage} />
      </div>
    </div>
  );
}
