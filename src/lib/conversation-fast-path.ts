/**
 * Conversation fast-path — instant reply for simple customer messages.
 *
 * When a conversation trigger fires, the engine calls this module BEFORE
 * starting the full LLM pipeline. If the message matches a simple intent
 * (greeting, FAQ, spam, business hours), this module returns an instant
 * reply that gets sent to the customer in under 1 second. Only complex
 * queries fall through to the full pipeline (10-30 seconds).
 *
 * The fast-path patterns are intentionally simple — keyword matching, not
 * AI. The goal is to handle 60-80% of inbound messages instantly, leaving
 * the expensive LLM pipeline for the 20-40% that actually need reasoning.
 *
 * This module is pure logic (no I/O, no LLM calls), so it's testable in
 * isolation and can be imported by both the execution engine and the
 * webhook route handlers.
 */

/** A fast-path match result. */
export interface FastPathResult {
  /** True when the fast-path matched and an instant reply should be sent. */
  matched: boolean
  /** The reply text to send immediately (when matched). */
  reply: string | null
  /** The detected intent (for logging/analytics). */
  intent: string | null
  /** True when the message should ALSO be processed by the full pipeline (e.g. after sending a greeting). */
  continueToPipeline: boolean
}

/** Simple keyword patterns for common customer intents. */
const GREETINGS = ['hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening', 'howdy', 'hiya', 'yo', 'sup', 'hola', 'salam', 'assalam']
const THANKS = ['thank', 'thanks', 'thank you', 'appreciate', 'grateful']
const BYE = ['bye', 'goodbye', 'see you', 'see ya', 'later', 'cya', 'good night']
const SPAM_PATTERNS = ['http://', 'https://', 'buy now', 'click here', 'free money', 'crypto', 'bitcoin', 'investment opportunity', 'xxx', 'porn', 'casino', 'lottery', 'winner']
const FAQ_KEYWORDS: Record<string, { reply: string; keywords: string[] }> = {
  hours: { reply: "We're open Monday to Friday, 9 AM to 6 PM (WAT). How can I help you today?", keywords: ['opening hours', 'business hours', 'what time', 'when are you open', 'are you open'] },
  location: { reply: "We're located in Lagos, Nigeria. You can also reach us online anytime. What would you like to know?", keywords: ['where', 'location', 'address', 'office', 'directions'] },
  pricing: { reply: "I'd love to help with pricing! Could you tell me what product or service you're interested in? I'll get you the right details.", keywords: ['price', 'pricing', 'cost', 'how much', 'rates', 'fee', 'charge'] },
  contact: { reply: "You can reach us by email at hello@laylaflow.com or by phone at +234 800 000 0000. What do you need help with?", keywords: ['contact', 'phone', 'email', 'reach', 'call', 'number'] },
  help: { reply: "I'm here to help! Tell me what you need and I'll point you in the right direction.", keywords: ['help', 'support', 'assist', 'stuck', 'how do i'] },
}

/** The typing indicator message shown while the full pipeline runs. */
export const DEFAULT_TYPING_MESSAGE = "Let me check that for you…"

/**
 * Check if a customer message matches a fast-path pattern. Returns an
 * instant reply when it does, or { matched: false } when the message
 * should go to the full LLM pipeline.
 *
 * @param message The customer's inbound message text.
 * @param config The conversation trigger's config (fastPathEnabled, etc.)
 */
export function checkFastPath(
  message: string,
  config: { fastPathEnabled: boolean; typingMessage?: string },
): FastPathResult {
  if (!config.fastPathEnabled) {
    return { matched: false, reply: null, intent: null, continueToPipeline: false }
  }

  const text = (message || '').trim().toLowerCase()
  if (!text) {
    return { matched: false, reply: null, intent: null, continueToPipeline: false }
  }

  // Spam detection — drop instantly, don't even send a reply.
  for (const pattern of SPAM_PATTERNS) {
    if (text.includes(pattern)) {
      return { matched: true, reply: null, intent: 'spam', continueToPipeline: false }
    }
  }

  // Greetings — reply instantly but ALSO continue to the pipeline
  // (the pipeline can enrich the greeting with the customer's name, etc.)
  for (const greeting of GREETINGS) {
    if (text === greeting || text.startsWith(greeting + ' ') || text.startsWith(greeting + '!') || text.startsWith(greeting + '.')) {
      return {
        matched: true,
        reply: "Hi! Thanks for reaching out. How can I help you today?",
        intent: 'greeting',
        continueToPipeline: false,  // Don't waste LLM tokens on a greeting
      }
    }
  }

  // Thanks — reply instantly, no pipeline needed.
  for (const thank of THANKS) {
    if (text.includes(thank)) {
      return {
        matched: true,
        reply: "You're welcome! Is there anything else I can help you with?",
        intent: 'thanks',
        continueToPipeline: false,
      }
    }
  }

  // Goodbye — reply instantly, no pipeline needed.
  for (const b of BYE) {
    if (text.includes(b)) {
      return {
        matched: true,
        reply: "Goodbye! Feel free to reach out anytime. Have a great day!",
        intent: 'bye',
        continueToPipeline: false,
      }
    }
  }

  // FAQ keywords — reply instantly with a canned answer, no pipeline needed.
  for (const [faqKey, faq] of Object.entries(FAQ_KEYWORDS)) {
    for (const keyword of faq.keywords) {
      if (text.includes(keyword)) {
        return {
          matched: true,
          reply: faq.reply,
          intent: `faq:${faqKey}`,
          continueToPipeline: false,
        }
      }
    }
  }

  // No fast-path match — fall through to the full pipeline.
  return { matched: false, reply: null, intent: null, continueToPipeline: false }
}

/**
 * Build the trigger payload for a conversation trigger node. This is what
 * the execution engine injects as the initial context for the workflow.
 *
 * @param message The customer's message text.
 * @param customerId The customer's id on the channel (phone, PSID, chat id).
 * @param channel The channel: 'whatsapp' | 'messenger' | 'telegram' | 'instagram' | 'web'.
 * @param conversationId The conversation session id.
 * @param history Prior messages in this conversation (JSON array).
 */
export function buildConversationTriggerPayload(
  message: string,
  customerId: string,
  channel: string,
  conversationId: string,
  history: Array<{ role: string; content: string; timestamp: string }>,
): Record<string, unknown> {
  return {
    message,
    customerId,
    channel,
    conversationId,
    history,
    receivedAt: new Date().toISOString(),
  }
}
