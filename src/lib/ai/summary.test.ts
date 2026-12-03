import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AiConfig } from './types'

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  generateReply: vi.fn(),
  trackAiTokenUsage: vi.fn(),
}))

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('./token-tracker', () => ({ trackAiTokenUsage: h.trackAiTokenUsage }))

import {
  AI_SUMMARY_NOTE_PREFIX,
  buildSummaryTranscript,
  generateAndSaveConversationSummary,
} from './summary'

function aiConfig(): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 5,
    dailyMessageLimit: 50,
    embeddingsApiKey: null,
  }
}

beforeEach(() => {
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.generateReply.mockResolvedValue({
    text: '• Customer Need: Wants camera rental.\n• Next Step: Confirm dates.',
    handoff: false,
  })
  h.trackAiTokenUsage.mockResolvedValue(undefined)
})

function makeMockDb(opts: {
  messages: unknown[]
  convUpdateError?: { code?: string; message?: string } | null
  existingNotes?: { id: string; note_text: string }[]
}) {
  const calls = {
    convUpdates: [] as Record<string, unknown>[],
    noteInserts: [] as Record<string, unknown>[],
    noteUpdates: [] as { id: string; payload: Record<string, unknown> }[],
  }

  const db = {
    from: (table: string) => {
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => Promise.resolve({ data: opts.messages, error: null }),
        }
        return chain
      }
      if (table === 'conversations') {
        return {
          update: (payload: Record<string, unknown>) => {
            calls.convUpdates.push(payload)
            return {
              eq: () => Promise.resolve({ error: opts.convUpdateError ?? null }),
            }
          },
        }
      }
      if (table === 'contact_notes') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => Promise.resolve({ data: opts.existingNotes ?? [], error: null }),
          insert: (payload: Record<string, unknown>) => {
            calls.noteInserts.push(payload)
            return Promise.resolve({ error: null })
          },
          update: (payload: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => {
              calls.noteUpdates.push({ id, payload })
              return Promise.resolve({ error: null })
            },
          }),
        }
        return chain
      }
      throw new Error(`Unexpected table: ${table}`)
    },
  } as unknown as SupabaseClient

  return { db, calls }
}

describe('buildSummaryTranscript', () => {
  it('reverses descending rows into chronological speaker-labeled lines', async () => {
    const { db } = makeMockDb({
      messages: [
        // newest first (as returned by ORDER BY created_at DESC)
        { sender_type: 'agent', is_ai_reply: false, content_type: 'text', content_text: 'Checking now' },
        { sender_type: 'bot', is_ai_reply: true, content_type: 'text', content_text: 'Please share your dates' },
        { sender_type: 'customer', is_ai_reply: false, content_type: 'text', content_text: 'Need Sony FX3' },
      ],
    })

    const res = await buildSummaryTranscript(db, 'conv-1')
    expect(res.hasAiMessages).toBe(true)
    expect(res.messageCount).toBe(3)
    expect(res.transcript).toBe(
      [
        'Customer: Need Sony FX3',
        'AI Agent: Please share your dates',
        'Human Agent: Checking now',
      ].join('\n'),
    )
  })
})

describe('generateAndSaveConversationSummary', () => {
  it('generates and stores ai_summary on conversations', async () => {
    const { db, calls } = makeMockDb({
      messages: [
        { sender_type: 'bot', is_ai_reply: true, content_type: 'text', content_text: 'Which camera?' },
        { sender_type: 'customer', is_ai_reply: false, content_type: 'text', content_text: 'Sony A7S3' },
      ],
    })

    const res = await generateAndSaveConversationSummary({
      db,
      accountId: 'acct-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      actorUserId: 'user-1',
    })

    expect(res?.summary).toContain('Customer Need:')
    expect(calls.convUpdates).toHaveLength(1)
    expect(calls.convUpdates[0]).toMatchObject({
      ai_summary: '• Customer Need: Wants camera rental.\n• Next Step: Confirm dates.',
    })
    expect(calls.noteInserts).toHaveLength(0)
  })

  it('falls back to updating a single [AI Summary] contact_note when ai_summary column is missing', async () => {
    const { db, calls } = makeMockDb({
      messages: [
        { sender_type: 'customer', is_ai_reply: false, content_type: 'text', content_text: 'Hi' },
      ],
      convUpdateError: {
        code: 'PGRST204',
        message: "Could not find the 'ai_summary' column of 'conversations' in the schema cache",
      },
      existingNotes: [
        { id: 'note-1', note_text: 'Regular human note' },
        { id: 'note-2', note_text: `${AI_SUMMARY_NOTE_PREFIX}Old summary` },
      ],
    })

    const res = await generateAndSaveConversationSummary({
      db,
      accountId: 'acct-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      actorUserId: 'user-1',
    })

    expect(res?.summary).toContain('Customer Need:')
    expect(calls.noteUpdates).toEqual([
      {
        id: 'note-2',
        payload: {
          note_text: `${AI_SUMMARY_NOTE_PREFIX}• Customer Need: Wants camera rental.\n• Next Step: Confirm dates.`,
        },
      },
    ])
    expect(calls.noteInserts).toHaveLength(0)
  })

  it('returns null without calling LLM when conversation has no messages', async () => {
    const { db } = makeMockDb({ messages: [] })
    const res = await generateAndSaveConversationSummary({
      db,
      accountId: 'acct-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      actorUserId: 'user-1',
    })
    expect(res).toBeNull()
    expect(h.generateReply).not.toHaveBeenCalled()
  })
})
