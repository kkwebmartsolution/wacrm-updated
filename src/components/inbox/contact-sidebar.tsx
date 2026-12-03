"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import type { Contact, Deal, ContactNote, Tag, Conversation } from "@/types";
import {
  Phone,
  Mail,
  Copy,
  Check,
  Tag as TagIcon,
  DollarSign,
  StickyNote,
  Plus,
  Bot,
  BotOff,
  Sparkles,
  X,
  FileText,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format, formatDistanceToNow } from "date-fns";
import { toast } from "sonner";

const AI_SUMMARY_NOTE_PREFIX = "[AI Summary]\n";

interface ContactSidebarProps {
  contact: Contact | null;
  conversation?: Conversation | null;
  onToggleAi?: (conversationId: string, disabled: boolean) => void;
  onContactTagsChange?: (contactId: string, tags: Tag[]) => void;
  onConversationSummaryChange?: (
    conversationId: string,
    summary: string,
    updatedAt: string
  ) => void;
}

export function ContactSidebar({
  contact,
  conversation,
  onToggleAi,
  onContactTagsChange,
  onConversationSummaryChange,
}: ContactSidebarProps) {
  const { accountId } = useAuth();
  const canManageTags = useCan("send-messages");
  const contactId = contact?.id;
  const conversationId = conversation?.id;
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [tags, setTags] = useState<(Tag & { contact_tag_id: string })[]>([]);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [savingTagId, setSavingTagId] = useState<string | null>(null);
  const [newNote, setNewNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [localSummary, setLocalSummary] = useState<{
    conversationId: string;
    summary: string;
    updatedAt: string;
  } | null>(null);

  const fetchContactData = useCallback(async () => {
    if (!contactId) return;

    const supabase = createClient();

    // Fetch deals, notes, assigned tags, and available account tags in parallel
    const [dealsRes, notesRes, tagsRes, allTagsRes] = await Promise.all([
      supabase
        .from("deals")
        .select("*, stage:pipeline_stages(*)")
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_notes")
        .select("*")
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tag_id, tags(*)")
        .eq("contact_id", contactId),
      supabase.from("tags").select("*").order("name"),
    ]);

    if (dealsRes.data) setDeals(dealsRes.data);
    if (notesRes.data) setNotes(notesRes.data);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Tag),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
    }
    if (allTagsRes.data) {
      setAllTags(allTagsRes.data as Tag[]);
    }
  }, [contactId]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    fetchContactData();
  }, [fetchContactData]);

  const handleToggleAi = useCallback(async () => {
    if (!conversation || togglingAi) return;
    const isAiDisabled = conversation.ai_autoreply_disabled === true;
    const nextDisabled = !isAiDisabled;
    setTogglingAi(true);

    onToggleAi?.(conversation.id, nextDisabled);

    try {
      const supabase = createClient();
      const { error } = await supabase
        .from("conversations")
        .update({ ai_autoreply_disabled: nextDisabled })
        .eq("id", conversation.id);

      if (error) {
        console.error("Failed to toggle AI agent:", error);
        onToggleAi?.(conversation.id, isAiDisabled);
        toast.error("Failed to update AI Agent setting");
        return;
      }

      if (nextDisabled) {
        toast.info("AI Agent paused for this chat. Human mode active.");
      } else {
        toast.success("AI Agent enabled! AI will reply to this customer.");
      }
    } catch (err) {
      console.error("Error toggling AI agent:", err);
      onToggleAi?.(conversation.id, isAiDisabled);
      toast.error("Network error toggling AI Agent");
    } finally {
      setTogglingAi(false);
    }
  }, [conversation, togglingAi, onToggleAi]);

  const handleCopyPhone = useCallback(async () => {
    if (!contact?.phone) return;
    await navigator.clipboard.writeText(contact.phone);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  const handleAddNote = useCallback(async () => {
    if (!contact || !newNote.trim()) return;
    if (!accountId) return;
    setAddingNote(true);

    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;

    const { data, error } = await supabase
      .from("contact_notes")
      .insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: user?.id,
        note_text: newNote.trim(),
      })
      .select()
      .single();

    if (!error && data) {
      setNotes((prev) => [data, ...prev]);
      setNewNote("");
    }
    setAddingNote(false);
  }, [contact, newNote, accountId]);

  const assignedTagIds = useMemo(() => new Set(tags.map((t) => t.id)), [tags]);

  const handleToggleTag = useCallback(
    async (tag: Tag) => {
      if (!contactId || !canManageTags || savingTagId) return;
      setSavingTagId(tag.id);
      const supabase = createClient();
      const isAssigned = tags.some((t) => t.id === tag.id);

      try {
        if (isAssigned) {
          const { error } = await supabase
            .from("contact_tags")
            .delete()
            .eq("contact_id", contactId)
            .eq("tag_id", tag.id);

          if (error) {
            console.error("Failed to remove tag:", error);
            toast.error("Failed to remove tag");
            return;
          }

          const next = tags.filter((t) => t.id !== tag.id);
          setTags(next);
          onContactTagsChange?.(contactId, next);
        } else {
          const { data, error } = await supabase
            .from("contact_tags")
            .insert({ contact_id: contactId, tag_id: tag.id })
            .select("id")
            .single();

          if (error) {
            if (error.code === "23505") {
              await fetchContactData();
              return;
            }
            console.error("Failed to assign tag:", error);
            toast.error("Failed to assign tag");
            return;
          }

          const next = [...tags, { ...tag, contact_tag_id: data.id as string }];
          setTags(next);
          onContactTagsChange?.(contactId, next);
        }
      } finally {
        setSavingTagId(null);
      }
    },
    [
      contactId,
      canManageTags,
      savingTagId,
      tags,
      onContactTagsChange,
      fetchContactData,
    ]
  );

  const handleGenerateSummary = useCallback(async () => {
    if (!conversationId || !canManageTags || generatingSummary) return;
    setGeneratingSummary(true);
    try {
      const res = await fetch("/api/ai/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        summary?: string;
        updated_at?: string;
        error?: string;
      };
      if (!res.ok || !json.summary) {
        toast.error(json.error ?? "Failed to generate summary");
        return;
      }
      const updatedAt = json.updated_at ?? new Date().toISOString();
      setLocalSummary({
        conversationId,
        summary: json.summary,
        updatedAt,
      });
      onConversationSummaryChange?.(conversationId, json.summary, updatedAt);
    } catch (err) {
      console.error("Failed to generate summary:", err);
      toast.error("Network error generating summary");
    } finally {
      setGeneratingSummary(false);
    }
  }, [
    conversationId,
    canManageTags,
    generatingSummary,
    onConversationSummaryChange,
  ]);

  const fallbackSummaryNote = useMemo(
    () => notes.find((n) => n.note_text.startsWith(AI_SUMMARY_NOTE_PREFIX)) ?? null,
    [notes]
  );

  const visibleNotes = useMemo(
    () => notes.filter((n) => !n.note_text.startsWith(AI_SUMMARY_NOTE_PREFIX)),
    [notes]
  );

  const matchingLocalSummary =
    localSummary && localSummary.conversationId === conversationId
      ? localSummary
      : null;

  const activeSummaryText =
    matchingLocalSummary?.summary ??
    conversation?.ai_summary ??
    (fallbackSummaryNote
      ? fallbackSummaryNote.note_text.slice(AI_SUMMARY_NOTE_PREFIX.length)
      : null);

  const activeSummaryUpdatedAt =
    matchingLocalSummary?.updatedAt ??
    conversation?.ai_summary_updated_at ??
    fallbackSummaryNote?.created_at ??
    null;

  if (!contact) {
    return (
      <div className="flex h-full min-h-0 w-full items-center justify-center border-l border-border bg-card">
        <p className="text-sm text-muted-foreground">Select a conversation</p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const initials = displayName.charAt(0).toUpperCase();

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border bg-card">
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
          </div>

          {/* Phone */}
          <div className="mt-4 space-y-2">
            <button
              onClick={handleCopyPhone}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-left">{contact.phone}</span>
              {copied ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>

            {contact.email && (
              <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{contact.email}</span>
              </div>
            )}
          </div>

          {/* AI Agent Status & Switch */}
          {conversation && (
            <>
              <div className="my-4 border-t border-border" />
              <div>
                <div className="flex items-center justify-between px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="h-3 w-3 text-primary" />
                    AI Agent
                  </span>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                      conversation.ai_autoreply_disabled
                        ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                        : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                    )}
                  >
                    {conversation.ai_autoreply_disabled ? "Paused" : "Active"}
                  </span>
                </div>
                <div className="mt-2 rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
                  <p className="text-muted-foreground">
                    {conversation.ai_autoreply_disabled
                      ? "AI auto-reply is turned OFF for this customer. Only human agents can reply."
                      : "AI answers customer messages automatically using your business knowledge."}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleToggleAi}
                    disabled={togglingAi}
                    className={cn(
                      "mt-2.5 w-full h-7 text-xs font-medium gap-1.5",
                      conversation.ai_autoreply_disabled
                        ? "border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/10"
                        : "border-amber-500/30 text-amber-400 hover:bg-amber-500/10"
                    )}
                  >
                    {conversation.ai_autoreply_disabled ? (
                      <>
                        <Bot className="h-3.5 w-3.5 text-emerald-400" />
                        Enable AI Agent
                      </>
                    ) : (
                      <>
                        <BotOff className="h-3.5 w-3.5 text-amber-400" />
                        Turn OFF AI (Human Mode)
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {/* AI Conversation Summary for Human Team */}
              <div className="my-4 border-t border-border" />
              <div>
                <div className="flex items-center justify-between px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <FileText className="h-3 w-3 text-primary" />
                    AI Summary
                  </span>
                  {canManageTags && (
                    <button
                      type="button"
                      onClick={handleGenerateSummary}
                      disabled={generatingSummary}
                      aria-label={
                        activeSummaryText ? "Refresh AI summary" : "Generate AI summary"
                      }
                      className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium normal-case tracking-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      {generatingSummary ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      {activeSummaryText ? "Refresh" : "Summarize"}
                    </button>
                  )}
                </div>
                <div className="mt-2 rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
                  {activeSummaryText ? (
                    <>
                      <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                        {activeSummaryText}
                      </p>
                      {activeSummaryUpdatedAt && (
                        <p className="mt-2 text-[10px] text-muted-foreground">
                          Updated{" "}
                          {formatDistanceToNow(new Date(activeSummaryUpdatedAt), {
                            addSuffix: true,
                          })}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-muted-foreground">
                      {canManageTags
                        ? "No summary yet. Auto-updates after AI replies, or click Summarize."
                        : "No AI summary yet."}
                    </p>
                  )}
                </div>
              </div>
            </>
          )}

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tags */}
          <div>
            <div className="flex items-center justify-between px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <span className="flex items-center gap-2">
                <TagIcon className="h-3 w-3" />
                Tags
              </span>
              {canManageTags && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="Assign tags"
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium normal-case tracking-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Plus className="h-3 w-3" />
                    Add
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="max-h-64 w-56 border-border bg-popover"
                  >
                    {allTags.length === 0 ? (
                      <p className="px-2 py-2 text-xs text-muted-foreground">
                        No tags available. Create tags in Settings.
                      </p>
                    ) : (
                      allTags.map((tag) => (
                        <DropdownMenuCheckboxItem
                          key={tag.id}
                          checked={assignedTagIds.has(tag.id)}
                          disabled={savingTagId === tag.id}
                          onCheckedChange={() => handleToggleTag(tag)}
                          className="text-sm text-popover-foreground"
                        >
                          <span className="flex items-center gap-2">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                            <span className="truncate">{tag.name}</span>
                          </span>
                        </DropdownMenuCheckboxItem>
                      ))
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">No tags</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    <span>{tag.name}</span>
                    {canManageTags && (
                      <button
                        type="button"
                        onClick={() => handleToggleTag(tag)}
                        disabled={savingTagId === tag.id}
                        aria-label={`Remove ${tag.name} tag`}
                        className="rounded-full p-0.5 opacity-75 transition-opacity hover:opacity-100 disabled:opacity-40"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              Active Deals
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">No deals</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Notes */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <StickyNote className="h-3 w-3" />
              Notes
            </div>
            <div className="mt-2">
              <div className="flex gap-2">
                <textarea
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder="Add a note..."
                  rows={2}
                  className="flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
                />
                <Button
                  size="sm"
                  className="h-auto bg-primary px-2 hover:bg-primary/90"
                  onClick={handleAddNote}
                  disabled={!newNote.trim() || addingNote}
                >
                  <Plus className="h-3 w-3" />
                </Button>
              </div>

              <div className="mt-2 space-y-2">
                {visibleNotes.map((note) => (
                  <div
                    key={note.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                      {note.note_text}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      {format(new Date(note.created_at), "MMM d, yyyy HH:mm")}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
