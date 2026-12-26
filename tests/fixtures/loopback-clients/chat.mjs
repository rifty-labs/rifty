// A chat as `useChat` of the AI SDK has it: `node chat.mjs`, its page reads what the model says.
import { createServer } from 'node:http';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { pipeUIMessageStreamToResponse, streamText, toUIMessageStream } from 'ai';
import './server.mjs';

const model = createOpenAICompatible({
  name: 'm',
  baseURL: 'http://localhost:3411/v1',
  apiKey: 'key',
})('x');
createServer(async (req, res) => {
  if (req.url === '/chat') {
    const { stream } = streamText({ model, prompt: 'a' });
    pipeUIMessageStreamToResponse({ response: res, stream: toUIMessageStream({ stream }) });
  } else if (req.url === '/release') {
    res.end(await (await fetch('http://localhost:3411/release')).text());
  } else res.setHeader('content-type', 'text/html').end('<!doctype html><title>chat</title>');
}).listen(3414, () => console.log('chat is up'));
