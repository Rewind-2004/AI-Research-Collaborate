/* Sends prompts from the browser straight to the provider the person chose.
   No key is stored anywhere: the caller passes it in for each request. */
(() => {
  'use strict';
  const presets = {
    openai: { label: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions', kind: 'openai', model: 'gpt-4.1-mini', needsKey: true },
    anthropic: { label: 'Anthropic', url: 'https://api.anthropic.com/v1/messages', kind: 'anthropic', model: 'claude-sonnet-5-5', needsKey: true },
    gemini: { label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', kind: 'openai', model: 'gemini-2.5-flash', needsKey: true },
    ollama: { label: 'Local model (Ollama)', url: 'http://localhost:11434', kind: 'ollama', model: 'gemma4:26b', needsKey: false },
    custom: { label: 'Other OpenAI-compatible service', url: '', kind: 'openai', model: '', needsKey: false },
  };

  function checkUrl(input) {
    let url;
    try { url = new URL(input); } catch { throw new Error('Enter a complete URL, for example https://your-provider.example/v1'); }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
      throw new Error('Use an https:// address (http:// only for localhost) without a password, query or fragment.');
    }
    return url;
  }

  function target(config) {
    const preset = presets[config.provider];
    if (!preset) throw new Error('Choose a provider in the API tab.');
    if (preset.kind === 'ollama') {
      const url = checkUrl(config.endpoint || preset.url);
      url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(v1|api)(\/.*)?$/, '') + '/api/chat';
      return { url: url.href, kind: 'ollama' };
    }
    if (config.provider === 'custom') {
      if (!config.endpoint) throw new Error('Enter the service URL in the API tab.');
      const url = checkUrl(config.endpoint);
      const path = url.pathname.replace(/\/+$/, '');
      url.pathname = path.endsWith('/chat/completions') ? path : (path || '/v1') + '/chat/completions';
      return { url: url.href, kind: 'openai' };
    }
    return { url: preset.url, kind: preset.kind };
  }

  const hints = {
    400: 'Check the model name and that this service is compatible.',
    401: 'Check the API key for this provider.',
    403: 'Check that the key can use this model.',
    404: 'Check the model name and the URL.',
    429: 'You hit a rate limit or ran out of credits. Wait a minute or check your account.',
  };

  function stripThinking(text) {
    return String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
  }

  async function chat(config, { system, user, maxTokens = 8000 }, { signal, fetchImpl } = {}) {
    const doFetch = fetchImpl || globalThis.fetch.bind(globalThis);
    const preset = presets[config.provider];
    const { url, kind } = target(config);
    if (!config.model || !config.model.trim()) throw new Error('Enter a model name in the API tab.');
    if (preset.needsKey && !(config.key || '').trim()) throw new Error('Enter your API key in the API tab.');
    const headers = { 'Content-Type': 'application/json' };
    let body;
    if (kind === 'anthropic') {
      Object.assign(headers, { 'x-api-key': config.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' });
      body = { model: config.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] };
    } else if (kind === 'ollama') {
      // keep_alive: keep the model in memory between the many requests of one task (Ollama's
      // default unloads it after 5 minutes, or at once if OLLAMA_KEEP_ALIVE=0 is set).
      body = { model: config.model, stream: false, keep_alive: '30m', messages: [{ role: 'system', content: system }, { role: 'user', content: user }], options: { num_ctx: 8192 } };
      if (config.think === false) body.think = false;
    } else {
      if (config.key) headers.Authorization = 'Bearer ' + config.key;
      body = { model: config.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
    }
    const started = Date.now();
    let response;
    try {
      response = await doFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    } catch (error) {
      if (signal && signal.aborted) throw error;
      throw new Error(kind === 'ollama'
        ? 'Could not reach Ollama at ' + url + '. Check that Ollama is running and that OLLAMA_ORIGINS allows this website (see the API tab).'
        : 'Could not reach ' + new URL(url).host + '. Check your network, the URL and that the provider accepts requests from a browser (CORS).');
    }
    if (!response.ok) {
      let detail = '';
      try { const err = await response.json(); detail = String((err.error && (err.error.message || err.error)) || err.message || ''); } catch { /* no body */ }
      // Show the provider's reason (e.g. "model not found") but never anything that looks like a key.
      if (config.key) detail = detail.split(config.key).join('[key]');
      detail = detail.replace(/\b(sk|pk|rk|key|AIza)[-_A-Za-z0-9.]{6,}/g, '[redacted]');
      throw new Error('The provider returned HTTP ' + response.status + '. ' + (hints[response.status] || '') + (detail ? ' (' + String(detail).slice(0, 200) + ')' : ''));
    }
    const data = await response.json();
    let text;
    let usage = { input: 0, output: 0 };
    let loadSeconds = 0;
    if (kind === 'anthropic') {
      text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      usage = { input: data.usage?.input_tokens || 0, output: data.usage?.output_tokens || 0 };
    } else if (kind === 'ollama') {
      text = data.message?.content;
      usage = { input: data.prompt_eval_count || 0, output: data.eval_count || 0 };
      loadSeconds = (data.load_duration || 0) / 1e9;
    } else {
      text = data.choices?.[0]?.message?.content;
      usage = { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 };
    }
    if (typeof text !== 'string') throw new Error('The provider replied without any text. Try another model.');
    return { text: stripThinking(text), usage, ms: Date.now() - started, loadSeconds };
  }

  /* Find the first complete JSON object in a reply, ignoring code fences and surrounding prose. */
  function extractJson(text) {
    const source = stripThinking(text);
    let start = source.indexOf('{');
    while (start !== -1) {
      let depth = 0, inString = false, escaped = false;
      for (let i = start; i < source.length; i++) {
        const c = source[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (c === '\\') escaped = true;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          try { return JSON.parse(source.slice(start, i + 1)); } catch { break; }
        }
      }
      start = source.indexOf('{', start + 1);
    }
    throw new Error('no JSON object found');
  }

  /* Ask for JSON; if the reply cannot be parsed or fails validation, ask once more with the problem. */
  async function chatJson(config, request, options = {}, validate = () => true) {
    const first = await chat(config, request, options);
    const usage = { ...first.usage };
    let value;
    try { value = extractJson(first.text); if (validate(value) === true) return { value, text: first.text, usage, repaired: false }; }
    catch { /* fall through to one repair request */ }
    const problem = value === undefined ? 'It was not valid JSON.' : 'It did not have the required fields: ' + validate(value);
    const second = await chat(config, {
      system: request.system,
      user: request.user + '\n\nYour previous reply could not be used. ' + problem + '\nReply again with only the JSON object, no other text.\nPrevious reply:\n' + first.text.slice(0, 3000),
      maxTokens: request.maxTokens,
    }, options);
    usage.input += second.usage.input; usage.output += second.usage.output;
    value = extractJson(second.text);
    const verdict = validate(value);
    if (verdict !== true) throw new Error('The model did not return the expected structure: ' + verdict);
    return { value, text: second.text, usage, repaired: true };
  }

  function extractCode(text) {
    const source = stripThinking(text);
    const blocks = [...source.matchAll(/```(?:python|py)?[ \t]*\n([\s\S]*?)```/gi)].map(m => m[1]);
    if (blocks.length) return blocks.sort((a, b) => b.length - a.length)[0].trim() + '\n';
    return source.trim() + '\n';
  }

  const api = { presets, target, chat, chatJson, extractJson, extractCode, stripThinking };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassLLM = api;
})();
