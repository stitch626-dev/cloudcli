import { randomUUID } from 'node:crypto';
import { setImmediate as nextMacrotask } from 'node:timers/promises';

import { checkAntigravityVerification } from '@/modules/providers/list/antigravity/antigravity-cli.js';
import { AntigravityAcpClient } from '@/modules/providers/list/antigravity/antigravity-acp.client.js';
import { appendFilesInputTag, appendImagesInputTag } from '@/shared/image-attachments.js';
import type { IProviderRuntime } from '@/shared/interfaces.js';
import type { AnyRecord, NormalizedMessage, ProviderPermissionDecision } from '@/shared/types.js';
import { createCompleteMessage, createNormalizedMessage, readObjectRecord } from '@/shared/utils.js';

type PendingApproval = {
  frame: NormalizedMessage;
  settle(decision?: ProviderPermissionDecision, cancelTurn?: boolean): void;
};

const pending = new Map<string, PendingApproval>();
const active = new Map<string, { abort(): Promise<void> }>();

/** The registry's ACP runner shares the existing chat stream, stop and approval gateways. */
export const antigravityRuntime: IProviderRuntime = {
  async run(command, options, writer, context) {
    const cwd = options.cwd || options.projectPath || process.cwd();
    const prompt = appendFilesInputTag(appendImagesInputTag(command, options.images), options.files);
    const appId: string | undefined = options.sessionId;
    const previousId = context.resolveProviderSessionId(appId);
    let sessionId: string | null = previousId;
    let key = appId || previousId || randomUUID();
    let streaming = false;
    let receivedText = false;
    let verificationNotice: NormalizedMessage | undefined;
    let accountChallenge = false;
    let accepting = false;
    let aborted = false;
    let denied = false;
    let failed: Error | undefined;
    const mode = options.permissionMode;
    const ownRequests = new Map<string | number, string>();
    const emittedTools = new Set<string>();
    const completedTools = new Set<string>();

    const emit = (kind: NormalizedMessage['kind'], fields: AnyRecord = {}) => {
      const message = createNormalizedMessage({ kind, provider: 'antigravity', sessionId: appId || sessionId, ...fields });
      writer.send(message);
      return message;
    };
    const endStream = () => {
      if (streaming) emit('stream_end');
      streaming = false;
    };

    function update(raw: unknown) {
      const data = readObjectRecord(raw);
      if (!data) return;
      if (data.sessionUpdate === 'agent_message_chunk') {
        for (const chunk of context.normalizeMessage(data, appId || sessionId)) {
          // agy 1.5.22 reports a Google HTTP 403 as this standalone text chunk followed by end_turn.
          // Hold only that exact first chunk so ordinary model output keeps streaming immediately.
          if (!receivedText && chunk.content?.trim() === '⚠ Verification Required') {
            verificationNotice = chunk;
          } else {
            if (verificationNotice) writer.send(verificationNotice);
            verificationNotice = undefined;
            streaming = true;
            writer.send(chunk);
          }
          receivedText = true;
        }
        return;
      }
      if (data.sessionUpdate !== 'tool_call' && data.sessionUpdate !== 'tool_call_update') return;
      const toolId = data.toolCallId;
      if (typeof toolId !== 'string') return;
      endStream();
      const toolName = data.name || data.title || 'Antigravity tool';
      const toolInput = data.rawInput ?? data.args;
      if (!emittedTools.has(toolId) && toolInput !== undefined) {
        emittedTools.add(toolId);
        emit('tool_use', { role: 'assistant', toolId, toolName, toolInput });
      }
      if ((data.status === 'completed' || data.status === 'failed') && !completedTools.has(toolId)) {
        completedTools.add(toolId);
        const output = data.rawOutput ?? data.content ?? '';
        emit('tool_result', {
          role: 'assistant', toolId, toolName, content: typeof output === 'string' ? output : JSON.stringify(output),
          isError: data.status === 'failed',
        });
      }
    }

    function stop() {
      accepting = false;
      if (sessionId) client.send({ method: 'session/cancel', params: { sessionId } });
      for (const requestId of [...ownRequests.values()]) pending.get(requestId)?.settle();
      return client.close();
    }

    function requestPermission(id: string | number, params: AnyRecord) {
      const choices = Array.isArray(params.options) ? params.options : [];
      const choice = (kind: string): string | null => {
        const matches = choices.filter((entry: AnyRecord) => entry?.kind === kind);
        const optionId = matches.length === 1 ? matches[0].optionId : null;
        return typeof optionId === 'string' && optionId && choices.filter((entry: AnyRecord) => entry?.optionId === optionId).length === 1 ? optionId : null;
      };
      const reply = (optionId: string | null) => client.send({ id, result: {
        outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
      } });
      const allowOnce = choice('allow_once');
      const rejectOnce = choice('reject_once');
      if (!accepting || params.sessionId !== sessionId) {
        reply(null);
        return;
      }
      if (!allowOnce || !params.toolCall) {
        reply(null);
        failed = new Error('Antigravity did not supply an unambiguous one-time tool approval.');
        void stop();
        return;
      }
      if (ownRequests.has(id)) return;
      const requestId = `antigravity-${randomUUID()}`;
      const tool = params.toolCall;
      const frame = createNormalizedMessage({ kind: 'permission_request', provider: 'antigravity', sessionId: appId || sessionId,
        requestId, toolName: tool.name || tool.title || 'Antigravity tool', input: tool.rawInput ?? tool.args ?? { title: tool.title },
        context: { onceOnly: true }, receivedAt: new Date().toISOString() });
      const settle = (decision?: ProviderPermissionDecision, cancelTurn = decision?.allow === false) => {
        if (!pending.delete(requestId)) return;
        clearTimeout(timer);
        ownRequests.delete(id);
        // AGY supplies opaque option IDs. Only select its explicit one-time choices.
        reply(decision ? (decision.allow ? allowOnce : rejectOnce) : null);
        emit(decision ? 'permission_resolved' : 'permission_cancelled', { requestId });
        if (accepting && cancelTurn) {
          denied = true;
          emit('tool_result', { role: 'assistant', toolId: tool.toolCallId, toolName: frame.toolName,
            content: 'Permission denied', isError: true });
          void stop();
        }
      };
      const timer = setTimeout(() => settle(undefined, true), 5 * 60_000);
      timer.unref();
      pending.set(requestId, { frame, settle });
      ownRequests.set(id, requestId);
      writer.send(frame);
    }

    const client = new AntigravityAcpClient(cwd, mode === 'bypassPermissions', (frame) => {
      const params = readObjectRecord(frame.params) ?? {};
      if (frame.method === 'session/request_permission' && (typeof frame.id === 'string' || typeof frame.id === 'number')) {
        requestPermission(frame.id, params);
      } else if (frame.method === 'session/update' && params.sessionId === sessionId && accepting) {
        update(params.update);
      } else if (frame.method === '$/cancel_request') {
        const requestId = ownRequests.get(params.requestId);
        if (requestId) pending.get(requestId)?.settle();
      } else if (frame.id !== undefined) {
        client.send({ id: frame.id, error: { code: -32601, message: 'Unsupported ACP client request' } });
      }
    });
    const turn = { async abort() { aborted = true; endStream(); await stop(); } };
    active.set(key, turn);

    try {
      if (!prompt.trim()) throw new Error('Antigravity needs a message.');
      const selected = await context.resolveResumeModel(appId, options.model);
      const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'CloudCLI', version: '1' } });
      if (init.protocolVersion !== 1) throw new Error('Antigravity ACP protocol version 1 is required.');
      const caps = init.agentCapabilities?.sessionCapabilities;
      const params = { cwd, mcpServers: [] };
      // load replays history on older ACP servers. Ignore all updates until the new prompt is submitted.
      const session = previousId ? await client.request(caps?.resume ? 'session/resume' : 'session/load', { ...params, sessionId: previousId })
        : await client.request('session/new', params);
      sessionId = previousId || session.sessionId;
      if (typeof sessionId !== 'string' || !/^[\w-]+$/.test(sessionId) || (session.sessionId && session.sessionId !== sessionId)) {
        throw new Error('Antigravity returned an invalid conversation ID.');
      }
      if (!appId && key !== sessionId) {
        active.delete(key);
        key = sessionId;
        active.set(key, turn);
      }
      const available = session.models?.availableModels;
      if (selected && (!Array.isArray(available) || !available.some((row) => row.modelId === selected))) {
        throw new Error(`Antigravity did not offer model "${selected}" for this account. Select an available model.`);
      }
      if (selected && selected !== session.models?.currentModelId) {
        // The picker uses the CLI's exact model ID, including its reasoning level.
        await client.request('session/set_config_option', { sessionId, configId: 'model', value: selected });
      }
      const modeId = mode === 'acceptEdits' ? 'accept-edits' : mode === 'plan' ? 'plan' : 'default';
      await client.request('session/set_mode', { sessionId, modeId });
      // Bind a new conversation only after model/mode configuration succeeds. An obsolete
      // selection can then be corrected on the draft without resuming an empty AGY session.
      writer.setSessionId?.(sessionId);
      if (!previousId) emit('session_created', { newSessionId: sessionId });
      accepting = true;
      const result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, 0);
      accepting = false;
      if (verificationNotice) {
        if (await checkAntigravityVerification()) {
          accountChallenge = true;
          throw new Error('Google account verification required. Open Settings → Agents → Antigravity to verify your account.');
        }
        // A model can legitimately quote the banner. Only a confirmed account challenge is an error.
        writer.send(verificationNotice);
        streaming = true;
      }
      if (result.stopReason !== 'end_turn' && result.stopReason !== 'max_tokens') {
        throw new Error(`Antigravity stopped the turn: ${result.stopReason}.`);
      }
      if (caps?.close) {
        // A completed prompt can already be read from the native conversation. EOF also
        // closes the app's dedicated connection if the server has no working close RPC.
        await client.request('session/close', { sessionId }, 3_000).catch(() => {});
      }
    } catch (error) {
      if (!aborted && !denied) {
        failed ??= error instanceof Error ? error : new Error(String(error));
        emit('error', { content: failed.message, ...(accountChallenge
          ? { context: { code: 'ANTIGRAVITY_ACCOUNT_VERIFICATION_REQUIRED' } }
          : {}) });
      }
    } finally {
      accepting = false;
      for (const requestId of [...ownRequests.values()]) pending.get(requestId)?.settle();
      endStream();
      await client.close();
      if (active.get(key) === turn) active.delete(key);
    }

    if (aborted) {
      // The stop gateway owns the aborted completion. Let it broadcast before its run's safety net.
      await nextMacrotask();
      return;
    }
    writer.send(createCompleteMessage({ provider: 'antigravity', sessionId: appId || sessionId, exitCode: failed ? 1 : 0, aborted: denied }));
    if (failed) throw failed;
  },

  async abort(sessionId) {
    const turn = active.get(sessionId);
    if (!turn) return false;
    await turn.abort();
    return true;
  },

  permissions: {
    resolve(requestId, decision) { pending.get(requestId)?.settle(decision); },
    listPending(sessionId) {
      return [...pending.values()].filter(({ frame }) => frame.sessionId === sessionId).map(({ frame }) => frame);
    },
  },
};
