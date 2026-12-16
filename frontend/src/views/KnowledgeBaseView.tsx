// file: frontend/src/views/KnowledgeBaseView.tsx

import {
  BookOpen,
  Bot,
  Check,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../components/Toasts";
import { Button, Card, EmptyState, Input, PageHeader, Toolbar } from "../components/ui";

interface KnowledgeItem {
  id: number;
  category: string;
  title: string;
  content: string;
  created_at: number;
  updated_at: number;
}

interface ChatMessage {
  sender: "user" | "ai";
  text: string;
}

export const KnowledgeBaseView: React.FC = () => {
  const { toast } = useToast();
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const [formCategory, setFormCategory] = useState("General");
  const [formTitle, setFormTitle] = useState("");
  const [formContent, setFormContent] = useState("");

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      sender: "ai",
      text: "Hi! Tell me any FAQ, product detail, pricing, or policy and I can draft and save it to your Knowledge Base.",
    },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatHistory, setChatHistory] = useState<unknown[]>([]);
  const [isSendingChat, setIsSendingChat] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const fetchKnowledge = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getKnowledge();
      if (res?.items) setItems(res.items);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load knowledge base";
      toast(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void fetchKnowledge();
  }, [fetchKnowledge]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages, isSendingChat]);

  const resetForm = () => {
    setFormCategory("General");
    setFormTitle("");
    setFormContent("");
  };

  const handleSaveNew = async () => {
    if (!formTitle.trim() || !formContent.trim()) {
      toast("Title and content are required", "error");
      return;
    }
    try {
      await api.addKnowledge({
        category: formCategory.trim() || "General",
        title: formTitle.trim(),
        content: formContent.trim(),
      });
      toast("Knowledge item added", "success");
      setIsAdding(false);
      resetForm();
      void fetchKnowledge();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : "Failed to add item", "error");
    }
  };

  const handleUpdate = async (id: number) => {
    if (!formTitle.trim() || !formContent.trim()) {
      toast("Title and content are required", "error");
      return;
    }
    try {
      await api.updateKnowledge(id, {
        category: formCategory.trim() || "General",
        title: formTitle.trim(),
        content: formContent.trim(),
      });
      toast("Knowledge item updated", "success");
      setEditingId(null);
      resetForm();
      void fetchKnowledge();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : "Failed to update item", "error");
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm("Delete this knowledge item?")) return;
    try {
      await api.deleteKnowledge(id);
      toast("Knowledge item deleted", "success");
      void fetchKnowledge();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : "Failed to delete item", "error");
    }
  };

  const handleSendChat = async () => {
    const userMsg = chatInput.trim();
    if (!userMsg || isSendingChat) return;
    setChatInput("");
    setChatMessages((prev) => [...prev, { sender: "user", text: userMsg }]);
    setIsSendingChat(true);
    try {
      const res = await api.chatKnowledge({ message: userMsg, history: chatHistory });
      if (res?.text) setChatMessages((prev) => [...prev, { sender: "ai", text: res.text }]);
      if (res?.history) setChatHistory(res.history);
      if (res?.refreshed) void fetchKnowledge();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : "AI chat failed", "error");
      setChatMessages((prev) => [
        ...prev,
        { sender: "ai", text: "Could not process request. Check your active AI provider API key." },
      ]);
    } finally {
      setIsSendingChat(false);
    }
  };

  const startEdit = (item: KnowledgeItem) => {
    setEditingId(item.id);
    setIsAdding(false);
    setFormCategory(item.category || "General");
    setFormTitle(item.title);
    setFormContent(item.content);
  };

  const filteredItems = items.filter((item) => {
    const q = search.toLowerCase();
    return (
      !q ||
      item.title.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.content.toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        icon={<BookOpen size={20} />}
        title="Knowledge Base (RAG)"
        description="Manage structured FAQs, products, and policies that the AI agent queries via search_knowledge_base."
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 flex flex-col gap-4">
          <Toolbar className="flex flex-col sm:flex-row gap-3 items-center justify-between">
            <div className="relative flex-1 w-full">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <Input
                type="text"
                placeholder="Search knowledge base..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 w-full"
              />
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <Button variant="ghost" onClick={fetchKnowledge} title="Refresh" className="p-2">
                <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  resetForm();
                  setIsAdding(true);
                  setEditingId(null);
                }}
                className="flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus size={16} /> New Entry
              </Button>
            </div>
          </Toolbar>

          {isAdding && (
            <Card className="border border-primary/30 bg-primary/5 p-4 rounded-xl flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sm flex items-center gap-2 text-primary">
                  <Sparkles size={16} /> Add Knowledge Entry
                </span>
                <button
                  type="button"
                  onClick={() => setIsAdding(false)}
                  className="text-muted hover:text-text-main"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  type="text"
                  placeholder="Category (e.g. Pricing, FAQ)"
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                />
                <Input
                  type="text"
                  placeholder="Title"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                />
              </div>
              <textarea
                rows={3}
                className="w-full rounded-lg border border-border bg-bg-main p-2 text-sm text-text-main focus:outline-none focus:ring-1 focus:ring-primary"
                placeholder="Entry details..."
                value={formContent}
                onChange={(e) => setFormContent(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setIsAdding(false)}>
                  Cancel
                </Button>
                <Button variant="primary" onClick={handleSaveNew} className="flex items-center gap-1">
                  <Check size={16} /> Save
                </Button>
              </div>
            </Card>
          )}

          {loading ? (
            <Card className="p-6 text-center text-muted">Loading knowledge base...</Card>
          ) : filteredItems.length === 0 ? (
            <EmptyState
              icon={<BookOpen size={32} />}
              title="No knowledge entries yet"
              description={
                search
                  ? "No entries match your search."
                  : "Click 'New Entry' or use the assistant chat to add knowledge."
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredItems.map((item) => (
                <Card key={item.id} className="p-4 rounded-xl flex flex-col gap-2">
                  {editingId === item.id ? (
                    <div className="flex flex-col gap-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Input
                          type="text"
                          value={formCategory}
                          onChange={(e) => setFormCategory(e.target.value)}
                        />
                        <Input
                          type="text"
                          value={formTitle}
                          onChange={(e) => setFormTitle(e.target.value)}
                        />
                      </div>
                      <textarea
                        rows={3}
                        className="w-full rounded-lg border border-border bg-bg-main p-2 text-sm text-text-main"
                        value={formContent}
                        onChange={(e) => setFormContent(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" onClick={() => setEditingId(null)}>
                          Cancel
                        </Button>
                        <Button variant="primary" onClick={() => handleUpdate(item.id)}>
                          Save
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="bg-primary/10 text-primary text-xs font-bold px-2 py-0.5 rounded-md">
                            {item.category || "General"}
                          </span>
                          <h4 className="font-bold text-sm text-text-main">{item.title}</h4>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEdit(item)}
                            className="p-1.5 text-muted hover:text-primary rounded-lg hover:bg-bg-subtle transition-colors"
                            title="Edit"
                          >
                            <Edit3 size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(item.id)}
                            className="p-1.5 text-muted hover:text-danger rounded-lg hover:bg-bg-subtle transition-colors"
                            title="Delete"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-text-muted whitespace-pre-wrap bg-bg-subtle/50 p-2.5 rounded-lg border border-border/50">
                        {item.content}
                      </p>
                    </>
                  )}
                </Card>
              ))}
            </div>
          )}
        </div>

        <Card className="lg:col-span-5 p-4 rounded-xl flex flex-col gap-3 h-[540px]">
          <div className="flex items-center gap-2 border-b border-border pb-2">
            <Bot size={18} className="text-primary" />
            <span className="font-semibold text-sm text-text-main">Knowledge Assistant</span>
          </div>
          <div className="flex-1 overflow-y-auto flex flex-col gap-3 pr-1">
            {chatMessages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex items-start gap-2 ${msg.sender === "user" ? "flex-row-reverse" : ""}`}
              >
                <div className="p-1.5 rounded-full bg-bg-subtle text-muted shrink-0">
                  {msg.sender === "user" ? <User size={14} /> : <Bot size={14} />}
                </div>
                <div
                  className={`rounded-xl px-3 py-2 text-xs whitespace-pre-wrap max-w-[85%] ${
                    msg.sender === "user"
                      ? "bg-primary text-white"
                      : "bg-bg-subtle text-text-main border border-border/60"
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))}
            {isSendingChat && (
              <div className="text-xs text-muted italic px-2">Thinking...</div>
            )}
            <div ref={chatEndRef} />
          </div>
          <div className="flex items-center gap-2 pt-2 border-t border-border">
            <Input
              type="text"
              placeholder="Teach the bot a new fact or FAQ..."
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendChat();
                }
              }}
              className="flex-1"
            />
            <Button
              variant="primary"
              onClick={handleSendChat}
              disabled={isSendingChat || !chatInput.trim()}
              className="p-2"
              title="Send"
            >
              <Send size={16} />
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
};
