import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const logPath = process.env.TEST_AGY_LOG!;
const record = (value: unknown) => appendFileSync(logPath, JSON.stringify(value) + '\n');
const send = (value: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const nativeId = 'native-test';
let promptId: number | undefined;
const args = process.argv.slice(2);
record({ args });
if (args[0] === '--version') {
  console.log('1.5.22');
} else if (args[0] === 'usage') {
  if (process.env.TEST_AGY_USAGE) {
    console.error(process.env.TEST_AGY_USAGE);
    process.exitCode = 1;
  } else console.log('{}');
} else if (args[0] === 'models') {
  if (process.env.TEST_AGY_LOGIN === 'required') {
    console.error('Login required');
    process.exitCode = 1;
  } else {
    console.log('Fetching available models...\ngemini-low\tGemini (Low)\ngemini-low\tDuplicate');
  }
} else {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const finish = () => send({ id: promptId, result: { stopReason: 'end_turn' } });
  lines.on('line', (line) => {
    const frame = JSON.parse(line);
    record(frame);
    switch (frame.method) {
      case 'initialize':
        send({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } } });
        break;
      case 'session/new':
      case 'session/resume':
        send({ id: frame.id, result: { sessionId: nativeId, models: { availableModels: [{ modelId: 'gemini-low' }], currentModelId: 'gemini-high' } } });
        break;
      case 'session/set_mode':
      case 'session/set_config_option':
      case 'session/close':
        send({ id: frame.id, result: {} });
        break;
      case 'session/prompt':
        promptId = frame.id;
        const chunks = frame.params.prompt[0].text === 'challenge' ? ['\n⚠ Verification Required\n'] : ['some', ' ', 'text'];
        for (const text of chunks) {
          send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
        }
        if (['request', 'ambiguous'].includes(frame.params.prompt[0].text)) {
          send({ id: 'permission-1', method: 'session/request_permission', params: {
            sessionId: nativeId, toolCall: { name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'echo allowed' } },
            options: [
              { optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' },
              ...(frame.params.prompt[0].text === 'ambiguous' ? [{ optionId: 'allow', kind: 'allow_always' }] : []),
            ],
          } });
        } else if (frame.params.prompt[0].text !== 'hang') finish();
        break;
      case 'session/cancel':
        send({ id: promptId, result: { stopReason: 'cancelled' } });
        break;
      default:
        if (frame.id === 'permission-1' && frame.result?.outcome?.optionId === 'allow') {
          writeFileSync('allowed', 'yes');
          finish();
        }
    }
  });
}
