import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseFilesInputTag, parseImagesInputTag } from '@/shared/image-attachments.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { createNormalizedMessage, readObjectRecord, sanitizeLeafDirectoryName, sliceTailPage } from '@/shared/utils.js';

async function readTranscript(nativeId: string): Promise<string> {
  const leaf = sanitizeLeafDirectoryName(nativeId, 'Antigravity conversation ID');
  const dir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', leaf, '.system_generated', 'logs');
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    try { return await readFile(path.join(dir, name), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return '';
}

/** Reads the native transcript through the app-to-ACP ID mapping, including turns continued after restart. */
export const antigravitySessions: IProviderSessions = {
  normalizeMessage(raw, sessionId) {
    const update = readObjectRecord(raw);
    if (update?.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text'
      || typeof update.content.text !== 'string' || !update.content.text) return [];
    return [createNormalizedMessage({ provider: 'antigravity', sessionId, kind: 'stream_delta', content: update.content.text })];
  },

  async fetchHistory(sessionId, { providerSessionId, limit = null, offset = 0 } = {}) {
    const transcript = providerSessionId ? await readTranscript(providerSessionId) : '';
    const messages: NormalizedMessage[] = [];
    const tools: NormalizedMessage[] = [];
    for (const line of transcript.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let step;
      try { step = readObjectRecord(JSON.parse(line)); } catch { continue; } // The live writer may still be appending.
      if (!step || !Number.isSafeInteger(step.step_index)) continue;
      const base = {
        provider: 'antigravity' as const, sessionId, id: `${sessionId}-${step.step_index}`,
        timestamp: typeof step.created_at === 'string' ? step.created_at : undefined,
      };
      const content = typeof step.content === 'string' ? step.content : '';
      if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT') {
        // Only unwrap the outer agent-generated tags so user-authored XML inside the prompt survives.
        const request = /^<USER_REQUEST>\r?\n?([\s\S]*)\r?\n<\/USER_REQUEST>(?:\s*<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>|\s*$)/.exec(content)?.[1] ?? content;
        const files = parseFilesInputTag(request);
        const images = parseImagesInputTag(files.text);
        messages.push(createNormalizedMessage({ ...base, kind: 'text', role: 'user', content: images.text,
          files: files.attachments.length ? files.attachments : undefined, images: images.attachments.length ? images.attachments : undefined }));
      } else if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
        if (content && !/^<WAITING_FOR_EVENTS>\s*<\/WAITING_FOR_EVENTS>$/.test(content.trim())) {
          messages.push(createNormalizedMessage({ ...base, kind: 'text', role: 'assistant', content, model: step.model }));
        }
        for (const [index, call] of (Array.isArray(step.tool_calls) ? step.tool_calls : []).entries()) {
          if (typeof call?.name !== 'string') continue;
          const id = `${base.id}-tool-${index}`;
          const tool = createNormalizedMessage({ ...base, id, kind: 'tool_use', toolId: id, toolName: call.name, toolInput: call.args, role: 'assistant' });
          messages.push(tool);
          tools.push(tool);
        }
      } else if (step.source === 'MODEL' && (content || step.error) && tools.length) {
        const tool = tools.shift()!;
        messages.push(createNormalizedMessage({ ...base, kind: 'tool_result', toolId: tool.toolId, toolName: tool.toolName,
          content: step.error || content, isError: step.status === 'ERROR', role: 'assistant' }));
      } else if (step.type === 'ERROR_MESSAGE' && (content || step.error)) {
        messages.push(createNormalizedMessage({ ...base, kind: 'error', content: step.error || content }));
      }
    }
    const { page, hasMore } = sliceTailPage(messages, limit, offset);
    return { messages: page, total: messages.length, limit, offset, hasMore };
  },
};
